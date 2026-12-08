import { layoutPage, pageTitle, PAGE_H, PAGE_W, type Rect, type SitePage } from './hienTruong'

/** Vẽ 1 trang hiện trường thành ảnh PNG (16:9) để gửi Zalo cho chủ đầu tư. */

const RED = '#C8102E'
const INK = '#1a1a1a'

function loadImg(url: string): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
        const img = new Image()
        img.crossOrigin = 'anonymous'
        img.onload = () => resolve(img)
        img.onerror = () => resolve(null)
        img.src = url
    })
}

function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, r: Rect) {
    const s = Math.max(r.w / img.naturalWidth, r.h / img.naturalHeight)
    const w = r.w / s, h = r.h / s
    ctx.drawImage(img, (img.naturalWidth - w) / 2, (img.naturalHeight - h) / 2, w, h, r.x, r.y, r.w, r.h)
}

export async function renderSitePage(page: SitePage, projectName: string): Promise<Blob> {
    const canvas = document.createElement('canvas')
    canvas.width = PAGE_W; canvas.height = PAGE_H
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, PAGE_W, PAGE_H)
    const imgs = await Promise.all(page.photos.map(p => loadImg(p.url)))

    if (page.photos.every(p => p.archive) && imgs[0]) {
        // Trang Canva cũ: giữ nguyên
        const img = imgs[0]
        const s = Math.min(PAGE_W / img.naturalWidth, PAGE_H / img.naturalHeight)
        const w = img.naturalWidth * s, h = img.naturalHeight * s
        ctx.drawImage(img, (PAGE_W - w) / 2, (PAGE_H - h) / 2, w, h)
    } else {
        const { header, cells } = layoutPage(page.photos.length)
        ctx.textBaseline = 'top'
        ctx.fillStyle = RED
        ctx.font = 'bold 44px Arial, sans-serif'
        ctx.fillText('HÌNH ẢNH HIỆN TRƯỜNG', header.x, header.y + 4)
        ctx.font = 'bold 34px Arial, sans-serif'
        ctx.fillText(pageTitle(page) + ` · ${page.part.toUpperCase()}`, header.x, header.y + 62)
        ctx.textAlign = 'right'
        ctx.fillStyle = INK
        ctx.font = 'bold 30px Arial, sans-serif'
        ctx.fillText('DQH ARCHITECTS', header.x + header.w, header.y + 8)
        ctx.font = '22px Arial, sans-serif'
        ctx.fillStyle = '#666'
        ctx.fillText(projectName.toUpperCase(), header.x + header.w, header.y + 48)
        if (page.items.length) ctx.fillText(page.items.slice(0, 3).join(' · '), header.x + header.w, header.y + 80)
        ctx.textAlign = 'left'
        cells.forEach((r, i) => {
            const img = imgs[i]
            if (img) drawCover(ctx, img, r)
            else { ctx.fillStyle = '#eee'; ctx.fillRect(r.x, r.y, r.w, r.h) }
        })
    }
    return await new Promise<Blob>((resolve, reject) => {
        try {
            canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Không xuất được ảnh (ảnh nguồn chặn tải).'))), 'image/jpeg', 0.9)
        } catch (e) { reject(e instanceof Error ? e : new Error('Không xuất được ảnh')) }
    })
}

export async function shareOrDownloadImage(blob: Blob, filename: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
    const file = new File([blob], filename, { type: blob.type || 'image/jpeg' })
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
    if (nav.share && nav.canShare?.({ files: [file] })) {
        try { await nav.share({ files: [file], title: filename }); return 'shared' }
        catch (e) { if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled' }
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = filename
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
    return 'downloaded'
}
