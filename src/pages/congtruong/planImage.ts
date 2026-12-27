import { compressImageToBlob } from '../../utils/imageCompress'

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
