import { supabase } from '../../services/supabase'
import { isNetworkError } from '../../services/offlineQueue'

/**
 * HÀNG CHỜ GHI khi mất sóng cho 2 thao tác chưa có hàng chờ riêng:
 *   • tick xong / đổi % hạng mục   • lưu nhật ký ngày
 * (Ghi nhanh và lỗi kèm ảnh đã có hàng chờ riêng trong noteStore / issueStore.)
 * Mất sóng → cất vào máy (localStorage), có sóng lại / mở lại app thì tự gửi. Cùng 1 hạng mục hoặc cùng 1 ngày nhật ký chỉ giữ bản mới nhất.
 */
type TaskW = { kind: 'task'; key: string; taskId: string; fields: Record<string, unknown>; at: number }
type DiaryW = { kind: 'diary'; key: string; id: string | null; payload: Record<string, unknown>; at: number }
type W = TaskW | DiaryW

const KEY = 'dqh.write.queue.v1'
const EVT = 'dqh-write-queue'
const read = (): W[] => { try { return JSON.parse(localStorage.getItem(KEY) || '[]') as W[] } catch { return [] } }
const write = (l: W[]) => { try { localStorage.setItem(KEY, JSON.stringify(l)) } catch { /* bộ nhớ đầy */ } try { window.dispatchEvent(new Event(EVT)) } catch { /* bỏ qua */ } }
const put = (w: W) => { const l = read(); const old = l.find(x => x.key === w.key); write([...l.filter(x => x.key !== w.key), w.kind === 'task' && old?.kind === 'task' ? { ...w, fields: { ...old.fields, ...w.fields } } : w]) }

export const pendingWrites = () => read().length
export const onWriteQueueChange = (cb: () => void) => { window.addEventListener(EVT, cb); return () => window.removeEventListener(EVT, cb) }

async function sendTask(w: TaskW): Promise<string | null> {
    const { error } = await supabase.from('construction_tasks').update(w.fields).eq('id', w.taskId)
    return error ? error.message : null
}
async function sendDiary(w: DiaryW): Promise<{ err: string | null; id?: string }> {
    let id = w.id
    if (!id) {       // có thể đã có nhật ký đầy đủ của ngày này (máy khác vừa lưu) → cập nhật, không tạo bản thứ hai
        const { data, error } = await supabase.from('daily_logs').select('id').eq('project_id', w.payload.project_id as string).eq('date', w.payload.date as string).eq('entry_mode', 'full').limit(1)
        if (error) return { err: error.message }
        id = (data?.[0]?.id as string) || null
    }
    if (id) { const { error } = await supabase.from('daily_logs').update(w.payload).eq('id', id); return { err: error ? error.message : null, id } }
    const r = await supabase.from('daily_logs').insert(w.payload).select('id').single()
    return { err: r.error ? r.error.message : null, id: r.data?.id as string | undefined }
}

export type WriteResult = { ok: true; queued: boolean; id?: string } | { ok: false; error: string }

/** Lưu trạng thái / % hạng mục. Mất sóng → xếp hàng chờ, vẫn trả ok để giao diện giữ giá trị vừa chạm. */
export async function saveTaskFields(taskId: string, fields: Record<string, unknown>): Promise<WriteResult> {
    const w: TaskW = { kind: 'task', key: 't:' + taskId, taskId, fields, at: Date.now() }
    if (!navigator.onLine) { put(w); return { ok: true, queued: true } }
    let err: string | null
    try { err = await sendTask(w) } catch (e) { err = e instanceof Error ? e.message : String(e) }
    if (!err) return { ok: true, queued: false }
    if (isNetworkError(err)) { put(w); return { ok: true, queued: true } }
    return { ok: false, error: err }
}

/** Lưu nhật ký ngày (1 bản đầy đủ / công trình / ngày). Mất sóng → xếp hàng chờ. */
export async function saveDiaryRow(payload: Record<string, unknown>, id: string | null): Promise<WriteResult> {
    const w: DiaryW = { kind: 'diary', key: `d:${payload.project_id}:${payload.date}`, id, payload, at: Date.now() }
    if (!navigator.onLine) { put(w); return { ok: true, queued: true } }
    let r: { err: string | null; id?: string }
    try { r = await sendDiary(w) } catch (e) { r = { err: e instanceof Error ? e.message : String(e) } }
    if (!r.err) { write(read().filter(x => x.key !== w.key)); return { ok: true, queued: false, id: r.id } }
    if (isNetworkError(r.err)) { put(w); return { ok: true, queued: true } }
    return { ok: false, error: r.err }
}

let flushing = false
export async function flushWrites(): Promise<number> {
    if (!navigator.onLine || flushing) return 0
    flushing = true
    let sent = 0
    try {
        for (const w of read().sort((a, b) => a.at - b.at)) {
            let err: string | null
            try { err = w.kind === 'task' ? await sendTask(w) : (await sendDiary(w)).err } catch (e) { err = e instanceof Error ? e.message : String(e) }
            if (err && isNetworkError(err)) break          // vẫn chưa có mạng: dừng, lần sau thử lại
            // gửi được, hoặc máy chủ từ chối hẳn (dữ liệu sai) → bỏ khỏi hàng chờ để không kẹt mãi. Chỉ gỡ đúng bản đã gửi (người dùng có thể vừa ghi bản mới hơn).
            write(read().filter(x => !(x.key === w.key && x.at === w.at)))
            if (!err) sent++
        }
    } finally { flushing = false }
    return sent
}

let started = false
const listeners = new Set<() => void>()
export function startWriteSync(onSent: () => void) {
    listeners.add(onSent)
    if (!started) {
        started = true
        const run = async () => { if (await flushWrites()) listeners.forEach(l => l()) }
        window.addEventListener('online', run)
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void run() })
        setInterval(run, 60_000)
        void run()
    }
    return () => { listeners.delete(onSent) }
}
