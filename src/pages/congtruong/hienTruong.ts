/**
 * HIỆN TRƯỜNG THEO BUỔI — gom ảnh nhật ký thành từng "trang" giống bản Canva:
 * "HÌNH ẢNH HIỆN TRƯỜNG · BUỔI n - NGÀY dd/mm/yyyy" + lưới ảnh.
 * Buổi sáng = chụp trước 12h, buổi chiều = từ 12h. Buổi đánh số tăng dần từ buổi đầu tiên của công trình.
 * Trang này để gửi chủ đầu tư → theo luật báo cáo khách: KHÔNG ảnh sự cố/lỗi, KHÔNG ghi nhanh gắn nhãn nội bộ
 * (vật tư, vệ sinh – an toàn).
 * Phần này không đụng mạng/DOM để test được.
 */
import { INTERNAL_TAGS, parseNoteText } from './reportText'

export interface SessionLog {
    id: string; date: string; created_at?: string | null; entry_mode?: string | null
    notes?: string | null; work_item?: string | null
    photo_urls?: string[] | null; incident_photo_urls?: string[] | null; is_issue?: boolean | null
}

export interface SessionPhoto { url: string; caption: string; at: string; archive?: boolean }
export interface SitePage {
    key: string; date: string; part: 'Sáng' | 'Chiều'; no: number
    /** Trang thứ mấy của buổi này (buổi nhiều ảnh thì tách trang) */
    sheet: number; sheets: number
    photos: SessionPhoto[]; items: string[]
}

export const MAX_PER_PAGE = 12
export const ARCHIVE_TAG = '#luu-tru'

const hourOf = (iso?: string | null) => { if (!iso) return 12; const d = new Date(iso); return isNaN(d.getTime()) ? 12 : d.getHours() }
export const partOf = (iso?: string | null): 'Sáng' | 'Chiều' => (hourOf(iso) < 12 ? 'Sáng' : 'Chiều')
export const dmy = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`
const plainNote = (notes?: string | null) => parseNoteText(String(notes || '').split('\n')[0].replace(ARCHIVE_TAG, '')).text.trim()
const isInternal = (notes?: string | null) => parseNoteText(notes).tags.some(t => INTERNAL_TAGS.includes(t))

/** Gom log thành các trang theo (ngày, buổi). Kết quả mới nhất trước. */
export function buildSitePages(logs: SessionLog[]): SitePage[] {
    const groups = new Map<string, { date: string; part: 'Sáng' | 'Chiều'; photos: SessionPhoto[]; seen: Set<string>; items: Set<string> }>()
    for (const l of logs) {
        const date = String(l.date || '').slice(0, 10)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
        if (l.is_issue && l.entry_mode && l.entry_mode !== 'full') continue
        if (isInternal(l.notes)) continue
        const urls = (l.photo_urls || []).filter(Boolean)
        if (!urls.length) continue
        // Báo cáo cuối ngày (full) thường lưu lúc tối — ảnh của nó không có giờ chụp riêng, xếp theo giờ lưu.
        const part = partOf(l.created_at)
        const key = `${date}|${part}`
        if (!groups.has(key)) groups.set(key, { date, part, photos: [], seen: new Set(), items: new Set() })
        const g = groups.get(key)!
        const cap = [l.work_item, plainNote(l.notes)].filter(Boolean).join(' · ')
        for (const url of urls) {
            if (g.seen.has(url)) continue
            g.seen.add(url)
            g.photos.push({ url, caption: cap, at: l.created_at || '', archive: String(l.notes || '').includes(ARCHIVE_TAG) })
        }
        if (l.work_item) g.items.add(l.work_item)
    }
    const ordered = [...groups.values()].sort((a, b) => a.date.localeCompare(b.date) || (a.part === b.part ? 0 : a.part === 'Sáng' ? -1 : 1))
    const pages: SitePage[] = []
    const numbered = ordered.map((g, i) => ({ g, no: i + 1 })).reverse() // buổi mới nhất trước, trang trong buổi giữ thứ tự 1,2…
    numbered.forEach(({ g, no }) => {
        const photos = g.photos.sort((a, b) => a.at.localeCompare(b.at))
        const sheets = Math.max(1, Math.ceil(photos.length / MAX_PER_PAGE))
        for (let s = 0; s < sheets; s++) {
            pages.push({
                key: `${g.date}-${g.part}-${s}`, date: g.date, part: g.part, no, sheet: s + 1, sheets,
                photos: photos.slice(s * MAX_PER_PAGE, (s + 1) * MAX_PER_PAGE), items: [...g.items],
            })
        }
    })
    return pages
}

export const pageTitle = (p: SitePage) =>
    `BUỔI ${p.no} - NGÀY ${dmy(p.date)}` + (p.sheets > 1 ? ` (${p.sheet}/${p.sheets})` : '')

/* ---------- Bố cục trang 16:9 (dùng chung cho màn hình và ảnh xuất) ---------- */

export const PAGE_W = 1600
export const PAGE_H = 900
export interface Rect { x: number; y: number; w: number; h: number }
export interface PageLayout { header: Rect; cells: Rect[] }

/** Trang lưu trữ (trang Canva cũ đã có sẵn tiêu đề + ảnh ghép) thì hiện nguyên ảnh, không ghép lại. */
export const isArchivePage = (p: SitePage) => p.photos.length > 0 && p.photos.every(x => x.archive)

export function layoutPage(n: number): PageLayout {
    const M = 40, GAP = 12, HEAD = 120
    const header = { x: M, y: M, w: PAGE_W - 2 * M, h: HEAD }
    const area = { x: M, y: M + HEAD + 16, w: PAGE_W - 2 * M, h: PAGE_H - 2 * M - HEAD - 16 }
    if (n <= 0) return { header, cells: [] }
    let best = { cols: 1, rows: 1, score: Infinity }
    for (let cols = 1; cols <= 6; cols++) {
        const rows = Math.ceil(n / cols)
        if (rows > 4) continue
        const w = (area.w - (cols - 1) * GAP) / cols
        const h = (area.h - (rows - 1) * GAP) / rows
        const score = Math.abs(Math.log((w / h) / (4 / 3))) + (rows * cols - n) * 0.12
        if (score < best.score) best = { cols, rows, score }
    }
    const { cols, rows } = best
    const h = (area.h - (rows - 1) * GAP) / rows
    const cells: Rect[] = []
    for (let i = 0; i < n; i++) {
        const r = Math.floor(i / cols), c = i % cols
        const inRow = r === rows - 1 ? n - r * cols : cols
        const cw = (area.w - (inRow - 1) * GAP) / inRow // hàng cuối thiếu ảnh thì giãn ra phủ kín bề ngang
        cells.push({ x: area.x + c * (cw + GAP), y: area.y + r * (h + GAP), w: cw, h })
    }
    return { header, cells }
}
