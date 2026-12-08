/**
 * NHẬP ẢNH LƯU TRỮ (trang Canva cũ) vào Hiện trường.
 * Tên file quy định ngày + buổi: 2026-10-06_sang_t01.jpg / 2026-10-06_chieu_t02.jpg
 * (t01 = số trang Canva, dùng để không nhập trùng và giữ thứ tự trong buổi).
 * Phần này không đụng mạng để test được.
 */
import { ARCHIVE_TAG } from './hienTruong'

export interface ArchiveFileInfo { date: string; part: 'Sáng' | 'Chiều'; page: number }

export function parseArchiveName(name: string): ArchiveFileInfo | null {
    const m = /(\d{4})-(\d{2})-(\d{2})_(sang|chieu)_t(\d{1,4})/i.exec(name)
    if (!m) return null
    const [, y, mo, d, p, n] = m
    const date = `${y}-${mo}-${d}`
    const dt = new Date(`${date}T00:00:00Z`)
    if (isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== date) return null
    return { date, part: p.toLowerCase() === 'sang' ? 'Sáng' : 'Chiều', page: Number(n) }
}

/** Giờ lưu giả lập để app xếp đúng buổi: sáng 08:xx, chiều 14:xx (giờ VN), phút = số trang để giữ thứ tự. */
export function archiveCreatedAt(info: ArchiveFileInfo): string {
    const hh = info.part === 'Sáng' ? '08' : '14'
    const mm = String(info.page % 60).padStart(2, '0')
    return `${info.date}T${hh}:${mm}:00+07:00`
}

export const archiveMarker = (page: number) => `Canva trang ${page}`

export const archiveNote = (info: ArchiveFileInfo) =>
    `${ARCHIVE_TAG} Ảnh hiện trường buổi ${info.part.toLowerCase()} (${archiveMarker(info.page)})`

/** Số trang Canva đã có trong nhật ký (để bỏ qua khi nhập lại). */
export function importedPages(notes: (string | null | undefined)[]): Set<number> {
    const s = new Set<number>()
    for (const n of notes) {
        const text = String(n || '')
        if (!text.includes(ARCHIVE_TAG)) continue
        const m = /Canva trang (\d+)/.exec(text)
        if (m) s.add(Number(m[1]))
    }
    return s
}
