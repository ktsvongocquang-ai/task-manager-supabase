import { compressImageToBlob } from '../../utils/imageCompress'
import type { PlanMark } from './nghiemThuLogic'

/** Cạnh dài ảnh mặt bằng: đủ nét khi in A3, vẫn mở được trên điện thoại. */
const MAX = 3000

export interface PlanSource { pages: number; thumb: (i: number) => Promise<string>; blob: (i: number) => Promise<Blob> }

/** Đọc file mặt bằng (ảnh hoặc PDF). PDF nhiều trang thì chọn đúng trang của tầng. */
export async function openPlanFile(file: File): Promise<PlanSource> {
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
        return { pages: 1, thumb: async () => URL.createObjectURL(file), blob: () => compressImageToBlob(file, MAX, 0.85) }
    }
    const { getPdfDocumentFromArrayBuffer } = await import('../../utils/pdfUtils')
    const pdf = await getPdfDocumentFromArrayBuffer(await file.arrayBuffer())
    const draw = async (i: number, side: number) => {
        const page = await pdf.getPage(i + 1)
        const v1 = page.getViewport({ scale: 1 })
        const viewport = page.getViewport({ scale: side / Math.max(v1.width, v1.height) })
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height)
        const g = canvas.getContext('2d')!
        g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height)
        await page.render({ canvas, canvasContext: g, viewport }).promise
        return canvas
    }
    return {
        pages: pdf.numPages,
        thumb: async i => (await draw(i, 360)).toDataURL('image/jpeg', 0.7),
        blob: async i => {
            const c = await draw(i, MAX)
            return new Promise<Blob>((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('Không đọc được trang PDF.')), 'image/jpeg', 0.88))
        },
    }
}

/** Phần có nét vẽ của mặt bằng (bỏ viền trắng quanh bản vẽ) — luôn gồm đủ mọi vùng khoanh của tờ. Đơn vị: px ảnh. */
export function contentBox(im: HTMLImageElement, marks: PlanMark[]) {
    const nw = im.naturalWidth, nh = im.naturalHeight, k = Math.min(1, 700 / Math.max(nw, nh))
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(nw * k)); c.height = Math.max(1, Math.round(nh * k))
    const q = c.getContext('2d', { willReadFrequently: true })!
    q.fillStyle = '#fff'; q.fillRect(0, 0, c.width, c.height); q.drawImage(im, 0, 0, c.width, c.height)
    const d = q.getImageData(0, 0, c.width, c.height).data
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4
        if (d[i] + d[i + 1] + d[i + 2] < 705) { x0 = Math.min(x0, x / c.width); x1 = Math.max(x1, (x + 1) / c.width); y0 = Math.min(y0, y / c.height); y1 = Math.max(y1, (y + 1) / c.height) }
    }
    if (x1 <= x0 || y1 <= y0) { x0 = 0; y0 = 0; x1 = 1; y1 = 1 }
    for (const m of marks) { x0 = Math.min(x0, m.x - m.rx); x1 = Math.max(x1, m.x + m.rx); y0 = Math.min(y0, m.y - m.ry); y1 = Math.max(y1, m.y + m.ry) }
    const pad = 0.012
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(1, x1 + pad); y1 = Math.min(1, y1 + pad)
    return { x: x0 * nw, y: y0 * nh, w: (x1 - x0) * nw, h: (y1 - y0) * nh }
}
