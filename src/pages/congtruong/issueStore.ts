import { openDB } from 'idb'
import { supabase } from '../../services/supabase'
import { uploadFile } from '../../utils/uploadUtils'
import { isNetworkError } from '../../services/offlineQueue'
import type { SiteIssue } from './hangMucLogic'

/**
 * KHO LỖI THI CÔNG
 * 1) Ghi an toàn khi nhiều người cùng lưu: luôn đọc danh sách lỗi MỚI NHẤT của hạng mục rồi gộp, không ghi đè cả mảng
 *    từ dữ liệu cũ trên máy (trước đây 2 người cùng thêm lỗi thì người lưu sau xoá mất lỗi của người trước).
 * 2) Mất sóng: lỗi + ảnh (đã nén) được giữ trong bộ nhớ máy (IndexedDB), có sóng lại tự gửi.
 */

type Patch = Partial<SiteIssue>

async function readIssues(taskId: string): Promise<{ issues: SiteIssue[]; error?: string }> {
    const { data, error } = await supabase.from('construction_tasks').select('issues').eq('id', taskId).single()
    if (error) return { issues: [], error: error.message }
    return { issues: (Array.isArray(data?.issues) ? data.issues : []) as SiteIssue[] }
}

/** Báo Zalo cho Admin / Quản lý thi công là vừa có lỗi mới. Chạy ngầm; mất sóng hay lỗi thì bỏ qua, không ảnh hưởng việc lưu. */
export function noticeNewDefects(projectId: string, teams: string[]) {
    if (!projectId || !teams.length || typeof navigator !== 'undefined' && navigator.onLine === false) return
    void (async () => {
        try {
            const { data } = await supabase.auth.getSession()
            const token = data.session?.access_token
            if (!token) return
            await fetch('/api/v1/loi/notice', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ project: projectId, teams }), keepalive: true })
        } catch { /* bỏ qua */ }
    })()
}

/** Thêm (hoặc thay) 1 lỗi vào hạng mục. Trả thông báo lỗi, hoặc null nếu xong. */
// Hàm DB (migration 20261208_hang_muc_gon.sql) ghi nguyên khối; chưa có hàm thì dùng đọc-gộp-ghi.
const missingFn = (msg?: string) => /function|does not exist|schema cache|PGRST202/i.test(msg || '')

export async function appendIssue(taskId: string, issue: SiteIssue): Promise<string | null> {
    const rpc = await supabase.rpc('dqh_append_issue', { p_task_id: taskId, p_issue: issue })
    if (!rpc.error) return null
    if (!missingFn(rpc.error.message)) return rpc.error.message
    const cur = await readIssues(taskId)
    if (cur.error) return cur.error
    const next = [issue, ...cur.issues.filter(x => x && x.id !== issue.id)]
    const { error } = await supabase.from('construction_tasks').update({ issues: next }).eq('id', taskId)
    return error ? error.message : null
}

/** Sửa 1 lỗi (trạng thái, ảnh đã sửa…) mà không đụng tới các lỗi khác. */
export async function patchIssue(taskId: string, issueId: string, patch: Patch): Promise<string | null> {
    const rpc = await supabase.rpc('dqh_patch_issue', { p_task_id: taskId, p_issue_id: issueId, p_patch: patch })
    if (!rpc.error) return rpc.data === false ? 'Lỗi này không còn trên hạng mục (có thể đã bị xoá).' : null
    if (!missingFn(rpc.error.message)) return rpc.error.message
    const cur = await readIssues(taskId)
    if (cur.error) return cur.error
    if (!cur.issues.some(x => x?.id === issueId)) return 'Lỗi này không còn trên hạng mục (có thể đã bị xoá).'
    const next = cur.issues.map(x => (x?.id === issueId ? { ...x, ...patch } : x))
    const { error } = await supabase.from('construction_tasks').update({ issues: next }).eq('id', taskId)
    return error ? error.message : null
}

/** Xoá hẳn 1 lỗi (chụp nhầm, lỗi thử). Đọc danh sách mới nhất rồi bỏ đúng lỗi đó. */
export async function removeIssue(taskId: string, issueId: string): Promise<string | null> {
    const cur = await readIssues(taskId)
    if (cur.error) return cur.error
    const next = cur.issues.filter(x => x?.id !== issueId)
    if (next.length === cur.issues.length) return null
    const { error } = await supabase.from('construction_tasks').update({ issues: next }).eq('id', taskId)
    return error ? error.message : null
}

// ── Hàng chờ khi mất sóng ──────────────────────────────────────────────

export interface PendingIssue { id: string; projectId: string; taskId: string; taskName: string; issue: SiteIssue; blobs: Blob[]; at: number; attempts: number; error?: string }

/** Thay đổi trên lỗi đã có (ghim vị trí, ảnh đã sửa, đạt…) làm lúc mất mạng. id = id của lỗi, nhiều lần sửa gộp làm 1. */
export interface PendingPatch { id: string; projectId: string; taskId: string; patch: Patch; photo?: Blob; at: number; error?: string }

const db = () => openDB('dqh-loi-thi-cong', 2, { upgrade(d, from) {
    if (from < 1) d.createObjectStore('pending', { keyPath: 'id' })
    if (from < 2) d.createObjectStore('patches', { keyPath: 'id' })
} })
const EVT = 'dqh-issue-queue'
const emit = () => { try { window.dispatchEvent(new Event(EVT)) } catch { /* bỏ qua */ } }

export async function pendingIssues(projectId?: string): Promise<PendingIssue[]> {
    try {
        const all = (await (await db()).getAll('pending')) as PendingIssue[]
        return all.filter(p => !projectId || p.projectId === projectId).sort((a, b) => a.at - b.at)
    } catch { return [] }
}

export const onQueueChange = (cb: () => void) => { window.addEventListener(EVT, cb); return () => window.removeEventListener(EVT, cb) }

async function uploadAll(projectId: string, blobs: Blob[]): Promise<string[]> {
    const urls: string[] = []
    for (const b of blobs) {
        const url = await uploadFile(b, 'project-media', `hang-muc/${projectId}/loi-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${b.type.includes('jpeg') ? 'jpg' : b.type.includes('png') ? 'png' : 'webp'}`)
        if (!url) throw new Error('network: tải ảnh không được')
        urls.push(url)
    }
    return urls
}

async function sendOne(p: Pick<PendingIssue, 'projectId' | 'taskId' | 'issue' | 'blobs'>): Promise<string | null> {
    const urls = await uploadAll(p.projectId, p.blobs)
    const issue: SiteIssue = { ...p.issue, photos: urls, photoBefore: urls[0] }
    return appendIssue(p.taskId, issue)
}

export type SaveResult = { status: 'sent' } | { status: 'queued' } | { status: 'error'; error: string }

/** Lưu lỗi mới: có sóng thì gửi ngay; mất sóng / lỗi mạng thì giữ lại trên máy và tự gửi sau. */
export async function saveIssue(p: { projectId: string; taskId: string; taskName: string; issue: SiteIssue; blobs: Blob[] }): Promise<SaveResult> {
    if (navigator.onLine) {
        try {
            const err = await sendOne(p)
            if (!err) return { status: 'sent' }
            if (!isNetworkError(err)) return { status: 'error', error: err }
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            if (!/network/i.test(msg) && !isNetworkError(msg)) return { status: 'error', error: msg }
        }
    }
    try {
        await (await db()).put('pending', { ...p, id: p.issue.id, at: Date.now(), attempts: 0 } satisfies PendingIssue)
        emit()
        return { status: 'queued' }
    } catch (e) {
        return { status: 'error', error: 'Mất sóng và máy không lưu tạm được: ' + (e instanceof Error ? e.message : String(e)) }
    }
}

export async function pendingPatches(projectId?: string): Promise<PendingPatch[]> {
    try { return ((await (await db()).getAll('patches')) as PendingPatch[]).filter(p => !projectId || p.projectId === projectId) } catch { return [] }
}

const offlineErr = (m: string) => isNetworkError(m) || /network/i.test(m)

async function sendPatch(p: PendingPatch): Promise<string | null> {
    try {
        const patch = { ...p.patch }
        if (p.photo) patch.photoAfter = (await uploadAll(p.projectId, [p.photo]))[0]
        return await patchIssue(p.taskId, p.id, patch)
    } catch (e) { return e instanceof Error ? e.message : String(e) }
}

/**
 * Sửa 1 lỗi, mất mạng vẫn được: có mạng thì gửi ngay, không thì cất trên máy và tự gửi sau.
 * Mạng "có mà như không" (wifi không ra internet): quá 8 giây thì cất lại. Gửi trùng không sao vì chỉ ghi đè đúng các ô đó.
 */
export async function patchIssueSafe(p: { projectId: string; taskId: string; issueId: string; patch: Patch; photo?: Blob }): Promise<SaveResult> {
    const old = (await pendingPatches()).find(x => x.id === p.issueId)
    const next: PendingPatch = { id: p.issueId, projectId: p.projectId, taskId: p.taskId, patch: { ...old?.patch, ...p.patch }, photo: p.photo || old?.photo, at: Date.now() }
    if (navigator.onLine) {
        const err = await Promise.race([sendPatch(next), new Promise<string>(r => setTimeout(() => r('timeout'), 8000))])
        if (!err) { if (old) { await (await db()).delete('patches', next.id); emit() } return { status: 'sent' } }
        if (!offlineErr(err)) return { status: 'error', error: err }
    }
    try { await (await db()).put('patches', next); emit(); return { status: 'queued' } }
    catch (e) { return { status: 'error', error: 'Mất mạng và máy không lưu tạm được: ' + (e instanceof Error ? e.message : String(e)) } }
}

export async function discardPending(id: string) { try { await (await db()).delete('pending', id); emit() } catch { /* bỏ qua */ } }

let flushing = false
/** Gửi các lỗi đang chờ. Trả danh sách hạng mục vừa có lỗi mới (để tải lại). */
export async function flushIssues(): Promise<string[]> {
    if (flushing || !navigator.onLine) return []
    flushing = true
    const done: string[] = []
    try {
        for (const p of await pendingIssues()) {
            let err: string | null
            try { err = await sendOne(p) } catch (e) { err = e instanceof Error ? e.message : String(e) }
            const d = await db()
            if (!err) { await d.delete('pending', p.id); done.push(p.taskId); continue }
            await d.put('pending', { ...p, attempts: p.attempts + 1, error: err })
            if (offlineErr(err)) return done // vẫn chưa có sóng: để lần sau
        }
        for (const p of await pendingPatches()) {
            const err = await sendPatch(p)
            const d = await db()
            const now = (await d.get('patches', p.id)) as PendingPatch | undefined
            // Lỗi đã bị người khác xoá thì bỏ thay đổi; vừa sửa thêm trong lúc gửi thì giữ lại gửi tiếp
            if (!err || /không còn trên hạng mục/.test(err)) { if (now?.at === p.at) await d.delete('patches', p.id); done.push(p.taskId); continue }
            if (now?.at === p.at) await d.put('patches', { ...p, error: err })
            if (offlineErr(err)) break
        }
    } finally { flushing = false; emit() }
    return done
}

let started = false
const listeners = new Set<(taskIds: string[]) => void>()
/** Gọi khi mở màn công trường: có sóng lại / mở lại app / mỗi phút là tự gửi. */
export function startIssueSync(onSent: (taskIds: string[]) => void) {
    listeners.add(onSent)
    if (!started) {
        started = true
        const run = async () => { const ids = await flushIssues(); if (ids.length) listeners.forEach(l => l(ids)) }
        window.addEventListener('online', run)
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') run() })
        setInterval(run, 60_000)
        void run()
    }
    return () => { listeners.delete(onSent) }
}
