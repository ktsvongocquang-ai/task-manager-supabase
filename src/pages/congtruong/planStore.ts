/**
 * MẶT BẰNG LƯU TRÊN MÁY — công trình không có mạng vẫn mở được bản vẽ để ghim lỗi.
 * Mở công trình lúc có mạng là app tự tải sẵn mặt bằng mọi tầng (xem HangMucTab). Link ảnh không bao giờ đổi nội dung
 * (thay mặt bằng = link mới) nên có rồi thì dùng luôn, không tải lại.
 */
const NAME = 'dqh-mat-bang-v1'
const urls = new Map<string, string>()
const running = new Map<string, Promise<string>>()

const open = async () => { try { return typeof caches === 'undefined' ? null : await caches.open(NAME) } catch { return null } }

/** Cất ngay ảnh vừa nạp, khỏi tải lại. */
export async function keepPlan(url: string, blob: Blob) {
    urls.set(url, URL.createObjectURL(blob))
    try { await (await open())?.put(url, new Response(blob, { headers: { 'content-type': blob.type } })) } catch { /* máy đầy: vẫn dùng được lúc có mạng */ }
}

/** Link hiển thị của mặt bằng: ưu tiên bản trên máy, chưa có thì tải và cất lại. */
export function planSrc(url: string): Promise<string> {
    const have = urls.get(url)
    if (have) return Promise.resolve(have)
    const now = running.get(url)
    if (now) return now
    const job = (async () => {
        const c = await open()
        let blob = await (await c?.match(url).catch(() => undefined))?.blob()
        if (!blob) {
            const res = await fetch(url)
            if (!res.ok) throw new Error('HTTP ' + res.status)
            blob = await res.blob()
            await c?.put(url, new Response(blob, { headers: { 'content-type': blob.type } })).catch(() => undefined)
        }
        const src = URL.createObjectURL(blob)
        urls.set(url, src)
        return src
    })().finally(() => running.delete(url))
    running.set(url, job)
    return job
}

/** Tải sẵn mọi tầng (chạy ngầm, lần lượt để không chiếm mạng). Trả số tầng đã có trên máy. */
export async function cachePlans(list: string[]): Promise<number> {
    let n = 0
    for (const u of list) { try { await planSrc(u); n++ } catch { /* mất mạng: lần sau */ } }
    if (n) try { await navigator.storage?.persist?.() } catch { /* trình duyệt không hỗ trợ */ }
    return n
}
