/** jsPDF nặng ~350KB → chỉ tải khi thật sự xuất PDF. */
const loadPdf = async () => (await import('jspdf')).default
import { beforePhotos, defectCode, locationOf, type SiteIssue } from './hangMucLogic'

/**
 * PDF DANH SÁCH LỖI GỬI ĐỘI / NHÀ THẦU.
 * Vẽ từng trang A4 lên canvas (chữ tiếng Việt dùng font hệ thống, không cần nhúng font vào jsPDF), rồi ghép thành PDF.
 * Lưới 2×3 = 6 lỗi/trang: ảnh (có ảnh đã sửa thì Trước | Sau), số, mô tả, vị trí (tầng · khu vực), hạng mục, hạn sửa.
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
    wrap(`Sửa đúng hạn. Sửa xong nhắn vào nhóm Zalo: mã lỗi + "xong" KÈM ẢNH sau khi sửa (VD "${input.items[0] ? defectCode(input.items[0].issue.id) : 'L7K2Q'} xong"). Lỗi chỉ đóng khi giám sát DQH kiểm tra tại chỗ. Bấm vào ảnh để xem ảnh gốc.`, 17, 400, W - 2 * M)
        .forEach(l => { text(l, M, y + 18, 17, 400, '#333'); y += 25 })
    y += 10

    // Lưới 2 cột × 3 hàng = 6 lỗi/trang: ảnh trên, chữ dưới. Có ảnh đã sửa thì chia đôi khung ảnh (Trước | Sau).
    const bottom = H - M - 40
    const COLS = 2, GAP = 24, RGAP = 22
    const cw = Math.floor((W - 2 * M - GAP) / COLS)
    const ph = Math.round(cw * 0.56)
    const TXT = 136
    const ch = ph + TXT
    let col = 0
    const nextRow = () => { col = 0; y += ch + RGAP }
    for (const it of input.items) {
        if (col === 0 && y + ch > bottom) newPage()
        const iss = it.issue
        const x0 = M + col * (cw + GAP)
        const before = beforePhotos(iss).slice(0, 2)
        const panels: { url?: string; tag?: string }[] = before.length ? before.map(u => ({ url: u, tag: iss.photoAfter ? 'Trước' : undefined })) : [{}]
        if (iss.photoAfter) panels.push({ url: iss.photoAfter, tag: 'Sau' })
        const pg = 6, pw = Math.floor((cw - pg * (panels.length - 1)) / panels.length)
        for (let k = 0; k < panels.length; k++) {
            const px = x0 + k * (pw + pg), { url, tag } = panels[k]
            g.fillStyle = '#f4f2ee'; g.fillRect(px, y, pw, ph)
            const im = url ? await loadImg(url) : null
            if (im) { cover(im, px, y, pw, ph); links.push({ x: px, y, w: pw, h: ph, url: url! }) }
            else text('Không có ảnh', px + pw / 2, y + ph / 2 + 6, 16, 400, '#999', 'center')
            if (tag) {
                g.font = `700 15px ${FONT}`; const tw = g.measureText(tag).width + 16
                g.fillStyle = tag === 'Sau' ? '#3FA86B' : 'rgba(0,0,0,.55)'; g.fillRect(px + pw - tw - 8, y + 8, tw, 26)
                text(tag, px + pw - tw / 2 - 8, y + 27, 15, 700, '#fff', 'center')
            }
        }
        // Mã lỗi (duy nhất 1 cách gọi lỗi) đè góc trái trên ảnh — thợ nhắn "<mã> xong"
        const code = defectCode(iss.id)
        g.font = `700 22px ${FONT}`; const cwid = g.measureText(code).width + 24
        g.fillStyle = '#fff'; g.fillRect(x0 + 6, y + 6, cwid + 6, 40)
        g.fillStyle = iss.status === 'RESOLVED' ? '#3FA86B' : '#C8102E'; g.fillRect(x0 + 9, y + 9, cwid, 34)
        text(code, x0 + 9 + cwid / 2, y + 34, 22, 700, '#fff', 'center')

        let ty = y + ph + 30
        wrap(iss.title || 'Lỗi chưa mô tả', 21, 700, cw - 4, 2).forEach(l => { text(l, x0, ty, 21, 700); ty += 27 })
        const loc = locationOf(iss)
        if (loc) { wrap(`Vị trí: ${loc}`, 17, 600, cw - 4, 1).forEach(l => { text(l, x0, ty, 17, 600, '#7A1216'); ty += 24 }) }
        const meta = [it.taskName, it.team && it.team !== input.team ? `Đội: ${it.team}` : null, `Hạn ${fmtD(iss.dueDate)}`, iss.status === 'FIXING' ? 'Đang sửa' : iss.status === 'RESOLVED' ? 'Đã sửa' : 'Chưa sửa'].filter(Boolean).join(' · ')
        wrap(meta, 16, 400, cw - 4, loc ? 2 : 3).forEach(l => { text(l, x0, ty, 16, 400, '#555'); ty += 22 })

        col++
        if (col === COLS) nextRow()
    }

    const jsPDF = await loadPdf()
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
