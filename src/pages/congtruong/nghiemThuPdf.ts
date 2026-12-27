import { beforePhotos, fold } from './hangMucLogic'
import { ROWS_PER_SHEET, photoSheets, sheetPages, teamColors, type MarkedRow } from './nghiemThuLogic'

/**
 * TỜ A3 NGANG: bên trái mặt bằng khoanh số, bên phải danh sách theo số (ảnh nhỏ, lỗi, đội, hạn, ô ký đạt).
 * Vẽ lên canvas bằng font hệ thống như defectPdf.ts để chữ Việt không cần nhúng font.
 */
const W = 2480, H = 1754, M = 60 // A3 ~150 dpi
const LIST_W = 880, ROW = 112
const TOP = 176, BOTTOM = H - 74
const FONT = '"Be Vietnam Pro", "Segoe UI", Roboto, Arial, sans-serif'

const loadImg = (url: string) => new Promise<HTMLImageElement | null>(res => {
    const im = new Image()
    im.crossOrigin = 'anonymous'
    im.onload = () => res(im); im.onerror = () => res(null)
    im.src = url
})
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

    let planUrl = '', im: HTMLImageElement | null = null
    for (let p = 0; p < pages.length; p++) {
        const pg = pages[p]
        g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)
        g.fillStyle = '#7A1216'; g.fillRect(0, 0, W, 12)
        text(`LỖI NGHIỆM THU · ${pg.floor.toUpperCase()}${pg.parts > 1 ? ` (${pg.part}/${pg.parts})` : ''}`, M, 78, 42, 700)
        text(`${input.projectName}   ·   Gửi: ${input.label}   ·   Ngày ${input.today.split('-').reverse().join('/')}${input.author ? `   ·   Lập: ${input.author}` : ''}`, M, 124, 25, 400, '#444')

        // Mặt bằng
        const px = M, pw = W - 2 * M - LIST_W - 40, ph = BOTTOM - TOP
        if (planUrl !== pg.planUrl) { im = await loadImg(pg.planUrl); planUrl = pg.planUrl }
        if (!im) throw new Error(`Không tải được mặt bằng ${pg.floor}. Kiểm tra mạng rồi thử lại.`)
        const k = Math.min(pw / im.naturalWidth, ph / im.naturalHeight), iw = im.naturalWidth * k, ih = im.naturalHeight * k
        const ix = px + (pw - iw) / 2, iy = TOP + (ph - ih) / 2
        g.drawImage(im, ix, iy, iw, ih)
        g.strokeStyle = '#bbb'; g.lineWidth = 1; g.strokeRect(px, TOP, pw, ph)
        const colorOf = (r: MarkedRow) => colors.get(fold(r.team)) || '#C8102E'
        for (const r of pg.rows) {
            const m = r.issue.mark
            g.beginPath(); g.ellipse(ix + m.x * iw, iy + m.y * ih, m.rx * iw, m.ry * ih, 0, 0, Math.PI * 2)
            g.strokeStyle = colorOf(r); g.lineWidth = 5; g.stroke()
        }
        for (const r of pg.rows) {
            const m = r.issue.mark
            badge(r.no, Math.min(px + pw - 24, ix + (m.x + m.rx * 0.71) * iw), Math.max(TOP + 24, iy + (m.y - m.ry * 0.71) * ih), 21, colorOf(r))
        }

        // Danh sách
        const lx = W - M - LIST_W
        g.fillStyle = '#f1eeea'; g.fillRect(lx, TOP, LIST_W, 44)
        text('Số', lx + 14, TOP + 30, 22, 700); text('Lỗi cần sửa', lx + 218, TOP + 30, 22, 700)
        text('Hạn', lx + LIST_W - 172, TOP + 30, 22, 700, '#1b1b1b', 'center'); text('Đạt', lx + LIST_W - 58, TOP + 30, 22, 700, '#1b1b1b', 'center')
        for (let i = 0; i < pg.rows.length; i++) {
            const r = pg.rows[i], y = TOP + 44 + i * ROW
            badge(r.no, lx + 34, y + ROW / 2, 24, colorOf(r))
            const url = beforePhotos(r.issue)[0], ph0 = url ? await loadImg(url) : null
            if (ph0) {
                const bw = 128, bh = 96, z = Math.max(bw / ph0.naturalWidth, bh / ph0.naturalHeight)
                g.drawImage(ph0, (ph0.naturalWidth - bw / z) / 2, (ph0.naturalHeight - bh / z) / 2, bw / z, bh / z, lx + 74, y + 8, bw, bh)
            }
            const tx = lx + 218, tw = LIST_W - 218 - 228
            // Mô tả dài thì thu chữ, thêm dòng, để thợ vẫn đọc đủ cách sửa
            const title = r.issue.title || 'Lỗi chưa mô tả', long = wrap(title, 24, 700, tw, 99).length > 2
            const fs = long ? 19 : 24, lh = long ? 23 : 29
            const lines = wrap(title, fs, 700, tw, long ? 3 : 2)
            lines.forEach((l, n) => text(l, tx, y + 32 + n * lh, fs, 700))
            wrap([r.team, r.issue.area, r.issue.code].filter(Boolean).join(' · '), 20, 400, tw, 1).forEach(l => text(l, tx, y + 32 + lines.length * lh, 20, 400, '#444'))
            text(ddmm(r.issue.dueDate), lx + LIST_W - 172, y + ROW / 2 + 8, 24, 600, '#1b1b1b', 'center')
            g.strokeStyle = '#555'; g.lineWidth = 2; g.strokeRect(lx + LIST_W - 104, y + 24, 92, 64)
            if (r.issue.status === 'RESOLVED') text('Đạt', lx + LIST_W - 58, y + 65, 24, 700, '#2E7D4F', 'center')
            g.strokeStyle = '#ddd'; g.lineWidth = 1; g.beginPath(); g.moveTo(lx, y + ROW); g.lineTo(lx + LIST_W, y + ROW); g.stroke()
        }
        text(`Sửa xong nhắn nhóm Zalo: mã lỗi + "xong" kèm ảnh (VD "${pg.rows[0].issue.code} xong"). Giám sát DQH kiểm tại chỗ rồi mới ký Đạt.`, M, H - 32, 21, 400, '#444')
        text(`Tờ ${p + 1}/${total}`, W - M, H - 32, 21, 400, '#444', 'right')

        if (p) pdf.addPage('a3', 'landscape')
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.88), 'JPEG', 0, 0, PW, PH)
    }

    // Tờ hình: 4 × 2 hình lớn, số trên hình trùng số khoanh trên mặt bằng
    const GAP = 28, cw = (W - 2 * M - 3 * GAP) / 4, chh = (BOTTOM - 156 - GAP) / 2, ih2 = chh - 104
    for (let s = 0; s < photos.length; s++) {
        g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)
        g.fillStyle = '#7A1216'; g.fillRect(0, 0, W, 12)
        text(`HÌNH LỖI NGHIỆM THU${photos.length > 1 ? ` (${s + 1}/${photos.length})` : ''}`, M, 78, 42, 700)
        text(`${input.projectName}   ·   Gửi: ${input.label}   ·   Số trên hình là số khoanh trên mặt bằng`, M, 124, 25, 400, '#444')
        for (let i = 0; i < photos[s].length; i++) {
            const { row, url, tag } = photos[s][i], x = M + (i % 4) * (cw + GAP), y = 156 + Math.floor(i / 4) * (chh + GAP)
            g.fillStyle = '#f1eeea'; g.fillRect(x, y, cw, ih2)
            const im = await loadImg(url)
            if (im) { const z = Math.min(cw / im.naturalWidth, ih2 / im.naturalHeight), w = im.naturalWidth * z, h = im.naturalHeight * z; g.drawImage(im, x + (cw - w) / 2, y + (ih2 - h) / 2, w, h) }
            else text('Không tải được hình', x + cw / 2, y + ih2 / 2, 22, 400, '#666', 'center')
            badge(row.no, x + 46, y + 46, 32, colors.get(fold(row.team)) || '#C8102E')
            if (tag) { g.fillStyle = tag === 'Trước' ? '#444' : '#2E7D4F'; g.fillRect(x + cw - 116, y + 14, 102, 38); text(tag, x + cw - 65, y + 41, 22, 700, '#fff', 'center') }
            const t = wrap(row.issue.title || 'Lỗi chưa mô tả', 23, 700, cw, 2)
            t.forEach((l, n) => text(l, x, y + ih2 + 32 + n * 27, 23, 700))
            wrap([row.team, row.issue.floor, row.issue.area].filter(Boolean).join(' · '), 20, 400, cw, 1).forEach(l => text(l, x, y + ih2 + 32 + t.length * 27, 20, 400, '#444'))
        }
        text(`Tờ ${pages.length + s + 1}/${total}`, W - M, H - 32, 21, 400, '#444', 'right')
        pdf.addPage('a3', 'landscape')
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.85), 'JPEG', 0, 0, PW, PH)
    }
    return pdf.output('blob')
}
