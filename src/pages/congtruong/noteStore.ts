import { openDB } from 'idb'
import { supabase } from '../../services/supabase'
import { uploadFile } from '../../utils/uploadUtils'
import { isNetworkError } from '../../services/offlineQueue'
import { noteText } from './reportText'

const extOf = (b: Blob) => (b.type.includes('jpeg') ? 'jpg' : b.type.includes('png') ? 'png' : 'webp')

/**
 * GHI NHANH TRONG NGÀY (ảnh + 1 câu nói) → 1 dòng daily_logs entry_mode='photo'.
 * Cuối ngày "Gom báo cáo" ráp các dòng này thành nhật ký đầy đủ.
 * Mất sóng: giữ ảnh (đã nén) + chữ trên máy (IndexedDB), có sóng lại tự gửi — giống hàng chờ lỗi.
 */

export interface QuickNote {
    id: string; projectId: string; date: string
    text: string; taskName: string | null; floor: string | null; tag: string | null
    engineerId: string | null; at: number
}
interface Pending extends QuickNote { blobs: Blob[]; attempts: number; error?: string }

const db = () => openDB('dqh-ghi-nhanh', 1, { upgrade(d) { d.createObjectStore('pending', { keyPath: 'id' }) } })
const EVT = 'dqh-note-queue'
const emit = () => { try { window.dispatchEvent(new Event(EVT)) } catch { /* bỏ qua */ } }
export const onNoteQueueChange = (cb: () => void) => { window.addEventListener(EVT, cb); return () => window.removeEventListener(EVT, cb) }

export async function pendingNotes(projectId?: string): Promise<Pending[]> {
    try {
        const all = (await (await db()).getAll('pending')) as Pending[]
        return all.filter(p => !projectId || p.projectId === projectId).sort((a, b) => a.at - b.at)
    } catch { return [] }
}

async function sendOne(n: QuickNote, blobs: Blob[]): Promise<string | null> {
    const urls: string[] = []
    for (const b of blobs) {
        const url = await uploadFile(b, 'project-media', `nhat-ky/${n.projectId}/nhanh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${extOf(b)}`)
        if (!url) return 'network: tải ảnh không được'
        urls.push(url)
    }
    const { error } = await supabase.from('daily_logs').insert({
        project_id: n.projectId, date: n.date, entry_mode: 'photo', photo_urls: urls,
        notes: noteText(n) || null, work_item: n.taskName || null, engineer_id: n.engineerId || null,
        status: 'pending', is_issue: false,
    })
    return error ? error.message : null
}

export type NoteSaveResult = { status: 'sent' } | { status: 'queued' } | { status: 'error'; error: string }

/**
 * Lưu "ghi trước, gửi sau": cất ngay vào máy (IndexedDB, ~vài chục ms) rồi gửi nền —
 * người dùng chụp liên tục 20 tấm không phải chờ mạng sau mỗi tấm. Máy không lưu tạm được (chế độ riêng tư…)
 * thì mới gửi thẳng và chờ.
 */
export async function saveQuickNote(n: QuickNote, blobs: Blob[]): Promise<NoteSaveResult> {
    try {
        await (await db()).put('pending', { ...n, blobs, attempts: 0 } satisfies Pending)
        emit()
        void flushNotes().then(sent => { if (sent) listeners.forEach(l => l()) })
        return { status: navigator.onLine ? 'sent' : 'queued' }
    } catch {
        try {
            const err = await sendOne(n, blobs)
            return err ? { status: 'error', error: err } : { status: 'sent' }
        } catch (e) {
            return { status: 'error', error: e instanceof Error ? e.message : String(e) }
        }
    }
}

let flushing = false
let again = false
export async function flushNotes(): Promise<number> {
    if (!navigator.onLine) return 0
    if (flushing) { again = true; return 0 }
    flushing = true
    let sent = 0
    try {
        do {
        again = false
        for (const p of await pendingNotes()) {
            const { blobs, attempts, error: _e, ...n } = p
            void _e
            let err: string | null
            try { err = await sendOne(n, blobs) } catch (e) { err = e instanceof Error ? e.message : String(e) }
            const d = await db()
            if (!err) { await d.delete('pending', p.id); sent++; continue }
            await d.put('pending', { ...p, attempts: attempts + 1, error: err })
            if (isNetworkError(err) || /network/i.test(err)) { again = false; break }
        }
        } while (again)
    } finally { flushing = false; emit() }
    return sent
}

let started = false
const listeners = new Set<() => void>()
export function startNoteSync(onSent: () => void) {
    listeners.add(onSent)
    if (!started) {
        started = true
        const run = async () => { if (await flushNotes()) listeners.forEach(l => l()) }
        window.addEventListener('online', run)
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') run() })
        setInterval(run, 60_000)
        void run()
    }
    return () => { listeners.delete(onSent) }
}
