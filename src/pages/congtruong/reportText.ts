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

/** 1. Báo cáo khách: lịch sự, chỉ việc đã làm. Ghi nhanh nhãn nội bộ bị loại từ trước khi gọi. */
export function clientText(p: { projectName: string; day: string; session: Session; body: string; author?: string }) {
    return [
        `🏠 ${p.projectName} — cập nhật ${SESSION_LABEL[p.session]} ${fmtDay(p.day)}`,
        '',
        'DQH xin gửi anh/chị công việc đã thực hiện:',
        p.body.trim() || '• (chưa có nội dung)',
        '',
        p.author ? `Anh/chị cần trao đổi thêm, nhắn trực tiếp giám sát ${p.author}.` : 'Anh/chị cần trao đổi thêm, nhắn trực tiếp giám sát công trình.',
    ].join('\n')
}

const issueLine = (r: IssueRowLike) => `• ${defectCode(r.issue.id)} ${r.issue.title || 'Lỗi chưa mô tả'}${locationOf(r.issue) ? ' — ' + locationOf(r.issue) : ''}${r.team ? ' — ' + r.team : ''}`

export const newToday = (rows: IssueRowLike[], day = todayLocal()) => rows.filter(r => r.issue.createdAt && todayLocal(new Date(r.issue.createdAt)) === day)
export const waitingCheck = (rows: IssueRowLike[]) => rows.filter(r => r.issue.status === 'FIXING')

/** 2. Nhật ký công ty: các mục của PDF. */
export function companySections(p: { work: string; events: string; workersMain?: string; workersSub?: string; newIssues: IssueRowLike[]; waiting: IssueRowLike[]; tomorrow: string }) {
    return [
        { title: 'Nhân công', body: (p.workersMain || p.workersSub) ? `Thợ chính ${p.workersMain || 0} · thợ phụ ${p.workersSub || 0}` : '' },
        { title: 'Việc đã làm', body: p.work },
        { title: 'Sự kiện: vật tư, an toàn, vệ sinh', body: p.events },
        { title: `Lỗi mới hôm nay (${p.newIssues.length})`, body: p.newIssues.map(issueLine).join('\n') },
        { title: `Tổ báo đã sửa, chờ giám sát kiểm (${p.waiting.length})`, body: p.waiting.map(issueLine).join('\n') },
        { title: 'Ngày mai', body: p.tomorrow },
    ].filter(s => s.body.trim())
}

/** Tin nhắn ngắn đi kèm PDF nhật ký trong nhóm nội bộ. */
export function companyShortText(p: { projectName: string; day: string; author?: string; notes: number; newIssues: number; waiting: number; photos: number }) {
    return [
        `📋 Nhật ký ${p.projectName} ${fmtDay(p.day)}${p.author ? ' — ' + p.author : ''}`,
        `${p.notes} ghi nhận · ${p.newIssues} lỗi mới · ${p.waiting} chờ kiểm · ${p.photos} ảnh`,
        'Chi tiết trong file PDF đính kèm.',
    ].join('\n')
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
