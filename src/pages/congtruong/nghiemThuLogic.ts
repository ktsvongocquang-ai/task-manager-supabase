import { NO_TEAM, allIssues, beforePhotos, fold, type IssueRow, type SiteIssue } from './hangMucLogic'

/**
 * NOTE LỖI NGHIỆM THU — phần tính toán (không đụng giao diện, có test riêng).
 * Lỗi nghiệm thu là lỗi thường (SiteIssue) có thêm vùng khoanh `mark` trên mặt bằng tầng, nên vẫn nằm chung
 * danh sách lỗi, PDF đội, link đội và Zalo như lỗi chụp. Không cần đổi database.
 * Mặt bằng từng tầng lưu bằng thẻ trên hạng mục "túi chung": "mat_bang:<tầng>|<link ảnh>".
 */

/** Vùng khoanh hình bầu dục, tính theo tỉ lệ 0..1 của ảnh mặt bằng nên phóng to / in A3 vẫn đúng chỗ. */
export interface PlanMark { x: number; y: number; rx: number; ry: number; /** Số ghim */ no?: number }

export const PLAN_TAG = 'mat_bang:'

export function plansOf(tags: string[] | null | undefined): Record<string, string> {
    const out: Record<string, string> = {}
    for (const t of tags || []) {
        if (typeof t !== 'string' || !t.startsWith(PLAN_TAG)) continue
        const cut = t.indexOf('|')
        if (cut > PLAN_TAG.length) out[t.slice(PLAN_TAG.length, cut)] = t.slice(cut + 1)
    }
    return out
}

/** Đặt / thay mặt bằng 1 tầng, giữ nguyên mọi thẻ khác. */
export function withPlan(tags: string[] | null | undefined, floor: string, url: string): string[] {
    const name = floor.replace(/\|/g, ' ').trim()
    const keep = (tags || []).filter(t => !(t.startsWith(PLAN_TAG) && fold(t.slice(PLAN_TAG.length, t.indexOf('|'))) === fold(name)))
    return [...keep, `${PLAN_TAG}${name}|${url}`]
}

/** Lỗi ghi thẳng trên mặt bằng có mã "NT2712-6" → số ghim 6. Lỗi chụp trước rồi ghim sau giữ mã cũ (SN1012-3), số ghim lưu trong mark.no. */
export const markNo = (i: Pick<SiteIssue, 'code' | 'mark'>): number => {
    if (i.mark?.no) return i.mark.no
    const m = /^NT\d{4}-(\d+)$/.exec(String(i.code || ''))
    return m ? Number(m[1]) : 0
}

/** Số kế tiếp: chạy liên tục cả công trình, không quay về 1 ở lần nghiệm thu sau. */
export const nextNo = (issues: Pick<SiteIssue, 'code' | 'mark'>[]): number => Math.max(0, ...issues.map(markNo)) + 1

/** Lỗi sinh ra từ ghim (mã NT…) — gỡ ghim là xoá lỗi; lỗi chụp thì chỉ gỡ khỏi mặt bằng, lỗi vẫn còn. */
export const bornPinned = (i: Pick<SiteIssue, 'code'>) => /^NT\d{4}-\d+$/.test(String(i.code || ''))

/** Lỗi đang mở đã chụp mà chưa ghim lên mặt bằng, mới nhất trước. */
export const unpinnedRows = (tasks: Parameters<typeof allIssues>[0]) =>
    allIssues(tasks).filter(r => !r.issue.mark && r.issue.status !== 'RESOLVED').sort((a, b) => String(b.issue.createdAt).localeCompare(String(a.issue.createdAt)))

export const acceptanceCode = (no: number, isoDate: string) => `NT${isoDate.slice(8, 10)}${isoDate.slice(5, 7)}-${no}`

/** Từ 2 điểm kéo tay → vùng khoanh. Chỉ chạm (kéo quá ngắn) thì ra vòng tròn mặc định. Kích thước tính theo px của ảnh. */
export function markFromDrag(a: { x: number; y: number }, b: { x: number; y: number }, img: { w: number; h: number }, tapRadius: number): PlanMark {
    const c = (n: number) => Math.max(0, Math.min(1, n))
    const tap = Math.hypot(a.x - b.x, a.y - b.y) < tapRadius * 0.6
    if (tap) return { x: c(a.x / img.w), y: c(a.y / img.h), rx: tapRadius / img.w, ry: tapRadius / img.h }
    const x0 = c(Math.min(a.x, b.x) / img.w), x1 = c(Math.max(a.x, b.x) / img.w)
    const y0 = c(Math.min(a.y, b.y) / img.h), y1 = c(Math.max(a.y, b.y) / img.h)
    const min = tapRadius * 0.4
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, rx: Math.max((x1 - x0) / 2, min / img.w), ry: Math.max((y1 - y0) / 2, min / img.h) }
}

export interface MarkedRow { issue: SiteIssue & { mark: PlanMark }; team: string; taskId: string; no: number; pending?: boolean }

/** Lỗi có khoanh trên mặt bằng, xếp theo số. `extra` = lỗi còn nằm chờ trên máy vì mất sóng. */
export function markedRows(tasks: Parameters<typeof allIssues>[0], extra: { taskId: string; issue: SiteIssue }[] = []): MarkedRow[] {
    const rows: MarkedRow[] = allIssues(tasks).filter((r: IssueRow) => r.issue.mark)
        .map(r => ({ issue: r.issue as MarkedRow['issue'], team: r.team, taskId: r.task.id, no: markNo(r.issue) }))
    const have = new Set(rows.map(r => r.issue.id))
    for (const e of extra) if (e.issue.mark && !have.has(e.issue.id)) rows.push({ issue: e.issue as MarkedRow['issue'], team: (e.issue.team || '').trim() || NO_TEAM, taskId: e.taskId, no: markNo(e.issue), pending: true })
    return rows.sort((a, b) => a.no - b.no)
}

/** Số dòng lỗi vừa 1 tờ A3 (xem ROW trong nghiemThuPdf.ts). */
export const ROWS_PER_SHEET = 13

export const TEAM_COLORS = ['#C8102E', '#1D5FA8', '#7A3FB0', '#B45309', '#0F766E', '#BE185D', '#4D5B1F', '#475569']
/** Mỗi đội 1 màu, cố định theo thứ tự đội xuất hiện. */
export function teamColors(rows: MarkedRow[]): Map<string, string> {
    const m = new Map<string, string>()
    for (const r of rows) { const k = fold(r.team); if (!m.has(k)) m.set(k, TEAM_COLORS[m.size % TEAM_COLORS.length]) }
    return m
}

export interface SheetPage { floor: string; planUrl: string; rows: MarkedRow[]; part: number; parts: number }
/** Chia tờ A3: mỗi tầng 1 tờ, quá `per` lỗi thì sang tờ sau (tờ nào chỉ khoanh đúng các số trong danh sách của tờ đó). */
export function sheetPages(rows: MarkedRow[], plans: Record<string, string>, per: number): SheetPage[] {
    return Object.entries(plans).flatMap(([floor, planUrl]) => {
        const mine = rows.filter(r => fold(r.issue.floor) === fold(floor))
        const parts = Math.ceil(mine.length / per)
        return Array.from({ length: parts }, (_, i) => ({ floor, planUrl, rows: mine.slice(i * per, (i + 1) * per), part: i + 1, parts }))
    })
}

export interface PhotoCell { row: MarkedRow; url: string; tag: string }
export const PHOTOS_PER_SHEET = 8
/** Tờ hình đánh số: 8 hình lớn / tờ A3, xếp theo tầng rồi theo số. Đã có ảnh sửa thì đặt cạnh ảnh trước. */
export function photoSheets(rows: MarkedRow[], plans: Record<string, string>): PhotoCell[][] {
    const cells = Object.keys(plans).flatMap(f => rows.filter(r => fold(r.issue.floor) === fold(f))).flatMap(row => [
        ...beforePhotos(row.issue).map(url => ({ row, url, tag: row.issue.photoAfter ? 'Trước' : '' })),
        ...(row.issue.photoAfter ? [{ row, url: row.issue.photoAfter, tag: 'Đã sửa' }] : []),
    ])
    return Array.from({ length: Math.ceil(cells.length / PHOTOS_PER_SHEET) }, (_, i) => cells.slice(i * PHOTOS_PER_SHEET, (i + 1) * PHOTOS_PER_SHEET))
}

/** Đắp các thay đổi còn chờ gửi (làm lúc mất mạng) lên danh sách hạng mục để màn hình thấy ngay. */
export function withPatches<T extends { id: string; issues: unknown }>(tasks: T[], patches: { id: string; taskId: string; patch: Partial<SiteIssue> }[]): T[] {
    if (!patches.length) return tasks
    const by = new Map(patches.map(p => [p.id, p]))
    return tasks.map(t => Array.isArray(t.issues) && t.issues.some(i => i && by.get(i.id)?.taskId === t.id)
        ? { ...t, issues: t.issues.map(i => i && by.get(i.id)?.taskId === t.id ? { ...i, ...by.get(i.id)!.patch } : i) } : t)
}
