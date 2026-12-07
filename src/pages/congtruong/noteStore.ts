import { openDB } from 'idb'
import { supabase } from '../../services/supabase'
import { uploadFile } from '../../utils/uploadUtils'
import { isNetworkError } from '../../services/offlineQueue'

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

/** Chữ lưu vào cột notes: "[Lầu 2] [Vật tư về] câu nói". Gom báo cáo tách lại được. */
export const noteText = (n: Pick<QuickNote, 'text' | 'floor' | 'tag'>) =>
    [n.floor ? `[${n.floor}]` : '', n.tag ? `[${n.tag}]` : '', n.text.trim()].filter(Boolean).join(' ')

export const parseNoteText = (s: string | null | undefined) => {
    let rest = String(s || '').trim()
    const tags: string[] = []
    for (let m = rest.match(/^\[([^\]]+)\]\s*/); m; m = rest.match(/^\[([^\]]+)\]\s*/)) { tags.push(m[1]); rest = rest.slice(m[0].length) }
    return { tags, text: rest }
}

async function sendOne(n: QuickNote, blobs: Blob[]): Promise<string | null> {
    const urls: string[] = []
    for (const b of blobs) {
        const url = await uploadFile(b, 'project-media', `nhat-ky/${n.projectId}/nhanh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.webp`)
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

export async function saveQuickNote(n: QuickNote, blobs: Blob[]): Promise<NoteSaveResult> {
    if (navigator.onLine) {
        try {
            const err = await sendOne(n, blobs)
            if (!err) return { status: 'sent' }
            if (!isNetworkError(err) && !/network/i.test(err)) return { status: 'error', error: err }
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            if (!/network/i.test(msg) && !isNetworkError(msg)) return { status: 'error', error: msg }
        }
    }
    try {
        await (await db()).put('pending', { ...n, blobs, attempts: 0 } satisfies Pending)
        emit()
        return { status: 'queued' }
    } catch (e) {
        return { status: 'error', error: 'Mất sóng và máy không lưu tạm được: ' + (e instanceof Error ? e.message : String(e)) }
    }
}

let flushing = false
export async function flushNotes(): Promise<number> {
    if (flushing || !navigator.onLine) return 0
    flushing = true
    let sent = 0
    try {
        for (const p of await pendingNotes()) {
            const { blobs, attempts, error: _e, ...n } = p
            void _e
            let err: string | null
            try { err = await sendOne(n, blobs) } catch (e) { err = e instanceof Error ? e.message : String(e) }
            const d = await db()
            if (!err) { await d.delete('pending', p.id); sent++; continue }
            await d.put('pending', { ...p, attempts: attempts + 1, error: err })
            if (isNetworkError(err) || /network/i.test(err)) break
        }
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
