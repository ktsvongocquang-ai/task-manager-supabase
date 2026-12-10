import { defectCode, locationOf, splitWorkItems, todayLocal, type SiteIssue } from './hangMucLogic'

/**
 * SOẠN CHỮ CHO 3 LOẠI BÁO CÁO (thuần, không gọi mạng — test được).
 *  1. Khách (CĐT): chỉ việc đã làm + ảnh thi công, 2 lần/ngày (sáng, chiều). KHÔNG lỗi, KHÔNG vật tư/an toàn, KHÔNG mã.
 *  2. Công ty: nhật ký đầy đủ trong ngày — nhân công, việc, sự kiện, lỗi — thành PDF có ngày.
 *  3. Đội: lỗi riêng của từng đội (PDF lỗi đã có), gửi khi cần.
 */

/** Chữ lưu vào cột notes của ghi nhanh: "[Lầu 2] [Vật tư về] câu nói". */
export const noteText = (n: { text: string; floor: string | null; tag: string | null }) =>
    [n.floor ? `[${n.floor}]` : '', n.tag ? `[${n.tag}]` : '', n.text.trim()].filter(Boolean).join(' ')

export const parseNoteText = (s: string | null | undefined) => {
    let rest = String(s || '').trim()
    const tags: string[] = []
    for (let m = rest.match(/^\[([^\]]+)\]\s*/); m; m = rest.match(/^\[([^\]]+)\]\s*/)) { tags.push(m[1]); rest = rest.slice(m[0].length) }
    return { tags, text: rest }
}

/** Nhãn chỉ dành cho nội bộ — ghi nhanh có nhãn này không vào báo cáo khách. */
export const INTERNAL_TAGS = ['Vật tư về', 'Chờ vật tư', 'Vệ sinh – an toàn']
export const NOTE_TAGS = ['Đang làm', 'Xong', 'Hiện trạng', 'Nghiệm thu', ...INTERNAL_TAGS]

export interface NoteRow { id: string; work_item?: string | null; notes?: string | null; photo_urls?: string[] | null; created_at?: string | null }
export interface IssueRowLike { issue: SiteIssue; team: string; task: { name: string } }

export const isInternal = (n: NoteRow) => parseNoteText(n.notes).tags.some(t => INTERNAL_TAGS.includes(t))

export type Session = 'sang' | 'chieu' | 'ca_ngay'
export const SESSION_LABEL: Record<Session, string> = { sang: 'buổi sáng', chieu: 'buổi chiều', ca_ngay: 'trong ngày' }
export const sessionNow = (d = new Date()): Session => (d.getHours() < 13 ? 'sang' : 'chieu')
export const inSession = (iso: string | null | undefined, s: Session) => {
    if (s === 'ca_ngay' || !iso) return true
    const h = new Date(iso).getHours()
    return s === 'sang' ? h < 13 : h >= 13
}

const fmtDay = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`
const floorOf = (tags: string[]) => tags.filter(t => !NOTE_TAGS.includes(t))

/** Gom câu ghi nhanh theo hạng mục: "• Ốp lát WC: ốp xong WC master (Lầu 2)". */
export function workLines(notes: NoteRow[], opts: { showTags: boolean }): string {
    const groups = new Map<string, string[]>()
    for (const n of notes) {
        const { tags, text } = parseNoteText(n.notes)
        const extra = opts.showTags ? tags : floorOf(tags)
        // Ảnh không có lời mô tả không thành dòng chữ (khỏi ra "• (Lầu 1)" trong tin gửi chủ nhà); ảnh vẫn được gửi kèm.
        if (!text.trim()) continue
        const line = [text, extra.length ? `(${extra.join(', ')})` : ''].filter(Boolean).join(' ')
        const k = splitWorkItems(n.work_item).join(', ')
        if (!groups.has(k)) groups.set(k, [])
        groups.get(k)!.push(line)
    }
    return [...groups].map(([k, arr]) => `• ${k ? k + ': ' : ''}${arr.join('; ')}`).join('\n')
}

const THU = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy']
const fullDay = (s: string) => `${THU[new Date(s + 'T00:00:00').getDay()]}, ${fmtDay(s)}`
const RULE = '━━━━━━━━━━━━'

/** Thời tiết + tình hình: mặc định Nắng / Tốt, giám sát chỉ chạm khi khác. */
export const WEATHER = ['Nắng', 'Mưa', 'Râm'] as const
export const RATING = ['Tốt', 'Trung bình', 'Kém'] as const
export const RATING_KEYS = [['an_toan', 'An toàn'], ['chat_luong', 'Chất lượng'], ['tien_do', 'Tiến độ'], ['ve_sinh', 'Vệ sinh']] as const
export type Weather = { sang: string; chieu: string }
export type Ratings = Record<string, string>
// Không tự điền: chưa chọn thì để trống, người ghi phải chạm chọn (tránh báo cáo "Nắng / Tốt" mà không ai xác nhận).
export const defaultWeather = (w?: Record<string, string> | null): Weather => ({ sang: w?.sang || '', chieu: w?.chieu || '' })
export const defaultRatings = (r?: Record<string, string> | null): Ratings => Object.fromEntries(RATING_KEYS.map(([k]) => [k, r?.[k] || '']))
export const ratingsUnset = (r: Ratings) => RATING_KEYS.every(([k]) => !r[k])
export const weatherUnset = (w: Weather) => !w.sang && !w.chieu
export const weatherLine = (w: Weather) => [w.sang && `sáng ${w.sang}`, w.chieu && `chiều ${w.chieu}`].filter(Boolean).join(' | ') || 'chưa ghi'
/** Cả 4 mục Tốt → "Tốt"; có mục khác → nêu đủ để người đọc thấy ngay mục có vấn đề. */
export const ratingLine = (r: Ratings) => ratingsUnset(r) ? 'chưa đánh giá' : RATING_KEYS.every(([k]) => (r[k] || 'Tốt') === 'Tốt') ? 'Tốt (an toàn, chất lượng, tiến độ, vệ sinh)' : RATING_KEYS.map(([k, l]) => `${l}: ${r[k] || 'Tốt'}`).join(' | ')

/** 1. Báo cáo khách: có khuôn, lịch sự, chỉ việc đã làm. Ghi nhanh nhãn nội bộ bị loại từ trước khi gọi. */
export function clientText(p: { projectName: string; day: string; session: Session; body: string; author?: string }) {
    return [
        '🏠 BÁO CÁO THI CÔNG',
        RULE,
        p.projectName,
        `${fullDay(p.day)} · cập nhật ${SESSION_LABEL[p.session]}`,
        RULE,
        'DQH xin gửi anh/chị công việc đã thực hiện:',
        p.body.trim() || '• (chưa có nội dung)',
        RULE,
        p.author ? `👤 Giám sát: ${p.author}. Anh/chị cần trao đổi thêm, nhắn trực tiếp giám sát.` : 'Anh/chị cần trao đổi thêm, nhắn trực tiếp giám sát công trình.',
    ].join('\n')
}

/** Trạng thái từng việc trong báo cáo Zalo — đúng cách giám sát DQH đang viết trong nhóm công trình. */
export const WORK_STATUS = ['Hoàn thành', 'Đang hoàn thiện', 'Đang thi công'] as const
export interface WorkItem { id: string; text: string; st: string }
const addDay = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
export const tomorrowOf = (day: string) => addDay(day, 1)
export const workItemLine = (i: { text: string; st: string }) => `- ${i.text.trim()}${i.st ? ` (${i.st})` : ''}`
/** Ghi nhanh trong buổi → dòng việc: "Hạng mục: câu nói", nhãn Xong/Đang làm thành trạng thái. */
export function itemsFromNotes(notes: NoteRow[]): WorkItem[] {
    const out: WorkItem[] = []
    for (const n of notes) {
        const { tags, text } = parseNoteText(n.notes)
        if (!text.trim()) continue
        const k = splitWorkItems(n.work_item).join(', ')
        out.push({ id: n.id, text: (k ? k + ': ' : '') + text.trim(), st: tags.includes('Xong') ? 'Hoàn thành' : tags.includes('Đang làm') ? 'Đang thi công' : '' })
    }
    return out
}
/** "- việc (Hoàn thành)" / "• việc" đã lưu → dòng việc (mở lại báo cáo trong ngày vẫn còn nguyên). */
export function itemsFromText(t: string | null | undefined): WorkItem[] {
    return String(t || '').split('\n').map(x => x.replace(/^[-•]\s*/, '').trim()).filter(Boolean).map((x, k) => {
        const m = x.match(/^(.*)\s\((Hoàn thành|Đang hoàn thiện|Đang thi công)\)$/)
        return { id: 't' + k, text: m ? m[1].trim() : x, st: m ? m[2] : '' }
    })
}
/**
 * Tin báo cáo gửi nhóm Zalo công trình — khuôn giám sát DQH đang dùng:
 * "Dạ em xin phép cập nhật công việc triển khai trong buổi chiều 09/12/2026" + các dòng việc (trạng thái) + "Dự kiến công việc ngày mai".
 */
export function zaloReport(p: { day: string; session: Session; items: { text: string; st: string }[]; tomorrow: string[] }) {
    const items = p.items.filter(i => i.text.trim()), tm = p.tomorrow.map(x => x.trim()).filter(Boolean)
    return [
        `Dạ em xin phép cập nhật công việc triển khai ${p.session === 'ca_ngay' ? 'trong ngày' : 'trong ' + SESSION_LABEL[p.session]} ${fmtDay(p.day)}`,
        ...(items.length ? items.map(workItemLine) : ['- (chưa có nội dung)']),
        ...(tm.length ? ['', `Dự kiến công việc ngày mai ${fmtDay(tomorrowOf(p.day))}`, ...tm.map(x => '- ' + x)] : []),
    ].join('\n')
}

const issueLine = (r: IssueRowLike) => `• ${defectCode(r.issue.id)} ${r.issue.title || 'Lỗi chưa mô tả'}${locationOf(r.issue) ? ' — ' + locationOf(r.issue) : ''}${r.team ? ' — ' + r.team : ''}`

export const newToday = (rows: IssueRowLike[], day = todayLocal()) => rows.filter(r => r.issue.createdAt && todayLocal(new Date(r.issue.createdAt)) === day)
export const waitingCheck = (rows: IssueRowLike[]) => rows.filter(r => r.issue.status === 'FIXING')

/** 2. Nhật ký công ty: các mục của PDF. */
export function companySections(p: { work: string; events: string; workersMain?: string; workersSub?: string; newIssues: IssueRowLike[]; waiting: IssueRowLike[]; tomorrow: string; weather?: Weather; ratings?: Ratings }) {
    return [
        { title: 'Thời tiết · tình hình', body: p.weather && p.ratings ? `Thời tiết: ${weatherLine(p.weather)}\nTình hình: ${ratingLine(p.ratings)}` : '' },
        { title: 'Nhân công', body: (p.workersMain || p.workersSub) ? `Thợ chính ${p.workersMain || 0} · thợ phụ ${p.workersSub || 0}` : '' },
        { title: 'Việc đã làm', body: p.work },
        { title: 'Sự kiện: vật tư, an toàn, vệ sinh', body: p.events },
        { title: `Lỗi mới hôm nay (${p.newIssues.length})`, body: p.newIssues.map(issueLine).join('\n') },
        { title: `Tổ báo đã sửa, chờ giám sát kiểm (${p.waiting.length})`, body: p.waiting.map(issueLine).join('\n') },
        { title: 'Ngày mai', body: p.tomorrow },
    ].filter(s => s.body.trim())
}

/** Tin nhắn có khuôn đi kèm PDF nhật ký trong nhóm nội bộ. */
export function companyShortText(p: { projectName: string; day: string; author?: string; notes: number; newIssues: number; waiting: number; photos: number; workersMain?: string; workersSub?: string; weather?: Weather; ratings?: Ratings; work?: string }) {
    const work = (p.work || '').trim().split('\n').filter(Boolean)
    return [
        '🏗️ BÁO CÁO THI CÔNG',
        RULE,
        p.projectName,
        fullDay(p.day),
        RULE,
        p.author ? `👤 Người ghi: ${p.author}` : '',
        (p.workersMain || p.workersSub) ? `👷 Nhân công: thợ chính ${p.workersMain || 0} · thợ phụ ${p.workersSub || 0}` : '',
        p.weather ? `🌤 Thời tiết: ${weatherLine(p.weather)}` : '',
        p.ratings ? `📌 Tình hình: ${ratingLine(p.ratings)}` : '',
        work.length ? `📝 Việc đã làm:\n${work.slice(0, 6).join('\n')}${work.length > 6 ? `\n… (còn ${work.length - 6} dòng trong PDF)` : ''}` : '',
        (p.newIssues || p.waiting) ? `⚠️ ${p.newIssues} lỗi mới · ${p.waiting} chờ kiểm` : '',
        RULE,
        `📎 ${p.notes} ghi nhận · ${p.photos} ảnh — chi tiết trong file PDF đính kèm.`,
    ].filter(Boolean).join('\n')
}

/** 3. Đội trong ngày: đội có lỗi đang mở, đội có lỗi mới hôm nay lên đầu. */
export function teamsWithOpen(rows: IssueRowLike[], day = todayLocal()) {
    const m = new Map<string, { team: string; open: number; today: number }>()
    for (const r of rows) {
        if (r.issue.status === 'RESOLVED' || !r.team) continue
        const x = m.get(r.team) || { team: r.team, open: 0, today: 0 }
        x.open++
        if (r.issue.createdAt && todayLocal(new Date(r.issue.createdAt)) === day) x.today++
        m.set(r.team, x)
    }
    return [...m.values()].sort((a, b) => b.today - a.today || b.open - a.open)
}

export const safeFileName = (s: string) =>
    s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\w\s-]/g, '').replace(/\s+/g, ' ').trim()

/** Đã gửi báo cáo khách buổi này chưa (nhớ trên máy người gửi). */
const sentKey = (projectId: string, day: string, s: Session) => `dqh.khach.${projectId}.${day}.${s}`
export const markClientSent = (projectId: string, day: string, s: Session) => { try { localStorage.setItem(sentKey(projectId, day, s), String(Date.now())) } catch { /* bỏ qua */ } }
export const clientSent = (projectId: string, day: string, s: Session) => { try { return !!localStorage.getItem(sentKey(projectId, day, s)) } catch { return false } }
/** Giờ nhắc gửi chủ nhà: 11:00–13:00 (buổi sáng) và 16:30–19:00 (buổi chiều). */
export const clientDue = (d = new Date()): Session | null => {
    const m = d.getHours() * 60 + d.getMinutes()
    if (m >= 660 && m < 780) return 'sang'
    if (m >= 990 && m < 1140) return 'chieu'
    return null
}

/** Tầng của 1 ghi nhanh = nhãn đầu tiên không phải nhãn công việc ("[Lầu 2] [Xong] …" → "Lầu 2"). */
export const floorOfNote = (notes?: string | null) => parseNoteText(notes).tags.find(t => !NOTE_TAGS.includes(t)) || ''

/**
 * Xếp ảnh theo tầng như lúc đi kiểm: tầng nào đi trước đứng trước, trong tầng theo giờ chụp.
 * Ảnh không ghi tầng gom cuối, nhóm "Chung".
 */
export function photosByFloor<T extends { floor: string; at: string }>(items: T[]): (T & { group: string })[] {
    const order: string[] = []
    const sorted = [...items].sort((a, b) => a.at.localeCompare(b.at))
    for (const it of sorted) if (it.floor && !order.includes(it.floor)) order.push(it.floor)
    const rank = (f: string) => (f ? order.indexOf(f) : order.length)
    return sorted.map((it, i) => ({ it, i })).sort((a, b) => rank(a.it.floor) - rank(b.it.floor) || a.i - b.i)
        .map(({ it }) => ({ ...it, group: it.floor || 'Chung' }))
}
