import { defectCode, fold } from './hangMucLogic'
import { ROWS_PER_SHEET, photoSheets, sheetPages, teamColors, type MarkedRow, type PlanMark } from './nghiemThuLogic'

/**
 * TỜ A3 NGANG: mặt bằng khoanh số chiếm gần hết tờ, cột hẹp bên phải là danh sách theo số (lỗi, đội, hạn, ô ký đạt).
 * Tiêu đề chỉ là 2 nhãn nhỏ góc trái. Hình lỗi nằm ở tờ hình phía sau.
 * Vẽ lên canvas bằng font hệ thống như defectPdf.ts để chữ Việt không cần nhúng font.
 */
const W = 2480, H = 1754, M = 36 // A3 ~150 dpi
const LIST_W = 470, HEAD = 40, ROW = 120, STRIP = 60
const TOP = M, BOTTOM = H - M
const FONT = '"Be Vietnam Pro", "Segoe UI", Roboto, Arial, sans-serif'

const loadImg = (url: string) => new Promise<HTMLImageElement | null>(res => {
    const im = new Image()
    im.crossOrigin = 'anonymous'
    im.onload = () => res(im); im.onerror = () => res(null)
    im.src = url
})
/** Phần có nét vẽ của mặt bằng (bỏ viền trắng quanh bản vẽ) — luôn gồm đủ mọi vùng khoanh của tờ. Đơn vị: px ảnh. */
function contentBox(im: HTMLImageElement, marks: PlanMark[]) {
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
const ddmm = (s?: string | null) => s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : '—'

export interface AcceptanceSheetInput { projectName: string; label: string; today: string; author?: string; rows: MarkedRow[]; allRows: MarkedRow[]; plans: Record<string, string> }

export async function buildAcceptanceSheet(input: AcceptanceSheetInput): Promise<Blob> {
    const pages = sheetPages(input.rows, input.plans, ROWS_PER_SHEET)
    const photos = photoSheets(input.rows, input.plans), total = pages.length + photos.length
    if (!pages.length) throw new Error('Chưa có lỗi nào để xuất.')
    const colors = teamColors(input.allRows)
    const { default: jsPDF } = await import('jspdf')
    const pdf = new jsPDF({ unit: 'pt', format: 'a3', orientation: 'landscape', compress: true })
    const PW = pdf.internal.pageSize.getWidth(), PH = pdf.internal.pageSize.getHeight()
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H
    const g = canvas.getContext('2d')!
    const text = (s: string, x: number, y: number, size: number, weight = 400, color = '#1b1b1b', align: CanvasTextAlign = 'left') => {
        g.font = `${weight} ${size}px ${FONT}`; g.fillStyle = color; g.textAlign = align; g.fillText(s, x, y)
    }
    const wrap = (s: string, size: number, weight: number, maxW: number, maxLines: number) => {
        g.font = `${weight} ${size}px ${FONT}`
        const out: string[] = []; let line = ''
        for (const w of s.split(/\s+/)) { const t = line ? `${line} ${w}` : w; if (line && g.measureText(t).width > maxW) { out.push(line); line = w } else line = t }
        out.push(line)
        if (out.length > maxLines) { out.length = maxLines; out[maxLines - 1] += '…' }
        return out
    }
    const badge = (n: number, x: number, y: number, r: number, color: string) => {
        g.beginPath(); g.arc(x, y, r + 3, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill()
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = color; g.fill()
        text(String(n), x, y + r * 0.38, r * (n > 99 ? 0.85 : 1.1), 700, '#fff', 'center')
    }

    /** Hàng nhãn nhỏ góc trên trái: nhãn đậm + dòng thông tin. */
    const labels = (main: string, info: string, x: number, y: number, maxW: number) => {
        g.font = `700 26px ${FONT}`; const w = g.measureText(main).width + 32
        g.fillStyle = '#7A1216'; g.fillRect(x, y, w, 42); text(main, x + 16, y + 30, 26, 700, '#fff')
        text(wrap(info, 21, 400, maxW - w - 20, 1)[0], x + w + 18, y + 29, 21, 400, '#444')
    }
    const day = input.today.split('-').reverse().join('/')

    let planUrl = '', im: HTMLImageElement | null = null
    for (let p = 0; p < pages.length; p++) {
        const pg = pages[p]
        g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)

        // Mặt bằng
        const px = M, pw = W - 2 * M - LIST_W - 20, ph = BOTTOM - TOP
        if (planUrl !== pg.planUrl) { im = await loadImg(pg.planUrl); planUrl = pg.planUrl }
        if (!im) throw new Error(`Không tải được mặt bằng ${pg.floor}. Kiểm tra mạng rồi thử lại.`)
        const nw = im.naturalWidth, nh = im.naturalHeight
        const box = contentBox(im, pg.rows.map(r => r.issue.mark))
        const aw = pw - 20, ah = ph - STRIP - 10
        // Bản vẽ cao hẹp (nhà phố): xoay ngang nếu nhờ vậy to hơn ít nhất 15%. Số khoanh vẫn đứng thẳng.
        const kUp = Math.min(aw / box.w, ah / box.h), kTurn = Math.min(aw / box.h, ah / box.w), turn = kTurn > kUp * 1.15
        const k = turn ? kTurn : kUp, iw = (turn ? box.h : box.w) * k, ih = (turn ? box.w : box.h) * k
        const ix = px + 10 + (aw - iw) / 2, iy = TOP + STRIP + (ah - ih) / 2
        g.save(); g.translate(ix, turn ? iy + ih : iy); if (turn) g.rotate(-Math.PI / 2)
        g.drawImage(im, box.x, box.y, box.w, box.h, 0, 0, box.w * k, box.h * k); g.restore()
        g.strokeStyle = '#999'; g.lineWidth = 2; g.strokeRect(px, TOP, pw, ph)
        labels(`${pg.floor}${pg.parts > 1 ? ` (${pg.part}/${pg.parts})` : ''}`, [input.projectName, 'Lỗi cần sửa', day, input.label, input.author && `Lập: ${input.author}`].filter(Boolean).join(' · '), px + 10, TOP + 10, pw - 20)
        /** Tâm và bán kính vùng khoanh trên tờ giấy (đã tính cắt viền, xoay). */
        const place = (m: PlanMark) => {
            const u = (m.x * nw - box.x) * k, v = (m.y * nh - box.y) * k, a = m.rx * nw * k, b = m.ry * nh * k
            return turn ? { x: ix + v, y: iy + ih - u, rx: b, ry: a } : { x: ix + u, y: iy + v, rx: a, ry: b }
        }
        const colorOf = (r: MarkedRow) => colors.get(fold(r.team)) || '#C8102E'
        for (const r of pg.rows) {
            const m = place(r.issue.mark)
            g.beginPath(); g.ellipse(m.x, m.y, m.rx, m.ry, 0, 0, Math.PI * 2)
            g.strokeStyle = colorOf(r); g.lineWidth = 6; g.stroke()
        }
        for (const r of pg.rows) {
            const m = place(r.issue.mark)
            badge(r.no, Math.min(px + pw - 30, m.x + m.rx * 0.71), Math.max(TOP + STRIP + 26, m.y - m.ry * 0.71), 25, colorOf(r))
        }

        // Danh sách: cột hẹp
        const lx = W - M - LIST_W
        g.fillStyle = '#f1eeea'; g.fillRect(lx, TOP, LIST_W, HEAD)
        text('Lỗi cần sửa', lx + 62, TOP + 28, 21, 700); text('Đạt', lx + LIST_W - 40, TOP + 28, 21, 700, '#1b1b1b', 'center')
        for (let i = 0; i < pg.rows.length; i++) {
            const r = pg.rows[i], y = TOP + HEAD + i * ROW
            badge(r.no, lx + 28, y + 36, 23, colorOf(r))
            const tx = lx + 62, tw = LIST_W - 62 - 88
            // Mô tả dài thì thu chữ, thêm dòng, để thợ vẫn đọc đủ cách sửa
            const title = r.issue.title || 'Lỗi chưa mô tả', long = wrap(title, 23, 700, tw, 99).length > 2
            const fs = long ? 18 : 23, lh = long ? 21 : 27
            const lines = wrap(title, fs, 700, tw, long ? 3 : 2)
            lines.forEach((l, n) => text(l, tx, y + 30 + n * lh, fs, 700))
            const my = y + 30 + lines.length * lh
            text(wrap([r.team, r.issue.area].filter(Boolean).join(' · '), 19, 400, tw, 1)[0], tx, my, 19, 400, '#333')
            text(`Hạn ${ddmm(r.issue.dueDate)} · ${defectCode(r.issue)}`, tx, my + 22, 18, 400, '#555')
            g.strokeStyle = '#555'; g.lineWidth = 2; g.strokeRect(lx + LIST_W - 76, y + 24, 72, 72)
            if (r.issue.status === 'RESOLVED') text('Đạt', lx + LIST_W - 40, y + 68, 24, 700, '#2E7D4F', 'center')
            g.strokeStyle = '#ddd'; g.lineWidth = 1; g.beginPath(); g.moveTo(lx, y + ROW); g.lineTo(lx + LIST_W, y + ROW); g.stroke()
        }
        text('Sửa xong nhắn Zalo: mã lỗi + "xong" kèm ảnh.', lx, BOTTOM - 28, 18, 400, '#444')
        text('DQH kiểm tại chỗ rồi mới ký Đạt.', lx, BOTTOM - 4, 18, 400, '#444'); text(`Tờ ${p + 1}/${total}`, W - M, BOTTOM - 4, 18, 400, '#444', 'right')

        if (p) pdf.addPage('a3', 'landscape')
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.88), 'JPEG', 0, 0, PW, PH)
    }

    // Tờ hình: ít hình thì hình to, tối đa 4 × 2; số trên hình trùng số khoanh trên mặt bằng
    const GAP = 20, T0 = M + STRIP
    for (let s = 0; s < photos.length; s++) {
        const n = photos[s].length, cols = n <= 2 ? n : n === 4 ? 2 : n <= 6 ? 3 : 4, rowsN = Math.ceil(n / cols)
        const cw = (W - 2 * M - (cols - 1) * GAP) / cols, chh = (BOTTOM - T0 - (rowsN - 1) * GAP) / rowsN, ih = chh - 84
        g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)
        labels(`Hình lỗi${photos.length > 1 ? ` (${s + 1}/${photos.length})` : ''}`, [input.projectName, day, input.label, 'số trên hình là số khoanh trên mặt bằng'].join(' · '), M, M, W - 2 * M - 140)
        text(`Tờ ${pages.length + s + 1}/${total}`, W - M, M + 29, 20, 400, '#444', 'right')
        for (let i = 0; i < n; i++) {
            const { row, url, tag } = photos[s][i], x = M + (i % cols) * (cw + GAP), y = T0 + Math.floor(i / cols) * (chh + GAP)
            g.fillStyle = '#f1eeea'; g.fillRect(x, y, cw, ih)
            const pic = await loadImg(url)
            if (pic) { const z = Math.min(cw / pic.naturalWidth, ih / pic.naturalHeight), w = pic.naturalWidth * z, h = pic.naturalHeight * z; g.drawImage(pic, x + (cw - w) / 2, y + (ih - h) / 2, w, h) }
            else text('Không tải được hình', x + cw / 2, y + ih / 2, 22, 400, '#666', 'center')
            badge(row.no, x + 44, y + 44, 32, colors.get(fold(row.team)) || '#C8102E')
            if (tag) { g.fillStyle = tag === 'Trước' ? '#444' : '#2E7D4F'; g.fillRect(x + cw - 116, y + 14, 102, 38); text(tag, x + cw - 65, y + 41, 22, 700, '#fff', 'center') }
            text(wrap(row.issue.title || 'Lỗi chưa mô tả', 24, 700, cw, 1)[0], x, y + ih + 34, 24, 700)
            text(wrap([row.team, row.issue.floor, row.issue.area].filter(Boolean).join(' · '), 20, 400, cw, 1)[0], x, y + ih + 64, 20, 400, '#444')
        }
        pdf.addPage('a3', 'landscape')
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.85), 'JPEG', 0, 0, PW, PH)
    }
    return pdf.output('blob')
}
