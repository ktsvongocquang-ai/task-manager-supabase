// Bản gọn thi công: mọi số liệu quy về HẠNG MỤC (construction_tasks).
// File này chỉ có hàm thuần (không gọi Supabase) để kiểm thử được: tests/hangmuc/hangmuc.test.mjs

export type IssueStatus = 'OPEN' | 'FIXING' | 'RESOLVED'
export type IssueCause = 'tay_nghe' | 'giao_thieu' | 'sai_thu_tu' | 'lam_hu' | 'vat_lieu' | 'cdt_doi'

/** Lỗi của hạng mục — lưu trong construction_tasks.issues (jsonb). Các trường mới đều tuỳ chọn để đọc được dữ liệu cũ. */
export interface SiteIssue {
    id: string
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
    /** Tất cả ảnh lỗi (tối đa 3). photoBefore = ảnh đầu, giữ để đọc được dữ liệu cũ. */
    photos?: string[] | null
    /** Tên chuẩn: loại lỗi + cấu kiện + chi tiết → title = composeTitle(). Số thứ tự lỗi trong công trình (#12). */
    kind?: string | null
    part?: string | null
    detail?: string | null
    no?: number | null
}

/* ---------- ĐẶT TÊN LỖI: #Số · Tầng · Khu vực — Loại lỗi + Cấu kiện, chi tiết ---------- */

export const DEFECT_KINDS = ['Bộp', 'Nứt', 'Thấm', 'Không phẳng', 'Lệch', 'Hở ron', 'Trầy – mẻ', 'Bẩn', 'Thiếu', 'Sai kích thước', 'Khác']
export const DEFECT_PARTS = ['Tường', 'Trần', 'Gạch nền', 'Gạch ốp', 'Đá', 'Sơn', 'Cửa', 'Lan can', 'Cầu thang', 'Ống nước', 'Điện', 'Đèn', 'Tủ – nội thất', 'Khác']
export const DEFAULT_AREAS = ['Sảnh', 'Phòng khách', 'Bếp', 'Phòng ngủ master', 'WC master', 'Phòng ngủ 2', 'WC chung', 'Cầu thang', 'Ban công', 'Sân']

// Từ hay nói ngoài công trình → loại lỗi / cấu kiện (so bỏ dấu). Thứ tự quan trọng: cụm dài trước.
const KIND_WORDS: [string, RegExp][] = [
    ['Không phẳng', /\bkhong phang\b|\bgo ghe\b|\bloi lom\b|\bvong\b/], ['Hở ron', /\bho ron\b|\bron ho\b|\bchua cha ron\b|\bron\b/],
    ['Sai kích thước', /\bsai kich thuoc\b|\bsai cao do\b|\bsai cot\b/], ['Trầy – mẻ', /\btray\b|\bxuoc\b|\bme\b|\bsut\b|\bbe goc\b|\bvo goc\b/],
    ['Bộp', /\bbop\b|\brong\b/], ['Nứt', /\bnut\b/], ['Thấm', /\btham\b|\bri nuoc\b|\bdot\b|\bam moc\b/],
    ['Lệch', /\blech\b|\bnghieng\b|\bkhong thang\b|\bxeo\b/], ['Bẩn', /\bban\b(?! cong)|\bchua ve sinh\b|\bdinh vua\b|\bdinh son\b/],
    ['Thiếu', /\bthieu\b|\bchua lap\b|\bchua co\b/],
]
const PART_WORDS: [string, RegExp][] = [
    ['Gạch nền', /\bgach nen\b|\bgach san\b|\bnen gach\b|\blat nen\b|\blat san\b/], ['Gạch ốp', /\bgach op\b|\bop tuong\b|\bop gach\b/],
    ['Đá', /\bda (granite|marble|bep|cau thang|op|mat)\b|\bmat da\b|\bgranite\b|\bmarble\b/], ['Trần', /\btran\b|\bthach cao\b/],
    ['Sơn', /\bson\b|\bba matit\b|\bmatit\b/], ['Cửa', /\bcua (di|so|go|nhom|kinh|chinh|phong|wc|cuon)\b|\bkhung bao\b|\bban le\b|\bcanh cua\b/],
    ['Lan can', /\blan can\b|\btay vin\b/], ['Cầu thang', /\bcau thang\b|\bbac thang\b/],
    ['Ống nước', /\bong nuoc\b|\bong thoat\b|\bthoat nuoc\b|\bvoi\b|\blavabo\b|\bbon cau\b/], ['Đèn', /\bbong den\b|\bden (led|tran|hat|ray|tuong)\b|\bden downlight\b/],
    ['Điện', /\bo cam\b|\bcong tac\b|\bday dien\b|\bdien\b/], ['Tủ – nội thất', /\btu (bep|ao|go|lavabo|giay|ke)\b|\bnoi that\b/], ['Tường', /\btuong\b|\bvach\b/],
]

/** Đoán loại lỗi + cấu kiện từ câu nói ("gạch nền bộp 2 viên") để giám sát khỏi phải chạm. */
export function detectKindPart(text: string | null | undefined): { kind?: string; part?: string } {
    const t = ' ' + fold(text) + ' '
    const kind = KIND_WORDS.find(([, re]) => re.test(t))?.[0]
    const part = PART_WORDS.find(([, re]) => re.test(t))?.[0]
    return { kind, part }
}

const FILLER = /\b(sua lai|sua di|xu ly( lai| lien)?|can|phai|nha|nhe|di|lai|chua dat|khong dat|xem lai|can xem|vi tri nay|cho nay|o day|loi|la|dang|de|giup|lien|ngay|va|thi|nay|cai|xem|bi|roi|nua|kieu|nhu|o|cho|voi|chut|ti|thu|kiem tra)\b/g
/** Chi tiết chỉ toàn chữ đệm ("sửa lại nha", "chưa đạt cần xem") → nhắc nói rõ. */
export const isVagueDetail = (text: string | null | undefined) => {
    const t = fold(text); if (!t) return false
    return t.replace(FILLER, ' ').replace(/[^a-z0-9]+/g, ' ').trim().length < 3
}

/** "Bộp" + "Gạch nền" + "2 viên sát cửa" → "Bộp gạch nền, 2 viên sát cửa". */
export function composeTitle(kind?: string | null, part?: string | null, detail?: string | null): string {
    const k = kind && kind !== 'Khác' ? kind : ''
    const p = part && part !== 'Khác' ? part.toLowerCase() : ''
    const head = [k, p].filter(Boolean).join(' ')
    const d = String(detail ?? '').trim().replace(/^[,.;\s-]+/, '')
    const out = [head, d].filter(Boolean).join(', ') || kind || part || ''
    return out.charAt(0).toUpperCase() + out.slice(1)
}

/** Số thứ tự lỗi trong công trình: lỗi đã có số giữ nguyên; lỗi cũ chưa có số đánh theo thời gian tạo, nối sau. */
export function numberIssues(issues: { id: string; createdAt?: string | null; no?: number | null }[]): Map<string, number> {
    const m = new Map<string, number>()
    const taken = new Set<number>()
    for (const i of issues) if (i.no && i.no > 0) { m.set(i.id, i.no); taken.add(i.no) }
    // Lỗi cũ (trước khi có số): đánh 1, 2, 3… theo thời gian tạo, bỏ qua số đã dùng → số không đổi khi thêm lỗi mới.
    const legacy = issues.filter(i => !(i.no && i.no > 0)).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id))
    let n = 0
    for (const i of legacy) { do n++; while (taken.has(n)); m.set(i.id, n) }
    return m
}
export const nextIssueNo = (issues: { id: string; createdAt?: string | null; no?: number | null }[]) =>
    Math.max(0, ...numberIssues(issues).values()) + 1

/** Mã hiển thị: "#12" (có số) — lỗi rất cũ chưa qua allIssues thì dùng mã chữ. */
export const issueTag = (i: Pick<SiteIssue, 'id' | 'no'>) => (i.no ? `#${i.no}` : defectCode(i.id))
const floorRank = (f?: string | null) => { const k = DEFAULT_FLOORS.findIndex(x => fold(x) === fold(f)); return k < 0 ? 99 : k }

export const CAUSES: { value: IssueCause; label: string }[] = [
    { value: 'tay_nghe', label: 'Tay nghề tổ' },
    { value: 'giao_thieu', label: 'Giao thiếu điều kiện' },
    { value: 'sai_thu_tu', label: 'Sai thứ tự giữa các tổ' },
    { value: 'lam_hu', label: 'Tổ sau làm hư' },
    { value: 'vat_lieu', label: 'Vật liệu lỗi' },
    { value: 'cdt_doi', label: 'CĐT đổi ý' },
]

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
    if (!done && t.end_date && t.end_date < today) flags.push({ key: 'late', label: `Trễ ${daysBetween(t.end_date, today)} ngày` })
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
export const allIssues = (tasks: (TaskLike & { subcontractor?: string | null })[]): IssueRow[] => {
    const rows = tasks.flatMap(task => asIssues(task).map(issue => ({ task, issue, team: (issue.team || task.subcontractor || '').trim() || NO_TEAM })))
    const nos = numberIssues(rows.map(r => r.issue))
    return rows.map(r => ({ ...r, issue: { ...r.issue, no: nos.get(r.issue.id) ?? null } }))
}

export interface IssueFilter { team?: string; taskId?: string; floor?: string; kind?: string; status?: 'open' | 'resolved' | 'all' | 'overdue' | 'waiting'; q?: string; today?: string }

export function filterIssues(rows: IssueRow[], f: IssueFilter): IssueRow[] {
    const q = fold(f.q)
    return rows.filter(r =>
        (!f.team || fold(r.team) === fold(f.team)) &&
        (!f.taskId || r.task.id === f.taskId) &&
        (!f.floor || fold(r.issue.floor) === fold(f.floor)) &&
        (!f.kind || fold(r.issue.kind || detectKindPart(r.issue.title).kind) === fold(f.kind)) &&
        (f.status === 'all' ? true
            : f.status === 'resolved' ? r.issue.status === 'RESOLVED'
            : f.status === 'waiting' ? isWaitingCheck(r.issue)
            : f.status === 'overdue' ? r.issue.status !== 'RESOLVED' && !!r.issue.dueDate && r.issue.dueDate < (f.today || todayLocal())
            : r.issue.status !== 'RESOLVED') &&
        (!q || matchesQuery(r, q)))
        .sort((a, b) => Number(a.issue.status === 'RESOLVED') - Number(b.issue.status === 'RESOLVED')
            || floorRank(a.issue.floor) - floorRank(b.issue.floor)
            || fold(a.issue.area).localeCompare(fold(b.issue.area))
            || (a.issue.no || 0) - (b.issue.no || 0))
}

/** Tìm: "12" / "#12" ra đúng lỗi số 12; chữ thì tìm trong tên, vị trí, đội, hạng mục (không cần dấu). */
function matchesQuery(r: IssueRow, q: string): boolean {
    const num = /^#?\s*(\d{1,4})$/.exec(q)
    if (num) return r.issue.no === Number(num[1])
    return fold([r.issue.title, r.issue.kind, r.issue.part, r.issue.area, r.issue.floor, r.task.name, r.team, r.issue.no ? '#' + r.issue.no : '', defectCode(r.issue.id)].join(' ')).includes(q)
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

/** Mã lỗi ngắn, cố định theo id (VD "L7K2Q"): in trên PDF, thợ nhắn "<mã> xong" trong nhóm Zalo. Giống defectCode() ở lib/core/defects.js. */
export function defectCode(id: string): string {
    let h = 5381
    for (const ch of String(id || '')) h = (Math.imul(h, 33) ^ ch.charCodeAt(0)) >>> 0
    return 'L' + h.toString(36).toUpperCase().padStart(4, '0').slice(-4)
}
