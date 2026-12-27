// Bản gọn thi công: mọi số liệu quy về HẠNG MỤC (construction_tasks).
// File này chỉ có hàm thuần (không gọi Supabase) để kiểm thử được: tests/hangmuc/hangmuc.test.mjs

export type IssueStatus = 'OPEN' | 'FIXING' | 'RESOLVED'
export type IssueCause = 'tay_nghe' | 'giao_thieu' | 'sai_thu_tu' | 'lam_hu' | 'vat_lieu' | 'cdt_doi'

/** Lỗi của hạng mục — lưu trong construction_tasks.issues (jsonb). Các trường mới đều tuỳ chọn để đọc được dữ liệu cũ. */
export interface SiteIssue {
    id: string
    /** Mã có nghĩa đặt lúc ghi lỗi (VD "SN1012-3"); lỗi cũ không có → dùng mã tính từ id */
    code?: string | null
    title: string
    description?: string
    status: IssueStatus
    severity?: 'LOW' | 'MEDIUM' | 'HIGH'
    photoBefore?: string
    photoAfter?: string
    createdAt: string
    dueDate?: string | null
    team?: string | null
    cause?: IssueCause | null
    /** Vị trí để tổ tìm ra ngay: tầng + khu vực (VD "Lầu 2" · "WC phòng ngủ master"). */
    floor?: string | null
    area?: string | null
    /** Tên người ghi lỗi (để tin báo Zalo nói rõ ai ghi). Lỗi cũ không có. */
    createdBy?: string | null
    /** Tất cả ảnh lỗi (tối đa 3). photoBefore = ảnh đầu, giữ để đọc được dữ liệu cũ. */
    photos?: string[] | null
    /** Lỗi đã ghim: vùng khoanh trên mặt bằng của tầng (tỉ lệ 0..1) và số ghim. Lỗi chụp chưa ghim thì không có. */
    mark?: { x: number; y: number; rx: number; ry: number; no?: number } | null
}

export const CAUSES: { value: IssueCause; label: string }[] = [
    { value: 'tay_nghe', label: 'Tay nghề tổ' },
    { value: 'giao_thieu', label: 'Giao thiếu điều kiện' },
    { value: 'sai_thu_tu', label: 'Sai thứ tự giữa các tổ' },
    { value: 'lam_hu', label: 'Tổ sau làm hư' },
    { value: 'vat_lieu', label: 'Vật liệu lỗi' },
    { value: 'cdt_doi', label: 'CĐT đổi ý' },
]

/** Hạng mục "túi chung" của công trình: chứa lỗi chưa gán hạng mục. Không phải việc thi công → không tính tiến độ, không báo trễ. */
export const GENERAL_TAG = 'loi-chung'
export const GENERAL_NAME = 'Chưa gán hạng mục'
export const isGeneralTask = (t: { tags?: string[] | null }) => (t.tags || []).includes(GENERAL_TAG)

export interface TaskLike {
    id: string; name: string; status?: string | null; progress?: number | null
    start_date?: string | null; end_date?: string | null; budget?: number | null
    issues?: unknown[] | null
    tags?: string[] | null
}
export interface LogLike {
    id: string; date: string; work_item?: string | null; task_id?: string | null
    main_workers?: number | null; sub_workers?: number | null; helper_workers?: number | null
}
export interface ExpenseLike {
    id: string; date: string; description?: string | null; task_id?: string | null; amount?: number | null
}

/** Bỏ dấu + chữ thường để khớp tên hạng mục gõ tay với tên trên timeline. */
export const fold = (s: string | null | undefined): string =>
    String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim()

/** Ngày hôm nay theo giờ máy (VN), dạng YYYY-MM-DD — không dùng toISOString (lệch ngày trước 7h sáng). */
export const todayLocal = (d = new Date()): string =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const dayNum = (s: string) => Math.round(Date.parse(s.slice(0, 10) + 'T00:00:00Z') / 864e5)
export const daysBetween = (from: string, to: string) => dayNum(to) - dayNum(from)

/** Ngày dự kiến xong (giám sát cập nhật) — lưu trong tags dạng "du_kien:YYYY-MM-DD", không cần đổi DB. */
export const FORECAST_TAG = 'du_kien:'
export const forecastOf = (t: TaskLike): string | null => {
    const tag = (Array.isArray(t.tags) ? t.tags : []).find(x => typeof x === 'string' && x.startsWith(FORECAST_TAG))
    return tag ? tag.slice(FORECAST_TAG.length, FORECAST_TAG.length + 10) : null
}
export const withForecast = (tags: string[] | null | undefined, date: string | null): string[] =>
    [...(Array.isArray(tags) ? tags : []).filter(x => !(typeof x === 'string' && x.startsWith(FORECAST_TAG))), ...(date ? [FORECAST_TAG + date] : [])]

/** % do giám sát bấm trong app — lần đồng bộ kế tiếp app ghi số này ngược về cột TIẾN ĐỘ của Sheet rồi tự bỏ nhãn. */
export const APP_PCT_TAG = 'app_pct:'
export const withAppPct = (tags: string[] | null | undefined, pct: number): string[] =>
    [...(Array.isArray(tags) ? tags : []).filter(x => !(typeof x === 'string' && x.startsWith(APP_PCT_TAG))), APP_PCT_TAG + Math.max(0, Math.min(100, Math.round(pct)))]
export const quickFields = (tags: string[] | null | undefined, pct: number) =>
    ({ status: pct >= 100 ? 'DONE' : pct > 0 ? 'DOING' : 'TODO', progress: pct, tags: withAppPct(tags, pct) })

export type Stage = 'todo' | 'doing' | 'done'
export const stageOf = (t: TaskLike): Stage => {
    if (isTaskDone(t)) return 'done'
    const s = String(t.status ?? '').trim().toUpperCase()
    return s === 'DOING' || s === 'REVIEW' || s === 'ĐANG THỰC HIỆN' || (t.progress ?? 0) > 0 ? 'doing' : 'todo'
}

export const isTaskDone = (t: TaskLike) => {
    const s = String(t.status ?? '').trim().toUpperCase()
    return s === 'DONE' || s === 'HOÀN THÀNH' || (t.progress ?? 0) >= 100
}

export const asIssues = (t: TaskLike): SiteIssue[] =>
    (Array.isArray(t.issues) ? t.issues : []).filter((i): i is SiteIssue => !!i && typeof i === 'object' && 'id' in (i as object))

export const openIssues = (t: TaskLike) => asIssues(t).filter(i => i.status !== 'RESOLVED')

/** Tiền tố gắn chi phí vào hạng mục khi DB chưa có cột task_id: "[Tên hạng mục] nội dung". */
export const expenseTag = (taskName: string) => `[${taskName.trim()}]`

/** Hạng mục ghi trong nhật ký — 1 nhật ký có thể ghi nhiều hạng mục, nối bằng dấu ";" */
export const splitWorkItems = (s: string | null | undefined) => String(s ?? '').split(/\s*;\s*/).map(x => x.trim()).filter(Boolean)

export const logsForTask = (t: TaskLike, logs: LogLike[]) =>
    logs.filter(l => l.task_id ? l.task_id === t.id : splitWorkItems(l.work_item).some(w => fold(w) === fold(t.name)))

export const expensesForTask = (t: TaskLike, exps: ExpenseLike[]) =>
    exps.filter(e => e.task_id ? e.task_id === t.id : fold(e.description).startsWith(fold(expenseTag(t.name))))

export const workersOf = (l: LogLike) => (l.main_workers || 0) + (l.sub_workers || 0) + (l.helper_workers || 0)

export interface RowFlag { key: 'late' | 'forecast_late' | 'overdue_issue' | 'overspend' | 'over_budget' | 'no_report' | 'done_with_issues'; label: string }

export interface HangMucRow {
    open: number; overdueIssues: number; cong: number; chi: number; khoan: number
    progress: number; done: boolean; running: boolean; flags: RowFlag[]; forecast: string | null
}

/**
 * Tính 1 dòng của bảng hạng mục. Chỉ gắn cờ khi có vấn đề thật:
 * trễ hạn, lỗi quá hạn sửa, chi chạy nhanh hơn tiến độ (>15 điểm %), vượt khoán,
 * đang làm mà hôm nay chưa có nhật ký, đã Xong mà còn lỗi mở.
 */
export function computeRow(t: TaskLike, logs: LogLike[], exps: ExpenseLike[], today: string, opts: { perTaskReport?: boolean } = {}): HangMucRow {
    const done = isTaskDone(t)
    const progress = Math.max(0, Math.min(100, Math.round(t.progress ?? 0)))
    const open = openIssues(t)
    const overdueIssues = open.filter(i => i.dueDate && i.dueDate < today).length
    const tLogs = logsForTask(t, logs)
    const cong = tLogs.reduce((s, l) => s + workersOf(l), 0)
    const chi = expensesForTask(t, exps).reduce((s, e) => s + (Number(e.amount) || 0), 0)
    const khoan = Number(t.budget) || 0
    const started = !!t.start_date && t.start_date <= today
    const running = !done && (stageOf(t) === 'doing' || (started && (!!t.end_date && today <= t.end_date)))
    const forecast = forecastOf(t)

    const flags: RowFlag[] = []
    if (!done && t.end_date && t.end_date < today && !isGeneralTask(t)) flags.push({ key: 'late', label: `Trễ ${daysBetween(t.end_date, today)} ngày` })
    else if (!done && t.end_date && forecast && forecast > t.end_date) flags.push({ key: 'forecast_late', label: `Dự kiến trễ ${daysBetween(t.end_date, forecast)} ngày` })
    if (overdueIssues) flags.push({ key: 'overdue_issue', label: `${overdueIssues} lỗi quá hạn` })
    if (done && open.length) flags.push({ key: 'done_with_issues', label: `Xong nhưng còn ${open.length} lỗi` })
    if (khoan > 0 && chi > khoan) flags.push({ key: 'over_budget', label: 'Vượt khoán' })
    else if (khoan > 0 && chi > 0 && chi / khoan > progress / 100 + 0.15) flags.push({ key: 'overspend', label: 'Chi nhanh hơn tiến độ' })
    if (opts.perTaskReport && running && !tLogs.some(l => l.date?.slice(0, 10) === today)) flags.push({ key: 'no_report', label: 'Hôm nay chưa báo cáo' })

    return { open: open.length, overdueIssues, cong, chi, khoan, progress, done, running, flags, forecast }
}

/** Không cho bấm "Xong" khi còn lỗi mở — luật Cổng 4. */
export const canMarkDone = (t: TaskLike) => openIssues(t).length === 0

/** Lỗi chỉ đóng được khi đã có ảnh sau khi sửa. */
export const canResolve = (i: SiteIssue) => !!i.photoAfter

/** Sắp xếp: có cờ lên trước, rồi đang làm, rồi chưa làm, cuối cùng đã xong. */
export function sortRows<T extends { row: HangMucRow; task: TaskLike }>(items: T[]): T[] {
    const rank = (x: T) => x.row.flags.length ? 0 : x.row.running ? 1 : x.row.done ? 3 : 2
    return [...items].sort((a, b) => rank(a) - rank(b) || String(a.task.end_date ?? '9999').localeCompare(String(b.task.end_date ?? '9999')))
}

/** Tiền gọn kiểu VN: 31,5tr · 1,2 tỷ · 850k */
export const money = (n: number) => {
    const a = Math.abs(n), sign = n < 0 ? '−' : ''
    const d = (x: number) => x.toLocaleString('vi-VN', { maximumFractionDigits: 1 })
    if (a >= 1e9) return `${sign}${d(a / 1e9)} tỷ`
    if (a >= 1e6) return `${sign}${d(a / 1e6)}tr`
    if (a >= 1e3) return `${sign}${Math.round(a / 1e3)}k`
    return `${sign}${Math.round(a)}`
}

/** Ảnh lỗi (trước khi sửa) của 1 lỗi — gộp dữ liệu cũ (chỉ photoBefore) và mới (photos[]). */
export const beforePhotos = (i: SiteIssue): string[] => {
    const list = (i.photos && i.photos.length ? i.photos : i.photoBefore ? [i.photoBefore] : []).filter(Boolean)
    return [...new Set(list)]
}

export const NO_TEAM = 'Chưa gán đội'
/** Hạn sửa mặc định theo mức độ: nhẹ 2 ngày, nặng (phải đục/làm lại) 5 ngày. */
export const DUE_DAYS = { LOW: 2, MEDIUM: 2, HIGH: 5 } as const
export const isWaitingCheck = (i: SiteIssue) => i.status !== 'RESOLVED' && !!i.photoAfter
/** Danh sách tổ đội DQH hay dùng (từ timeline Villa Ms. Trang) — gợi ý khi hạng mục chưa gán tổ. */
export const DEFAULT_TEAMS = ['Tổ xây – tô', 'Tổ ốp lát', 'Tổ sơn', 'Tổ điện nước', 'Tổ thạch cao', 'Tổ đá', 'Tổ chống thấm', 'Tổ sắt', 'Xưởng gỗ DQH', 'Tổ lắp nội thất', 'Đội cảnh quan']
export const DEFAULT_FLOORS = ['Tầng trệt', 'Lửng', 'Lầu 1', 'Lầu 2', 'Lầu 3', 'Tum', 'Mái', 'Ngoài nhà']

export interface IssueRow { task: TaskLike & { subcontractor?: string | null }; issue: SiteIssue; team: string }

/** Mọi lỗi của công trình, kèm hạng mục và đội (đội của lỗi, không có thì lấy tổ của hạng mục). */
export const allIssues = (tasks: (TaskLike & { subcontractor?: string | null })[]): IssueRow[] =>
    tasks.flatMap(task => asIssues(task).map(issue => ({ task, issue, team: (issue.team || task.subcontractor || '').trim() || NO_TEAM })))

export interface IssueFilter { team?: string; taskId?: string; floor?: string; status?: 'open' | 'resolved' | 'all' | 'overdue' | 'waiting'; q?: string; today?: string }

export function filterIssues(rows: IssueRow[], f: IssueFilter): IssueRow[] {
    const q = fold(f.q)
    return rows.filter(r =>
        (!f.team || fold(r.team) === fold(f.team)) &&
        (!f.taskId || r.task.id === f.taskId) &&
        (!f.floor || fold(r.issue.floor) === fold(f.floor)) &&
        (f.status === 'all' ? true
            : f.status === 'resolved' ? r.issue.status === 'RESOLVED'
            : f.status === 'waiting' ? isWaitingCheck(r.issue)
            : f.status === 'overdue' ? r.issue.status !== 'RESOLVED' && !!r.issue.dueDate && r.issue.dueDate < (f.today || todayLocal())
            : r.issue.status !== 'RESOLVED') &&
        (!q || fold([r.issue.title, r.issue.area, r.issue.floor, r.task.name, r.team, defectCode(r.issue)].join(' ')).includes(q)))
        .sort((a, b) => Number(a.issue.status === 'RESOLVED') - Number(b.issue.status === 'RESOLVED')
            || String(a.issue.dueDate || '9999').localeCompare(String(b.issue.dueDate || '9999'))
            || String(b.issue.createdAt).localeCompare(String(a.issue.createdAt)))
}

/** Giá trị đã dùng (không trùng, bỏ dấu khi so) — để làm chip chọn nhanh, giá trị hay dùng lên trước. */
export function distinctValues(values: (string | null | undefined)[], defaults: string[] = []): string[] {
    const count = new Map<string, { v: string; n: number }>()
    for (const raw of values) {
        const v = String(raw ?? '').trim(); if (!v) continue
        const k = fold(v); const cur = count.get(k)
        count.set(k, { v: cur?.v ?? v, n: (cur?.n ?? 0) + 1 })
    }
    const used = [...count.values()].sort((a, b) => b.n - a.n).map(x => x.v)
    return [...used, ...defaults.filter(d => !count.has(fold(d)))]
}

/** Vị trí ghi gọn 1 dòng: "Lầu 2 · WC master" */
export const locationOf = (i: SiteIssue) => [i.floor, i.area].map(x => String(x ?? '').trim()).filter(Boolean).join(' · ')

export interface TeamSummary { team: string; open: number; overdue: number; waiting: number; resolved: number }
/** Tổng hợp lỗi theo đội — dùng khi duyệt thanh toán khoán. Đội có lỗi quá hạn lên đầu. */
export function teamSummary(rows: IssueRow[], today: string): TeamSummary[] {
    const m = new Map<string, TeamSummary>()
    for (const r of rows) {
        const k = fold(r.team)
        const s = m.get(k) || { team: r.team, open: 0, overdue: 0, waiting: 0, resolved: 0 }
        if (r.issue.status === 'RESOLVED') s.resolved++
        else {
            s.open++
            if (r.issue.dueDate && r.issue.dueDate < today) s.overdue++
            if (isWaitingCheck(r.issue)) s.waiting++
        }
        m.set(k, s)
    }
    return [...m.values()].sort((a, b) => b.overdue - a.overdue || b.open - a.open || a.team.localeCompare(b.team))
}

/**
 * Mã lỗi. Lỗi mới có mã có nghĩa lưu sẵn trong lỗi (issue.code, VD "SN1012-3" = sơn nước, ngày 10/12, lỗi thứ 3) — in trên ảnh, PDF; thợ nhắn "<mã> xong".
 * Lỗi cũ chưa có code: mã ngắn tính từ id (VD "L7K2Q"). Nhận cả issue lẫn id. Giống defectCode() ở lib/core/defects.js.
 */
export function defectCode(x: string | { id: string; code?: string | null } | null | undefined): string {
    let id: string
    if (x && typeof x === 'object') { if (x.code) return String(x.code); id = x.id } else id = String(x || '')
    let h = 5381
    for (const ch of id) h = (Math.imul(h, 33) ^ ch.charCodeAt(0)) >>> 0
    return 'L' + h.toString(36).toUpperCase().padStart(4, '0').slice(-4)
}

/** Chữ tắt của nghề / đội để làm đầu mã lỗi: "Sơn nước" → "SN", "Tổ ốp lát" → "OL", "Tổ sơn" → "SO", "NCC thang máy" → "TM". Không có → "L". */
export function codeAbbr(s: string | null | undefined): string {
  const words = String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/\(.*?\)/g, ' ').replace(/^\s*(to|doi|ncc|xuong|cty|cong ty|nha thau|thau)\s+/i, '')
    .toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  if (!words.length) return 'L';
  return (words.length === 1 ? words[0].slice(0, 2) : words.slice(0, 3).map(w => w[0]).join('')) || 'L';
}
/** Mã lỗi mới, ngắn: <nghề><ngày tháng>-<thứ tự trong ngày>, VD "SN1012-3" = lỗi sơn nước thứ 3 ghi ngày 10/12. isoDate dạng YYYY-MM-DD. */
export function newDefectCode(existing: (string | null | undefined)[], abbr: string, isoDate: string): string {
  const prefix = `${abbr || 'L'}${String(isoDate).slice(8, 10)}${String(isoDate).slice(5, 7)}-`;
  let max = 0;
  for (const c of existing || []) { const s = String(c || ''); if (s.startsWith(prefix)) max = Math.max(max, parseInt(s.slice(prefix.length), 10) || 0); }
  return prefix + String(max + 1);
}

// ── MỤC TIÊU TUẦN ─────────────────────────────────────────────────────────────
// Tự rút từ timeline (Sheet là bản gốc): hạng mục có hạn xong rơi vào tuần này = mục tiêu tuần;
// hạng mục quá hạn từ các tuần trước mà chưa xong = nợ phải trả trong tuần.
const addDaysIso = (iso: string, n: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
export interface WeekGoals<T> { from: string; to: string; due: T[]; carried: T[]; done: number; total: number }
/** Tuần tính từ thứ Hai đến Chủ nhật chứa `today` (YYYY-MM-DD). */
export function weekGoals<T extends TaskLike>(tasks: T[], today: string): WeekGoals<T> {
    const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7   // 0 = thứ Hai
    const from = addDaysIso(today, -dow), to = addDaysIso(from, 6)
    const byEnd = (a: T, b: T) => String(a.end_date).localeCompare(String(b.end_date))
    tasks = tasks.filter(t => !isGeneralTask(t))
    const due = tasks.filter(t => t.end_date && t.end_date >= from && t.end_date <= to).sort(byEnd)
    const carried = tasks.filter(t => t.end_date && t.end_date < from && !isTaskDone(t)).sort(byEnd)
    const done = due.filter(isTaskDone).length
    return { from, to, due, carried, done, total: due.length + carried.length }
}
