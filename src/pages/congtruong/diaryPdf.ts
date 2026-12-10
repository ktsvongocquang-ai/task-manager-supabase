/** jsPDF nặng ~350KB → chỉ tải khi thật sự xuất PDF. */
const loadPdf = async () => (await import('jspdf')).default

/**
 * PDF NHẬT KÝ NGÀY: chữ báo cáo + ảnh trong ngày (6 ảnh/trang, có chú thích). Gửi kèm tin Zalo,
 * để người báo cáo không phải gửi tay từng ảnh. Vẽ bằng canvas (chữ tiếng Việt dùng font hệ thống) rồi ghép PDF.
 */

/** group: tên nhóm (VD tầng) — ảnh cùng nhóm đứng liền nhau dưới 1 tiêu đề. */
export interface DiaryPdfPhoto { url: string; caption: string; group?: string }
export interface DiaryPdfInput { projectName: string; dateLabel: string; author?: string; sections: { title: string; body: string }[]; photos: DiaryPdfPhoto[] }

const W = 1240, H = 1754, M = 64
const PT = 595.28 / W
const FONT = '"Be Vietnam Pro", "Segoe UI", Roboto, Arial, sans-serif'

const loadImg = (url: string) => new Promise<HTMLImageElement | null>(res => {
    const im = new Image(); im.crossOrigin = 'anonymous'
    im.onload = () => res(im); im.onerror = () => res(null); im.src = url
})

export async function buildDiaryPdf(input: DiaryPdfInput): Promise<Blob> {
    const pages: { canvas: HTMLCanvasElement; links: { x: number; y: number; w: number; h: number; url: string }[] }[] = []
    let g!: CanvasRenderingContext2D
    let links: typeof pages[number]['links'] = []
    let y = M
    const bottom = H - M - 40
    const newPage = () => {
        const c = document.createElement('canvas'); c.width = W; c.height = H
        g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)
        links = []; pages.push({ canvas: c, links }); y = M
    }
    const text = (s: string, x: number, yy: number, size: number, weight = 400, color = '#1b1b1b', align: CanvasTextAlign = 'left') => {
        g.font = `${weight} ${size}px ${FONT}`; g.fillStyle = color; g.textAlign = align; g.fillText(s, x, yy)
    }
    const wrap = (s: string, size: number, weight: number, maxW: number, maxLines = 999) => {
        g.font = `${weight} ${size}px ${FONT}`
        const out: string[] = []
        for (const para of String(s || '').split('\n')) {
            let line = ''
            for (const w of para.split(' ')) {
                const t = line ? `${line} ${w}` : w
                if (g.measureText(t).width > maxW && line) { out.push(line); line = w } else line = t
            }
            out.push(line)
        }
        if (out.length > maxLines) { const cut = out.slice(0, maxLines); cut[maxLines - 1] += '…'; return cut }
        return out
    }
    const cover = (im: HTMLImageElement, x: number, yy: number, w: number, h: number) => {
        const k = Math.max(w / im.naturalWidth, h / im.naturalHeight), sw = w / k, sh = h / k
        g.drawImage(im, (im.naturalWidth - sw) / 2, (im.naturalHeight - sh) / 2, sw, sh, x, yy, w, h)
    }

    newPage()
    g.fillStyle = '#7A1216'; g.fillRect(0, 0, W, 10)
    text('NHẬT KÝ THI CÔNG', M, y + 34, 34, 700); y += 60
    text(input.projectName, M, y + 26, 24, 600, '#7A1216'); y += 40
    text(`Ngày: ${input.dateLabel}${input.author ? `   ·   Người báo cáo: ${input.author}` : ''}   ·   ${input.photos.length} ảnh`, M, y + 20, 19, 400, '#555'); y += 40

    for (const s of input.sections) {
        if (!s.body.trim()) continue
        const lines = wrap(s.body, 19, 400, W - 2 * M)
        if (y + 40 + Math.min(lines.length, 3) * 28 > bottom) newPage()
        g.fillStyle = '#e6e2da'; g.fillRect(M, y, W - 2 * M, 1); y += 14
        text(s.title, M, y + 22, 21, 700); y += 34
        for (const l of lines) { if (y + 28 > bottom) newPage(); text(l, M, y + 20, 19, 400, '#333'); y += 28 }
        y += 10
    }

    if (input.photos.length) {
        const COLS = 2, GAP = 24, RGAP = 18
        const cw = Math.floor((W - 2 * M - GAP) / COLS), ph = Math.round(cw * 0.62), ch = ph + 58
        y += 6
        if (y + 40 + ch > bottom) newPage()
        text('Ảnh trong ngày', M, y + 22, 21, 700); y += 36
        let col = 0
        let curGroup: string | undefined
        for (const p of input.photos) {
            if (p.group && p.group !== curGroup) {
                if (col) { col = 0; y += ch + RGAP }
                if (y + 44 + ch > bottom) newPage()
                g.fillStyle = '#7A1216'; g.fillRect(M, y + 6, 6, 26)
                text(p.group.toUpperCase(), M + 16, y + 28, 20, 700, '#7A1216'); y += 44
                curGroup = p.group
            }
            if (col === 0 && y + ch > bottom) newPage()
            const x0 = M + col * (cw + GAP)
            g.fillStyle = '#f4f2ee'; g.fillRect(x0, y, cw, ph)
            const im = await loadImg(p.url)
            if (im) { cover(im, x0, y, cw, ph); links.push({ x: x0, y, w: cw, h: ph, url: p.url }) }
            else text('Không tải được ảnh', x0 + cw / 2, y + ph / 2, 16, 400, '#999', 'center')
            wrap(p.caption, 16, 400, cw - 4, 2).forEach((l, k) => text(l, x0, y + ph + 22 + k * 22, 16, k ? 400 : 600, k ? '#555' : '#1b1b1b'))
            col++
            if (col === COLS) { col = 0; y += ch + RGAP }
        }
    }

    const jsPDF = await loadPdf()
    const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
    pages.forEach(({ canvas, links: pl }, i) => {
        const gg = canvas.getContext('2d')!
        gg.font = `400 15px ${FONT}`; gg.fillStyle = '#999'
        gg.textAlign = 'left'; gg.fillText(`DQH Architects · ${input.projectName} · ${input.dateLabel}`, M, H - 36)
        gg.textAlign = 'right'; gg.fillText(`Trang ${i + 1}/${pages.length}`, W - M, H - 36)
        if (i) pdf.addPage()
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.85), 'JPEG', 0, 0, 595.28, 841.89)
        pl.forEach(l => { if (/^https:\/\//.test(l.url)) pdf.link(l.x * PT, l.y * PT, l.w * PT, l.h * PT, { url: l.url }) })
    })
    return pdf.output('blob')
}
