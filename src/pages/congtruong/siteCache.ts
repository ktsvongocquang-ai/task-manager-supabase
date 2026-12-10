import { openDB } from 'idb'

/**
 * Bản lưu đệm trên máy cho màn công trường: mở app là thấy ngay dữ liệu lần trước (kể cả khi sóng yếu / mất sóng),
 * rồi mới tải bản mới từ máy chủ đè lên. Chỉ để ĐỌC nhanh — nguồn đúng vẫn là máy chủ.
 */
const db = () => openDB('dqh-site-cache', 1, { upgrade(d) { d.createObjectStore('kv') } })

export async function cacheGet<T>(key: string): Promise<T | null> {
    try { return ((await (await db()).get('kv', key)) as { v: T } | undefined)?.v ?? null } catch { return null }
}
export async function cacheSet(key: string, v: unknown): Promise<void> {
    try { await (await db()).put('kv', { v, at: Date.now() }, key) } catch { /* máy không cho lưu (riêng tư / đầy) */ }
}
/** Đăng xuất: xoá sạch để người khác dùng chung máy không thấy dữ liệu cũ. */
export async function cacheClear(): Promise<void> {
    try { await (await db()).clear('kv') } catch { /* bỏ qua */ }
}
