/**
 * Chèn chữ lên ảnh (mã lỗi, mô tả, vị trí, đội, công trình, giờ chụp) để lưu về máy / gửi Zalo:
 * mở ảnh trong thư viện là biết ngay lỗi gì, ở đâu, của ai — không cần mở app.
 * Ảnh gốc lưu trong app KHÔNG bị chèn chữ.
 */
const load = (blob: Blob) => new Promise<HTMLImageElement>((ok, fail) => {
    const url = URL.createObjectURL(blob), img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); ok(img) }
    img.onerror = () => { URL.revokeObjectURL(url); fail(new Error('Không đọc được ảnh')) }
    img.src = url
})

function wrap(g: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
    const words = text.split(/\s+/).filter(Boolean), out: string[] = []
    let line = ''
    for (const w of words) {
        const t = line ? line + ' ' + w : w
        if (g.measureText(t).width <= maxW || !line) line = t
        else { out.push(line); line = w; if (out.length === maxLines) break }
    }
    if (out.length < maxLines && line) out.push(line)
    if (out.length === maxLines && words.join(' ').length > out.join(' ').length) out[maxLines - 1] = out[maxLines - 1].replace(/.{0,2}$/, '…')
    return out
}

export interface StampText { badge?: string; title: string; lines: string[] }

export async function stampImage(blob: Blob, t: StampText, maxSide = 1600): Promise<Blob> {
    const img = await load(blob)
    const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
    const W = Math.round(img.naturalWidth * k), H = Math.round(img.naturalHeight * k)
    const c = document.createElement('canvas'); c.width = W; c.height = H
    const g = c.getContext('2d')!
    g.drawImage(img, 0, 0, W, H)
    const u = Math.max(14, Math.round(Math.min(W, H) / 26))           // cỡ chữ theo ảnh
    const pad = Math.round(u * 0.8), maxW = W - pad * 2
    const F = "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif"
    g.font = `700 ${Math.round(u * 1.15)}px ${F}`
    const titleLines = wrap(g, t.title, maxW - (t.badge ? g.measureText(t.badge).width + u * 1.4 : 0), 2)
    g.font = `500 ${u}px ${F}`
    const sub = t.lines.filter(Boolean).flatMap(l => wrap(g, l, maxW, 1))
    const th = Math.round(u * 1.15 * 1.3), sh = Math.round(u * 1.35)
    const bandH = pad * 2 + titleLines.length * th + sub.length * sh
    const grad = g.createLinearGradient(0, H - bandH - u * 2, 0, H)
    grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(0.25, 'rgba(0,0,0,0.62)'); grad.addColorStop(1, 'rgba(0,0,0,0.82)')
    g.fillStyle = grad; g.fillRect(0, H - bandH - u * 2, W, bandH + u * 2)
    let y = H - bandH + pad
    g.textBaseline = 'top'
    let x = pad
    g.font = `700 ${Math.round(u * 1.15)}px ${F}`
    if (t.badge) {
        const bw = g.measureText(t.badge).width + u * 0.9
        g.fillStyle = '#C8102E'; g.fillRect(x, y - u * 0.12, bw, th)
        g.fillStyle = '#fff'; g.fillText(t.badge, x + u * 0.45, y)
        x += bw + u * 0.5
    }
    g.fillStyle = '#fff'
    titleLines.forEach((l, i) => { g.fillText(l, i === 0 ? x : pad, y); y += th })
    g.font = `500 ${u}px ${F}`; g.fillStyle = 'rgba(255,255,255,0.92)'
    sub.forEach(l => { g.fillText(l, pad, y); y += sh })
    return new Promise<Blob>((ok, fail) => c.toBlob(b => (b ? ok(b) : fail(new Error('Không tạo được ảnh'))), 'image/jpeg', 0.88))
}

/**
 * Đưa ảnh về máy. Điện thoại: mở bảng chia sẻ (iPhone có "Lưu N hình ảnh" vào Ảnh; trình duyệt không được phép tự ghi vào thư viện).
 * Máy không có bảng chia sẻ: tải từng file về thư mục Tải xuống.
 * Trả 'shared' | 'downloaded' | 'cancelled' | 'blocked' (blocked = trình duyệt đòi người dùng bấm 1 nút).
 */
export async function saveImagesToDevice(files: File[]): Promise<'shared' | 'downloaded' | 'cancelled' | 'blocked'> {
    if (!files.length) return 'cancelled'
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
    if (nav.share && nav.canShare?.({ files })) {
        try { await nav.share({ files }); return 'shared' }
        catch (e) {
            if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled'
            if (e instanceof DOMException && e.name === 'NotAllowedError') return 'blocked'
        }
    }
    for (const f of files) {
        const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name
        document.body.appendChild(a); a.click(); a.remove()
        await new Promise(r => setTimeout(r, 150))
    }
    return 'downloaded'
}
