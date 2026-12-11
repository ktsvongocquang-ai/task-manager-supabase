/** Bản đang chạy trên máy này và cách hỏi / nạp bản mới nhất. */
declare const __APP_BUILD__: { id: string; label: string } | undefined
export const BUILD: { id: string; label: string } = typeof __APP_BUILD__ !== 'undefined' && __APP_BUILD__ ? __APP_BUILD__ : { id: 'dev', label: 'thử nghiệm' }

/** Mã bản mới nhất trên máy chủ (null = mất sóng / không hỏi được). */
export async function latestBuild(): Promise<{ id: string; label: string } | null> {
    try {
        const r = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
        if (!r.ok) return null
        const j = await r.json()
        return j && typeof j.id === 'string' ? j : null
    } catch { return null }
}

/**
 * Nạp bản mới NGAY: bỏ bộ nhớ đệm của app rồi tải lại trang. Dữ liệu chờ gửi (ảnh, lỗi, nhật ký lưu trên máy) không nằm trong
 * bộ nhớ đệm này nên không mất. Chỉ gọi khi đang có mạng.
 */
export async function forceUpdate() {
    try { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))) } catch { /* bỏ qua */ }
    try { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(r => r.unregister())) } catch { /* bỏ qua */ }
    location.reload()
}
