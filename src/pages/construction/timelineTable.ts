/**
 * Đọc thẳng bảng tiến độ dán từ Google Sheets/Excel (không qua AI, giữ đúng ngày và %):
 *   nhóm:  "I <tab> TẦNG TRỆT – SẢNH"                       (số La Mã, không có ngày)
 *   việc:  "1 <tab> Tên việc <tab> Khu vực <tab> 26/11/2026 <tab> 02/12/2026 <tab> 7 <tab> 70%"
 * Dòng tiêu đề, dòng trống, dòng "TIẾN ĐỘ THI CÔNG TỔNG", việc không tên → bỏ qua.
 */

export interface TableTask {
    name: string; category: string; startDate: string; endDate: string; days: number
    progress: number; status: 'TODO' | 'DOING' | 'DONE'
}

const ROMAN = /^(?=[IVXLC]+$)M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/
const DMY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/
const iso = (s: string) => { const m = s.trim().match(DMY); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '' }
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1

export function looksLikeTimelineTable(text: string): boolean {
    let hits = 0
    for (const line of text.split(/\r?\n/)) {
        const c = line.split('\t').map(x => x.trim())
        if (c.length >= 5 && iso(c[3]) && iso(c[4])) hits++
        if (hits >= 3) return true
    }
    return false
}

export function parseTimelineTable(text: string): TableTask[] {
    const out: TableTask[] = []
    let group = 'KHÁC'
    for (const line of text.split(/\r?\n/)) {
        const c = line.split('\t').map(x => x.trim())
        if (!c.some(Boolean)) continue
        const first = c[0] || ''
        if (ROMAN.test(first) && c[1]) { group = c[1].replace(/\s*\(.*?\)\s*$/, '').trim() || group; continue }
        const name = c[1] || ''
        const start = iso(c[3] || ''), end = iso(c[4] || '')
        if (!/^\d+$/.test(first) || !name || !start) continue
        const area = c[2] || ''
        const full = area && !/^toàn ct$/i.test(area) ? `${name} (${area})` : name
        const pct = Math.max(0, Math.min(100, parseInt((c[6] || '0').replace('%', ''), 10) || 0))
        const e = end || start
        out.push({
            name: full, category: group, startDate: start, endDate: e,
            days: Math.max(1, parseInt(c[5] || '', 10) || dayDiff(start, e)),
            progress: pct, status: pct >= 100 ? 'DONE' : pct > 0 ? 'DOING' : 'TODO',
        })
    }
    return out
}
