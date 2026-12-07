import jsPDF from 'jspdf'
import { beforePhotos, locationOf, type SiteIssue } from './hangMucLogic'

/**
 * PDF DANH SÁCH LỖI GỬI ĐỘI / NHÀ THẦU.
 * Vẽ từng trang A4 lên canvas (chữ tiếng Việt dùng font hệ thống, không cần nhúng font vào jsPDF), rồi ghép thành PDF.
 * Mỗi lỗi chiếm khoảng nửa trang: số, mô tả, vị trí (tầng · khu vực), hạng mục, đội, hạn sửa, ảnh lớn.
 * Bấm vào ảnh trong PDF mở ảnh gốc (link) để phóng to cho nét.
 */

export interface DefectPdfItem { no: number; taskName: string; issue: SiteIssue; team?: string }
export interface DefectPdfInput { projectName: string; team: string; items: DefectPdfItem[]; today: string; author?: string }

const W = 1240, H = 1754, M = 64 // A4 ~150 dpi
const PT = 595.28 / W // px canvas → pt PDF
const FONT = '"Be Vietnam Pro", "Segoe UI", Roboto, Arial, sans-serif'

const loadImg = (url: string) => new Promise<HTMLImageElement | null>(res => {
    const im = new Image()
    im.crossOrigin = 'anonymous'
    im.onload = () => res(im)
    im.onerror = () => res(null)
    im.src = url
})

const fmtD = (s?: string | null) => { if (!s) return '—'; const [y, m, d] = s.slice(0, 10).split('-'); return `${d}/${m}/${y}` }

type Link = { x: number; y: number; w: number; h: number; url: string }

export async function buildDefectPdf(input: DefectPdfInput): Promise<Blob> {
    const pages: { canvas: HTMLCanvasElement; links: Link[] }[] = []
    let g!: CanvasRenderingContext2D
    let links: Link[] = []
    let y = M
    const newPage = () => {
        const c = document.createElement('canvas'); c.width = W; c.height = H
        g = c.getContext('2d')!
        g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)
        links = []
        pages.push({ canvas: c, links }); y = M
    }
    const text = (s: string, x: number, yy: number, size: number, weight = 400, color = '#1b1b1b', align: CanvasTextAlign = 'left') => {
        g.font = `${weight} ${size}px ${FONT}`; g.fillStyle = color; g.textAlign = align; g.fillText(s, x, yy)
    }
    const wrap = (s: string, size: number, weight: number, maxW: number, maxLines = 99) => {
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

    // Trang đầu: tiêu đề
    newPage()
    g.fillStyle = '#7A1216'; g.fillRect(0, 0, W, 10)
    text('DANH SÁCH LỖI CẦN KHẮC PHỤC', M, y + 34, 34, 700); y += 62
    text(input.projectName, M, y + 26, 24, 600, '#7A1216'); y += 42
    text(`Gửi: ${input.team}   ·   Ngày: ${fmtD(input.today)}   ·   ${input.items.length} lỗi${input.author ? `   ·   Lập: ${input.author}` : ''}`, M, y + 20, 19, 400, '#555'); y += 36
    wrap('Sửa đúng hạn, chụp ảnh sau khi sửa và trả lời theo số lỗi (VD "Lỗi 3 xong") trong nhóm Zalo. Lỗi chỉ đóng khi giám sát DQH kiểm tra tại chỗ. Bấm vào ảnh để xem ảnh gốc.', 17, 400, W - 2 * M)
        .forEach(l => { text(l, M, y + 18, 17, 400, '#333'); y += 25 })
    y += 14

    const bottom = H - M - 40
    for (const it of input.items) {
        const iss = it.issue
        const before = beforePhotos(iss).slice(0, 2)
        const slots: { url?: string; label: string }[] = [
            ...(before.length ? before : [undefined]).map((url, k) => ({ url, label: before.length > 1 ? `Ảnh lỗi ${k + 1}` : 'Ảnh lỗi' })),
            { url: iss.photoAfter || undefined, label: 'Ảnh đã sửa' },
        ]
        const gap = 16
        const pw = Math.floor((W - 2 * M - gap * (slots.length - 1)) / slots.length)
        const ph = Math.round(pw * (slots.length > 2 ? 0.8 : 0.72))
        const titleLines = wrap(iss.title || 'Lỗi chưa mô tả', 26, 700, W - 2 * M - 70, 2)
        const loc = locationOf(iss)
        const metaA = loc ? `Vị trí: ${loc}` : ''
        const metaB = [`Hạng mục: ${it.taskName}`, it.team ? `Đội: ${it.team}` : null, `Hạn sửa: ${fmtD(iss.dueDate)}`, iss.status === 'FIXING' ? 'Đang sửa' : iss.status === 'RESOLVED' ? 'Đã sửa' : 'Chưa sửa'].filter(Boolean).join('   ·   ')
        const locLines = metaA ? wrap(metaA, 19, 600, W - 2 * M - 70) : []
        const metaLines = [...locLines, ...wrap(metaB, 19, 400, W - 2 * M - 70)]
        const blockH = 18 + titleLines.length * 34 + metaLines.length * 27 + 14 + ph + 34
        if (y + blockH > bottom) newPage()

        g.fillStyle = '#e6e2da'; g.fillRect(M, y, W - 2 * M, 1); y += 18
        g.beginPath(); g.arc(M + 26, y + 26, 26, 0, Math.PI * 2); g.fillStyle = iss.status === 'RESOLVED' ? '#3FA86B' : '#E5484D'; g.fill()
        text(String(it.no), M + 26, y + 34, 22, 700, '#fff', 'center')
        let ty = y + 28
        titleLines.forEach(l => { text(l, M + 70, ty, 26, 700); ty += 34 })
        metaLines.forEach((l, k) => { const isLoc = k < locLines.length; text(l, M + 70, ty, 19, isLoc ? 600 : 400, isLoc ? '#7A1216' : '#555'); ty += 27 })
        y = Math.max(ty, y + 60) + 4

        for (let k = 0; k < slots.length; k++) {
            const { url, label } = slots[k]
            const x = M + k * (pw + gap)
            g.fillStyle = '#f4f2ee'; g.fillRect(x, y, pw, ph)
            const im = url ? await loadImg(url) : null
            if (im) {
                cover(im, x, y, pw, ph)
                links.push({ x, y, w: pw, h: ph, url: url! })
            } else {
                text(k === slots.length - 1 ? 'Chờ ảnh sau khi sửa' : 'Không có ảnh', x + pw / 2, y + ph / 2 + 6, 17, 400, '#999', 'center')
            }
            text(label + (im ? '  (bấm để xem ảnh gốc)' : ''), x, y + ph + 22, 14, 400, '#888')
        }
        y += ph + 34
    }

    const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
    pages.forEach(({ canvas, links: pageLinks }, i) => {
        const gg = canvas.getContext('2d')!
        gg.font = `400 15px ${FONT}`; gg.fillStyle = '#999'
        gg.textAlign = 'left'; gg.fillText(`DQH Architects · ${input.projectName} · ${input.team}`, M, H - 36)
        gg.textAlign = 'right'; gg.fillText(`Trang ${i + 1}/${pages.length}`, W - M, H - 36)
        if (i) pdf.addPage()
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.85), 'JPEG', 0, 0, 595.28, 841.89)
        pageLinks.forEach(l => { if (/^https:\/\//.test(l.url)) pdf.link(l.x * PT, l.y * PT, l.w * PT, l.h * PT, { url: l.url }) })
    })
    return pdf.output('blob')
}

/** Gửi PDF: điện thoại mở bảng chia sẻ (chọn Zalo, gửi thẳng cho đội), máy tính thì tải file về. */
export async function shareOrDownloadPdf(blob: Blob, filename: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
    const file = new File([blob], filename, { type: 'application/pdf' })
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

export const pdfFileName = (projectName: string, team: string, today: string) =>
    `Loi ${team} ${projectName} ${today}`.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
        .replace(/[^\w\s-]/g, '').replace(/\s+/g, ' ').trim() + '.pdf'
