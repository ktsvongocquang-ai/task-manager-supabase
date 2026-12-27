import { useProjectTeams } from './projectTeams'
import { saveTaskFields, startWriteSync } from './writeQueue'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Camera, CheckCircle2, ChevronDown, ChevronRight, CloudOff, FileText, Loader2, MapPin, Pencil, Plus, Receipt, Send, Trash2, Users, X } from 'lucide-react'
import { supabase } from '../../services/supabase'
import type { SupabaseTask } from '../../hooks/useSiteData'
import { isGeneralTask, quickFields,
    CAUSES, allIssues, asIssues, beforePhotos, canMarkDone, canResolve, computeRow, daysBetween, expenseTag, expensesForTask,
    forecastOf, isWaitingCheck, locationOf, logsForTask, money, sortRows, stageOf, todayLocal, withForecast, workersOf,
    type ExpenseLike, type HangMucRow, type IssueFilter, type IssueStatus, type LogLike, type SiteIssue, type Stage, DEFAULT_FLOORS, DEFAULT_TEAMS, defectCode, distinctValues,
    weekGoals, isTaskDone,
} from './hangMucLogic'
import { CaptureIssue, IssueListView } from './LoiViews'
import { NghiemThuLoi } from './NghiemThuLoi'
import { uploadIssuePhoto } from './loiUpload'
import { onQueueChange, patchIssue, pendingIssues, pendingPatches, removeIssue, startIssueSync } from './issueStore'
import { cachePlans } from './planStore'
import { plansOf } from './nghiemThuLogic'
import { buildDefectPdf, pdfFileName, shareOrDownloadPdf } from './defectPdf'
import { DayReport, type DayLog } from './GhiNhanh'
import { clientDue, clientSent, parseNoteText, SESSION_LABEL } from './reportText'
import { onNoteQueueChange, pendingNotes, startNoteSync } from './noteStore'
import { VoiceButton } from './VoiceInput'
import { PhotoViewer } from './PhotoViewer'
import { ThumbImg } from './Thumb'
import type { Shot } from './cameraSupport'
import { appendSpoken } from './voiceText'
import { useAuthStore } from '../../store/authStore'

/**
 * CÔNG TRƯỜNG — BẢN GỌN (chốt sau 3 vòng phản biện: giám sát, QL 20 năm, UX, kế toán, thợ cả, kỹ sư phần mềm).
 * Trên cùng là "Hôm nay": Chụp lỗi · lỗi quá hạn · lỗi chờ kiểm · nhật ký hôm nay · việc đang chạy.
 * Dưới: Hạng mục (3 trạng thái + ngày dự kiến xong) và Lỗi (lọc đội/hạng mục/tầng, PDF theo bộ lọc).
 * Công và chi phí chỉ hiện cho quản lý (canSeeMoney) — giám sát không nhập tiền.
 */

interface Props {
    projectId: string
    projectName?: string
    authorName?: string
    tasks: SupabaseTask[]
    canWrite: boolean
    /** Quản lý / giám đốc: thấy công, chi phí, khoán. Giám sát: không. */
    canSeeMoney: boolean
    /** Tải lại 1 hạng mục sau khi ghi (đọc-gộp-ghi nên không giữ bản cũ trên máy). */
    onRefreshTask: (taskId: string) => Promise<void> | void
    /** Mở form viết nhật ký mới. */
    /** Bỏ trống = không có form nhật ký đầy đủ (giám sát ngoài). */
    onOpenDiary?: () => void
    /** Bản gọn: 'today' = Ghi nhanh · Chụp lỗi · Báo cáo + danh sách lỗi; 'progress' = danh sách hạng mục (timeline). */
    mode?: 'all' | 'today' | 'progress'
    /** Mở trình sửa timeline đầy đủ (Gantt) — chỉ quản lý. */
    onOpenGantt?: () => void
}

type Filter = 'issue' | 'running' | 'all'
type Expense = ExpenseLike & { supplier_name?: string | null; receipt_photos?: string[] }

const STATUS_LABEL: Record<IssueStatus, string> = { OPEN: 'Mới', FIXING: 'Đang sửa', RESOLVED: 'Đã sửa' }
const STAGE_LABEL: Record<Stage, string> = { todo: 'Chưa làm', doing: 'Đang làm', done: 'Xong' }
const uploadPhoto = uploadIssuePhoto

/** Ghi vài cột của hạng mục (trạng thái, %, tags) — KHÔNG ghi lại mảng lỗi, tránh xoá lỗi người khác vừa thêm. */
/** Lưu trạng thái / % / thẻ của hạng mục. Mất sóng thì xếp hàng chờ trên máy và coi như đã lưu (QUEUED) — có sóng tự gửi. */
const QUEUED = 'QUEUED'
async function updateTaskFields(taskId: string, fields: Partial<Pick<SupabaseTask, 'status' | 'progress' | 'tags'>>): Promise<string | null> {
    const r = await saveTaskFields(taskId, fields as Record<string, unknown>)
    return r.ok ? (r.queued ? QUEUED : null) : r.error
}

export const HangMucTab = ({ projectId, projectName = '', authorName, tasks, canWrite, canSeeMoney, onRefreshTask, onOpenDiary, mode = 'all', onOpenGantt }: Props) => {
    const [logs, setLogs] = useState<LogLike[]>([])
    const [expenses, setExpenses] = useState<Expense[]>([])
    const [loading, setLoading] = useState(true)
    const [filter, setFilter] = useState<Filter>(mode === 'progress' ? 'all' : 'issue')
    const [openId, setOpenId] = useState<string | null>(null)
    const [view, setView] = useState<'hangmuc' | 'loi'>(mode === 'today' ? 'loi' : 'hangmuc')
    const [loiFilter, setLoiFilter] = useState<IssueFilter | undefined>(undefined)
    const [loiKey, setLoiKey] = useState(0)
    /** undefined = đóng, null = chọn hạng mục trong form, task = chụp cho đúng hạng mục đó */
    const [capture, setCapture] = useState<SupabaseTask | null | undefined>(undefined)
    const [pending, setPending] = useState(0)
    const [toast, setToast] = useState('')
    const tasksRef = useRef(tasks); tasksRef.current = tasks
    const [issueSeed, setIssueSeed] = useState<Shot[] | undefined>(undefined)
    const [presetTeam, setPresetTeam] = useState<string | undefined>(undefined)
    const [reportOpen, setReportOpen] = useState(false)
    /** undefined = đóng; issueId = mở để ghim / xem đúng lỗi đó; unpinned = mở danh sách lỗi vừa chụp chưa ghim */
    const [ghim, setGhim] = useState<{ issueId?: string; unpinned?: boolean } | undefined>(undefined)
    const [pendingNote, setPendingNote] = useState(0)
    const engineerId = useAuthStore(s => s.profile?.id) || null
    const today = todayLocal()
    const allIss = tasks.flatMap(t => asIssues(t))
    // Có mạng mà mở công trình là tải sẵn mặt bằng mọi tầng về máy, ra công trình không có mạng vẫn ghim được
    const planList = Object.values(plansOf(tasks.find(isGeneralTask)?.tags)).join('\n')
    useEffect(() => { if (planList) void cachePlans(planList.split('\n')) }, [planList])
    const chuaGhim = allIss.filter(i => !i.mark && i.status !== 'RESOLVED').length
    // Công trình đã khai đội (Thiết lập) → chỉ bày đúng các đội đó (+ đội đang có lỗi để không mất dấu). Chưa khai → như cũ.
    const { names: setTeams } = useProjectTeams(projectId)
    const teamOpts = setTeams.length ? distinctValues([...setTeams, ...allIss.map(i => i.team)]) : distinctValues([...allIss.map(i => i.team), ...tasks.map(t => t.subcontractor)], DEFAULT_TEAMS)
    const floorOpts = distinctValues(allIss.map(i => i.floor), DEFAULT_FLOORS)

    const [reloadKey, setReloadKey] = useState(0)
    const loadExtra = useCallback(() => setReloadKey(k => k + 1), [])

    useEffect(() => {
        let alive = true
        ;(async () => {
            // select('*') để vẫn chạy khi DB chưa có cột task_id (chưa chạy migration 20261208_hang_muc_gon.sql)
            const [lRes, eRes] = await Promise.all([
                supabase.from('daily_logs').select('*').eq('project_id', projectId).order('date', { ascending: false }).limit(400),
                canSeeMoney
                    ? supabase.from('construction_expenses').select('*').eq('project_id', projectId).order('date', { ascending: false })
                    : Promise.resolve({ data: [] as Expense[] }),
            ])
            if (!alive) return
            setLogs((lRes.data || []) as LogLike[])
            setExpenses((eRes.data || []) as Expense[])
            setLoading(false)
        })()
        return () => { alive = false }
    }, [projectId, reloadKey, canSeeMoney])

    // Hàng chờ lỗi khi mất sóng: đếm số đang chờ, có sóng lại tự gửi rồi tải lại hạng mục
    useEffect(() => {
        let alive = true
        const count = () => { void Promise.all([pendingIssues(projectId), pendingPatches(projectId)]).then(([a, b]) => { if (alive) setPending(a.length + b.length) }) }
        count()
        const off = onQueueChange(count)
        const stop = startIssueSync(ids => { ids.forEach(id => onRefreshTask(id)) })
        return () => { alive = false; off(); stop() }
    }, [projectId, onRefreshTask])

    // Tick / % / nhật ký chờ gửi (mất sóng): có sóng lại tự gửi rồi tải lại
    useEffect(() => startWriteSync(() => { tasksRef.current.forEach(t => void onRefreshTask(t.id)); void loadExtra() }), [onRefreshTask, loadExtra])

    // Ghi nhanh chờ gửi (mất sóng): có sóng lại tự gửi rồi tải lại nhật ký
    useEffect(() => {
        let alive = true
        const count = () => { pendingNotes(projectId).then(l => { if (alive) setPendingNote(l.length) }) }
        count()
        const off = onNoteQueueChange(count)
        const stop = startNoteSync(loadExtra)
        return () => { alive = false; off(); stop() }
    }, [projectId, loadExtra])

    useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 3500); return () => clearTimeout(t) }, [toast])

    const items = useMemo(() => sortRows(tasks.map(task => ({ task, row: computeRow(task, logs, expenses, today) }))), [tasks, logs, expenses, today])
    const shown = items.filter(x => filter === 'all' ? true : filter === 'issue' ? x.row.flags.length > 0 : x.row.running)
    const counts = { issue: items.filter(x => x.row.flags.length).length, running: items.filter(x => x.row.running).length, all: items.length }
    const totals = items.reduce((s, x) => ({ open: s.open + x.row.open, chi: s.chi + x.row.chi, khoan: s.khoan + x.row.khoan, cong: s.cong + x.row.cong }), { open: 0, chi: 0, khoan: 0, cong: 0 })
    const doneCount = items.filter(x => x.row.done).length
    const openTask = tasks.find(t => t.id === openId) || null

    const issueRows = useMemo(() => allIssues(tasks), [tasks])
    const overdue = issueRows.filter(r => r.issue.status !== 'RESOLVED' && r.issue.dueDate && r.issue.dueDate < today).length
    const waiting = issueRows.filter(r => isWaitingCheck(r.issue)).length
    const dayLogs = logs as DayLog[]
    const diaryToday = dayLogs.some(l => l.date?.slice(0, 10) === today && (!l.entry_mode || l.entry_mode === 'full'))
    const quickToday = dayLogs.filter(l => l.date?.slice(0, 10) === today && (l.entry_mode === 'photo' || l.entry_mode === 'note')).length
    const running = items.filter(x => x.row.running).slice(0, 5)
    /** Hôm nay đã ghi: ghi nhanh + lỗi mới, mới nhất lên đầu — lưu xong là thấy ngay, bấm vào để sửa. */
    const todayFeed = useMemo(() => {
        const hm = (iso?: string | null) => { if (!iso) return ''; const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
        const notes = dayLogs.filter(l => l.date?.slice(0, 10) === today && (l.entry_mode === 'photo' || l.entry_mode === 'note')).map(l => {
            const { tags, text } = parseNoteText(l.notes)
            return { key: 'n' + String((l as { id?: string }).id || l.created_at), logId: String((l as { id?: string }).id || ''), issueId: '', team: '', at: l.created_at || '', time: hm(l.created_at), issue: false, taskId: '', thumb: (l.photo_urls || [])[0] || '', n: (l.photo_urls || []).length,
                text: text || tags.join(' · ') || 'Ảnh chưa có lời', sub: [l.work_item, text ? tags.join(' · ') : ''].filter(Boolean).join(' · ') }
        })
        const issues = issueRows.filter(r => r.issue.createdAt && todayLocal(new Date(r.issue.createdAt)) === today).map(r => {
            const ph = beforePhotos(r.issue)
            return { key: 'i' + r.issue.id, logId: '', issueId: r.issue.id, team: r.team || '', at: r.issue.createdAt || '', time: hm(r.issue.createdAt), issue: true, taskId: r.task.id, thumb: ph[0] || '', n: ph.length,
                text: r.issue.title || 'Lỗi chưa mô tả', sub: [defectCode(r.issue), locationOf(r.issue)].filter(Boolean).join(' · ') }
        })
        return [...notes, ...issues].sort((a, b) => String(b.at).localeCompare(String(a.at)))
    }, [dayLogs, issueRows, today])
    /** Gom theo đội (mới nhất lên đầu); ghi nhanh/ảnh không có đội gom riêng. Bấm tên đội để thu gọn / xổ ra. */
    const feedGroups = useMemo(() => {
        const m = new Map<string, typeof todayFeed>()
        for (const x of todayFeed) { const k = x.issue ? (x.team || 'Chưa rõ đội') : 'Ghi nhanh · ảnh thi công'; if (!m.has(k)) m.set(k, []); m.get(k)!.push(x) }
        return [...m.entries()].map(([name, rows]) => ({ name, rows, loi: rows.filter(r => r.issue).length }))
    }, [todayFeed])
    const [feedOpen, setFeedOpen] = useState<Record<string, boolean>>({})
    const grouped = todayFeed.length >= 8
    const isFeedOpen = (name: string) => feedOpen[name] ?? true
    /** Vuốt trái 1 dòng "Hôm nay đã ghi" → hiện nút Xoá. Lỗi: gỡ khỏi hạng mục; ghi nhanh: xoá dòng ghi nhận của ngày. */
    const [feedBusy, setFeedBusy] = useState('')
    const deleteFeed = async (x: { key: string; issue: boolean; taskId: string; issueId: string; logId: string }) => {
        if (feedBusy) return
        setFeedBusy(x.key)
        let err: string | null = null
        if (x.issue) { err = await removeIssue(x.taskId, x.issueId); if (!err) await onRefreshTask(x.taskId) }
        else if (x.logId) { const r = await supabase.from('daily_logs').delete().eq('id', x.logId); err = r.error?.message || null; if (!err) { setLogs(ls => ls.filter(l => String((l as { id?: string }).id) !== x.logId)); loadExtra() } }
        else err = 'dòng này chưa lên máy chủ'
        setFeedBusy('')
        setToast(err ? 'Không xoá được: ' + err : 'Đã xoá.')
    }
    const hello = (authorName || '').trim().split(/\s+/).pop() || ''

    // Tránh nháy chữ "chưa có hạng mục" trong lúc đang tải: chờ tối đa 4 giây rồi mới kết luận là trống.
    const [settled, setSettled] = useState(false)
    useEffect(() => { const t = setTimeout(() => setSettled(true), 4000); return () => clearTimeout(t) }, [projectId])
    const openLoi = (f?: IssueFilter) => { setLoiFilter(f); setLoiKey(k => k + 1); setView('loi') }

    /** Bấm nhanh ngay trên danh sách: tick Xong hoặc chọn % — không cần mở hộp chi tiết. Trả true nếu lưu được. */
    const quickSet = async (task: SupabaseTask, pct: number): Promise<boolean> => {
        if (!canWrite) return false
        if (pct >= 100 && !canMarkDone(task)) { setToast('Còn lỗi mở — đóng hết lỗi rồi mới tick Xong.'); return false }
        const err = await updateTaskFields(task.id, quickFields(task.tags, pct))
        if (err === QUEUED) { setToast('Mất sóng — đã lưu trên máy, có sóng sẽ tự gửi'); return true }
        if (err) { setToast('Không lưu được: ' + err); return false }
        setToast(pct >= 100 ? 'Đã xong ✓' : `Đã lưu ${pct}%`)
        void onRefreshTask(task.id)
        return true
    }

    if (!tasks.length) {
        if (!settled) return <div className="bg-white rounded-2xl border border-slate-200 p-8 flex items-center justify-center gap-2 text-sm text-slate-500"><Loader2 className="w-4 h-4 animate-spin" />Đang tải hạng mục…</div>
        return <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
            Công trình chưa có hạng mục. Tạo timeline ở tab <b>Tiến độ</b> (nhập từ file hoặc tạo tay), rồi quay lại đây.
        </div>
    }

    return (
        <div className="space-y-3">
            {/* ── HÔM NAY ── */}
            {mode !== 'progress' && <>
            {/* 2 nút = 2 việc: CHỤP LỖI (ra lỗi có đội, hạng mục, mã) và BÁO CÁO (trong đó có nút chụp ảnh thi công, ảnh lưu ngay) */}
            <p className="px-1 text-sm text-slate-600">{hello ? <>Chào <b className="text-slate-900">{hello}</b> · </> : null}{todayFeed.length ? <>hôm nay đã ghi <b className="text-slate-900">{todayFeed.filter(x => !x.issue).length}</b> ảnh/ghi chú · <b className={todayFeed.some(x => x.issue) ? 'text-rose-700' : 'text-slate-900'}>{todayFeed.filter(x => x.issue).length}</b> lỗi</> : 'hôm nay chưa ghi gì — vào Báo cáo để chụp ảnh thi công, thấy lỗi thì bấm Chụp lỗi.'}</p>
            {canWrite && <div className="grid grid-cols-4 gap-2">
                <button onClick={() => { setIssueSeed(undefined); setPresetTeam(undefined); setCapture(null) }} className="col-span-2 py-5 rounded-2xl bg-[#7A1216] text-white text-lg font-bold flex items-center justify-center gap-2.5 active:scale-[0.98]">
                    <Camera className="w-7 h-7" />Chụp lỗi
                </button>
                <button onClick={() => setGhim({})} className="py-3.5 rounded-2xl text-[15px] font-bold flex flex-col items-center justify-center gap-1 active:scale-[0.98] bg-white text-[#7A1216] border-2 border-[#7A1216] relative">
                    <MapPin className="w-6 h-6" />Ghim lỗi{chuaGhim ? <span aria-label={`${chuaGhim} lỗi chưa ghim`} className="absolute -top-1.5 -right-1.5 min-w-[22px] h-[22px] px-1 rounded-full bg-[#7A1216] text-white text-[12px] flex items-center justify-center">{chuaGhim}</span> : null}
                </button>
                <button onClick={() => setReportOpen(true)} className="py-3.5 rounded-2xl text-[15px] font-bold flex flex-col items-center justify-center gap-1 active:scale-[0.98] bg-white text-slate-900 border-2 border-slate-900 relative">
                    <FileText className="w-6 h-6" />Báo cáo{quickToday ? <span className="text-[11px] font-semibold text-slate-500 -mt-1">{quickToday} ảnh hôm nay</span> : null}
                    {diaryToday && <span className="absolute top-1.5 right-1.5 text-[10px] font-bold text-emerald-700 flex items-center gap-0.5"><CheckCircle2 className="w-3 h-3" />NK</span>}
                </button>
            </div>}
            {canWrite && (() => { const due = clientDue(); return due && !clientSent(projectId, today, due) ? (
                <button onClick={() => setReportOpen(true)} className="w-full flex items-center gap-2 px-3 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 text-left">
                    <Send className="w-4 h-4 shrink-0" /><span className="flex-1">Chưa gửi chủ nhà {SESSION_LABEL[due]} — bấm để gửi (chữ + ảnh).</span>
                </button>) : null })()}
            {pendingNote > 0 && <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900">
                <CloudOff className="w-4 h-4 shrink-0" />Đang gửi {pendingNote} ghi nhanh lên máy chủ{typeof navigator !== 'undefined' && !navigator.onLine ? ' — mất sóng, có sóng app tự gửi' : '…'}
            </div>}
            {pending > 0 && <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900">
                <CloudOff className="w-4 h-4 shrink-0" />Đang chờ gửi {pending} lỗi — có sóng app tự gửi, không cần làm gì.
            </div>}
            {todayFeed.length > 0 && (
                <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                    <div className="px-3.5 pt-3 pb-1.5 text-[12px] font-bold tracking-wide text-slate-500 flex items-center justify-between">HÔM NAY ĐÃ GHI{grouped ? <button type="button" onClick={() => setFeedOpen(Object.fromEntries(feedGroups.map(g => [g.name, !feedGroups.every(x => feedOpen[x.name] === false)]).map(([k, v]) => [k, !v])))} className="font-semibold tracking-normal text-slate-600 px-2 py-1 -my-1">{feedGroups.every(g => feedOpen[g.name] === false) ? 'Mở tất cả' : 'Thu gọn tất cả'}</button> : canWrite && <span className="font-normal tracking-normal text-slate-400">vuốt trái để xoá</span>}</div>
                    {(grouped ? feedGroups : [{ name: '', rows: todayFeed, loi: 0 }]).map(g => { const open = !grouped || isFeedOpen(g.name); return (
                        <div key={g.name} className="border-t border-slate-100">
                            {grouped && <button type="button" onClick={() => setFeedOpen(o => ({ ...o, [g.name]: !open }))} className="w-full flex items-center gap-2 px-3.5 py-3 bg-slate-50 active:bg-slate-100 text-left">
                                <ChevronDown className={`w-5 h-5 text-slate-500 transition-transform ${open ? '' : '-rotate-90'}`} />
                                <span className="flex-1 text-[15px] font-bold text-slate-900 truncate">{g.name}</span>
                                <span className={`px-2 py-0.5 rounded-full text-[12px] font-bold ${g.loi ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800'}`}>{g.loi ? `${g.loi} lỗi` : `${g.rows.length}`}</span>
                            </button>}
                            {open && g.rows.map(x => (
                            <SwipeRow key={x.key} canDelete={canWrite} busy={feedBusy === x.key} onDelete={() => deleteFeed(x)}>
                            <button type="button" onClick={() => (x.issue ? setOpenId(x.taskId) : onOpenDiary?.())} className="w-full flex items-center gap-3 px-3.5 py-2.5 text-left bg-white active:bg-slate-50">
                                <div className="flex-1 min-w-0">
                                    <div className="text-sm font-semibold text-slate-900 truncate">{x.text}</div>
                                    <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-slate-500">
                                        <span className={`px-1.5 py-0.5 rounded font-bold text-[11px] ${x.issue ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800'}`}>{x.issue ? 'Lỗi' : 'Ghi nhanh'}</span>
                                        <span className="tabular-nums">{x.time}</span>
                                        {x.sub && <span className="truncate">{x.sub}</span>}
                                    </div>
                                </div>
                                {x.thumb ? <div className="relative shrink-0"><ThumbImg src={x.thumb} className="w-14 h-14 rounded-lg object-cover bg-slate-100" />{x.n > 1 && <span className="absolute -top-1 -right-1 px-1.5 rounded-full bg-slate-900 text-white text-[10px] font-bold">{x.n}</span>}</div> : null}
                            </button>
                            </SwipeRow>
                            ))}
                        </div>) })}
                </div>
            )}
            {(overdue > 0 || waiting > 0) && <div className="grid grid-cols-2 gap-2">
                <TodayTile label="Lỗi quá hạn" value={overdue} tone={overdue ? 'bad' : 'ok'} onClick={() => openLoi({ status: 'overdue' })} />
                <TodayTile label="Chờ kiểm" value={waiting} tone={waiting ? 'warn' : 'ok'} onClick={() => openLoi({ status: 'waiting' })} />
            </div>}
            </>}
            {mode === 'progress' && <WeekGoalsCard tasks={tasks} today={today} onOpen={setOpenId} onQuick={canWrite ? quickSet : undefined} />}
            {mode === 'progress' && onOpenGantt && (
                <div className="flex justify-end"><button onClick={onOpenGantt} className="text-sm font-semibold text-slate-700 bg-white border border-slate-200 px-3 py-2 rounded-lg">Sửa timeline (Gantt) →</button></div>
            )}
            {running.length > 0 && view === 'hangmuc' && mode === 'all' && (
                <div className="bg-white rounded-xl border border-slate-200">
                    <div className="px-3 pt-2.5 pb-1 text-[11px] font-semibold text-slate-500">Việc đang chạy</div>
                    {running.map(({ task, row }) => (
                        <button key={task.id} onClick={() => setOpenId(task.id)} className="w-full flex items-center gap-2 px-3 py-2 text-left border-t border-slate-100 first:border-0">
                            <span className="flex-1 min-w-0 text-sm text-slate-800 truncate">{task.name}</span>
                            {row.open > 0 && <span className="text-[11px] font-semibold text-rose-600">{row.open} lỗi</span>}
                            {row.flags.some(f => f.key === 'late' || f.key === 'forecast_late') && <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-rose-100 text-rose-700">trễ</span>}
                            <ChevronRight className="w-4 h-4 text-slate-300" />
                        </button>
                    ))}
                </div>
            )}

            {canSeeMoney && mode !== 'today' && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <Stat label="Hạng mục xong" value={`${doneCount}/${items.length}`} />
                    <Stat label="Lỗi đang mở" value={String(totals.open)} warn={totals.open > 0} />
                    {totals.cong > 0 && <Stat label="Tổng công" value={String(totals.cong)} />}
                    {(totals.chi > 0 || totals.khoan > 0) && <Stat label="Chi / Khoán" value={`${money(totals.chi)} / ${totals.khoan ? money(totals.khoan) : '—'}`} warn={totals.khoan > 0 && totals.chi > totals.khoan} />}
                </div>
            )}

            {mode === 'all' && <div className="flex p-1 bg-slate-100 rounded-xl">
                {([['hangmuc', 'Hạng mục'], ['loi', `Lỗi · ${totals.open} đang mở`]] as const).map(([v, label]) => (
                    <button key={v} onClick={() => v === 'loi' ? openLoi() : setView(v)} className={`flex-1 py-2 text-sm font-bold rounded-lg ${view === v ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>{label}</button>
                ))}
            </div>}
            {mode === 'today' && <p className="text-[12px] font-semibold text-slate-500 px-1 pt-1">Lỗi · {totals.open} đang mở</p>}

            {view === 'loi' ? (
                <IssueListView key={loiKey} tasks={tasks} projectId={projectId} projectName={projectName} authorName={authorName} initialFilter={loiFilter} onOpenTask={id => setOpenId(id)} onAddForTeam={canWrite ? team => { setIssueSeed(undefined); setPresetTeam(team); setCapture(null) } : undefined} />
            ) : <>
                <div className="flex gap-1.5 flex-wrap">
                    {([['issue', 'Có vấn đề'], ['running', 'Đang làm'], ['all', 'Tất cả']] as const).map(([v, label]) => (
                        <button key={v} onClick={() => setFilter(v)}
                            className={`px-3.5 py-2 rounded-full text-sm font-semibold border ${filter === v ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}`}>
                            {label} <span className="opacity-60">{counts[v]}</span>
                        </button>
                    ))}
                    {loading && <Loader2 className="w-4 h-4 animate-spin text-slate-400 self-center ml-1" />}
                </div>
                {shown.length === 0 ? (
                    <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-sm text-slate-500">
                        {filter === 'issue' ? 'Không có hạng mục nào có vấn đề.' : 'Không có hạng mục đang làm.'}
                    </div>
                ) : (
                    <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                        {shown.map(({ task, row }) => <RowItem key={task.id} task={task} row={row} showMoney={canSeeMoney} onOpen={() => setOpenId(task.id)} onQuick={canWrite ? quickSet : undefined} />)}
                    </div>
                )}
            </>}

            {capture !== undefined && (
                <CaptureIssue projectId={projectId} projectName={projectName} authorName={authorName} tasks={tasks} fixedTask={capture}
                    initialShots={issueSeed} presetTeam={presetTeam}
                    onPin={() => setGhim({ unpinned: true })}
                    onClose={() => { setCapture(undefined); setIssueSeed(undefined); setPresetTeam(undefined) }}
                    onSaved={(taskId, status) => { if (status === 'sent') onRefreshTask(taskId); setToast(status === 'queued' ? 'Mất sóng — lỗi đã lưu trên máy, sẽ tự gửi.' : 'Đã lưu lỗi.') }} />
            )}

            {ghim && (
                <NghiemThuLoi projectId={projectId} projectName={projectName} authorName={authorName} tasks={tasks} teams={teamOpts} floors={floorOpts}
                    onRefreshTask={onRefreshTask} issueId={ghim.issueId} startUnpinned={ghim.unpinned} onClose={() => setGhim(undefined)} />
            )}

            {reportOpen && (
                <DayReport projectId={projectId} projectName={projectName} authorName={authorName} engineerId={engineerId}
                    tasks={tasks} logs={dayLogs}
                    onSaved={loadExtra}
                    onOpenFullDiary={onOpenDiary ? () => { setReportOpen(false); onOpenDiary() } : undefined}
                    onClose={() => setReportOpen(false)} />
            )}

            {openTask && (
                <Detail
                    key={openTask.id}
                    task={openTask} projectId={projectId} canWrite={canWrite} canSeeMoney={canSeeMoney} today={today}
                    projectName={projectName} authorName={authorName} teamOpts={teamOpts} floorOpts={floorOpts}
                    row={computeRow(openTask, logs, expenses, today)}
                    logs={logsForTask(openTask, logs)} expenses={expensesForTask(openTask, expenses)}
                    onClose={() => setOpenId(null)}
                    onRefreshTask={onRefreshTask}
                    onExpenseAdded={loadExtra}
                    onAddIssue={() => setCapture(openTask)}
                    onPin={id => { setOpenId(null); setGhim({ issueId: id }) }}
                />
            )}

            {toast && <div className="fixed left-1/2 -translate-x-1/2 bottom-24 z-[80] px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm shadow-lg max-w-[90vw]">{toast}</div>}
        </div>
    )
}

const TodayTile = ({ label, value, tone, onClick }: { label: string; value: number; tone: 'ok' | 'warn' | 'bad'; onClick: () => void }) => (
    <button onClick={onClick} className={`rounded-xl border px-2.5 py-2.5 text-left ${tone === 'bad' ? 'bg-rose-50 border-rose-200' : tone === 'warn' ? 'bg-amber-50 border-amber-200' : 'bg-white border-slate-200'}`}>
        <div className="text-[11px] text-slate-500">{label}</div>
        <div className={`text-xl font-bold tabular-nums leading-tight ${tone === 'bad' ? 'text-rose-700' : tone === 'warn' ? 'text-amber-700' : 'text-slate-900'}`}>{value}</div>
    </button>
)

const Stat = ({ label, value, warn }: { label: string; value: string; warn?: boolean }) => (
    <div className="bg-white rounded-xl border border-slate-200 px-3 py-2.5">
        <div className="text-[11px] text-slate-500">{label}</div>
        <div className={`text-base font-bold tabular-nums ${warn ? 'text-rose-600' : 'text-slate-900'}`}>{value}</div>
    </div>
)

type QuickFn = (task: SupabaseTask, pct: number) => Promise<boolean>
const PCTS = [0, 25, 50, 75, 100]

/** Vòng tròn tick + ô % bấm nhanh. Bấm vòng tròn = Xong ngay; bấm % = chọn 0/25/50/75/Xong. Hiện kết quả tức thì, lưu sau. */
const useQuick = (task: SupabaseTask, onQuick?: QuickFn) => {
    const [opt, setOpt] = useState<number | null>(null)
    const [pick, setPick] = useState(false)
    useEffect(() => { setOpt(null) }, [task.progress, task.status])
    const pct = opt ?? Math.round(task.progress ?? 0)
    const done = opt !== null ? opt >= 100 : isTaskDone(task)
    const set = async (p: number) => {
        if (!onQuick) return
        setPick(false); setOpt(p)
        if (!(await onQuick(task, p))) setOpt(null)
    }
    return { pct, done, pick, setPick, set }
}
const Tick = ({ done, warn, onClick }: { done: boolean; warn?: boolean; onClick?: () => void }) => (
    <button type="button" disabled={!onClick} onClick={onClick} aria-label={done ? 'Đã xong — bấm để sửa %' : 'Tick xong'} className="shrink-0 w-11 h-11 -my-1.5 -ml-1.5 flex items-center justify-center active:scale-90">
        <span className={`w-6 h-6 rounded-full border-2 flex items-center justify-center text-[13px] font-bold ${done ? 'bg-emerald-600 border-emerald-600 text-white' : warn ? 'border-rose-500' : 'border-slate-300'}`}>{done ? '✓' : ''}</span>
    </button>
)
const PctChips = ({ value, onPick }: { value: number; onPick: (p: number) => void }) => (
    <div className="flex gap-1.5 px-3 pb-2.5 pt-0.5">
        {PCTS.map(p => <button key={p} type="button" onClick={() => onPick(p)} className={`flex-1 min-h-[40px] rounded-lg text-[13px] font-bold border ${value === p ? 'bg-slate-900 text-white border-slate-900' : p === 100 ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-white text-slate-700 border-slate-200'}`}>{p === 100 ? 'Xong' : p + '%'}</button>)}
    </div>
)

const RowItem = ({ task, row, showMoney, onOpen, onQuick }: { task: SupabaseTask; row: HangMucRow; showMoney: boolean; onOpen: () => void; onQuick?: QuickFn }) => {
    const bad = row.flags.length > 0
    const stage = stageOf(task)
    const q = useQuick(task, onQuick)
    return (
        <div className={bad ? 'bg-rose-50/60' : ''}>
        <div className="w-full px-3.5 py-3 flex items-center gap-2">
            <Tick done={q.done} warn={bad} onClick={onQuick ? () => (q.done ? q.setPick(v => !v) : q.set(100)) : undefined} />
            <button type="button" onClick={onOpen} className="flex-1 min-w-0 text-left">
                <div className="flex items-center gap-2">
                    <span className={`text-sm font-semibold truncate ${row.done ? 'text-slate-500' : 'text-slate-900'}`}>{task.name}</span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-slate-500 tabular-nums">
                    <span className={stage === 'doing' ? 'text-slate-900 font-semibold' : ''}>{STAGE_LABEL[stage]}</span>
                    {task.end_date && <span>Hạn {fmtD(task.end_date).slice(0, 5)}{row.forecast && row.forecast !== task.end_date ? ` · dự kiến ${fmtD(row.forecast).slice(0, 5)}` : ''}</span>}
                    {task.subcontractor && <span className="truncate max-w-[140px]">{task.subcontractor}</span>}
                    <span>Lỗi mở <b className={row.open ? 'text-rose-600' : 'text-slate-700'}>{row.open}</b></span>
                    {showMoney && row.cong > 0 && <span>Công <b className="text-slate-700">{row.cong}</b></span>}
                    {showMoney && (row.chi > 0 || row.khoan > 0) && <span>Chi <b className="text-slate-700">{money(row.chi)}</b>{row.khoan ? ` / ${money(row.khoan)}` : ''}</span>}
                </div>
                {bad && <div className="mt-1.5 flex flex-wrap gap-1">
                    {row.flags.map(f => <span key={f.key} className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700">{f.label}</span>)}
                </div>}
            </button>
            {onQuick
                ? <button type="button" onClick={() => q.setPick(v => !v)} className="shrink-0 min-w-[52px] min-h-[40px] px-2 rounded-lg border border-slate-200 bg-white text-[13px] font-bold text-slate-800 tabular-nums">{q.pct}%</button>
                : <ChevronRight className="w-4 h-4 text-slate-300 shrink-0" />}
        </div>
        {q.pick && <PctChips value={q.pct} onPick={q.set} />}
        </div>
    )
}

interface DetailProps {
    task: SupabaseTask; projectId: string; canWrite: boolean; canSeeMoney: boolean; today: string; row: HangMucRow
    logs: LogLike[]; expenses: Expense[]
    onClose: () => void
    onRefreshTask: Props['onRefreshTask']
    onExpenseAdded: () => Promise<void> | void
    onAddIssue: () => void
    /** Ghim lỗi lên mặt bằng / xem chỗ đã ghim */
    onPin: (issueId: string) => void
    projectName: string; authorName?: string; teamOpts: string[]; floorOpts: string[]
}

const Detail = ({ task, projectId, canWrite, canSeeMoney, today, row, logs, expenses, onClose, onRefreshTask, onExpenseAdded, onAddIssue, onPin, projectName, authorName, teamOpts, floorOpts }: DetailProps) => {
    const issues = asIssues(task)
    const stage = stageOf(task)
    const [forecast, setForecast] = useState(forecastOf(task) || '')
    const [busy, setBusy] = useState<string | null>(null)
    const [msg, setMsg] = useState('')
    const [showExpenseForm, setShowExpenseForm] = useState(false)
    const [editId, setEditId] = useState<string | null>(null)
    const [viewer, setViewer] = useState<{ urls: string[]; title: string; caption?: string; issue?: SiteIssue } | null>(null)
    const [draft, setDraft] = useState({ title: '', floor: '', area: '', team: '', due: '' })

    const setStage = async (next: Stage) => {
        setMsg('')
        if (next === stage) return
        if (next === 'done' && !canMarkDone(task)) { setMsg(`Còn ${row.open} lỗi mở — sửa và đóng hết lỗi rồi mới bấm Xong.`); return }
        setBusy('stage')
        const cur = Math.round(task.progress || 0)
        const fields = quickFields(task.tags, next === 'done' ? 100 : next === 'doing' ? (cur > 0 && cur < 100 ? cur : 50) : 0)
        const err = await updateTaskFields(task.id, fields)
        if (!err) await onRefreshTask(task.id)
        setBusy(null)
        setMsg(err === QUEUED ? 'Mất sóng — đã lưu trên máy, có sóng sẽ tự gửi.' : err ? 'Không lưu được: ' + err : next === 'done' ? 'Đã chuyển hạng mục sang Xong.' : 'Đã lưu.')
    }

    const saveForecast = async (date: string) => {
        setForecast(date)
        setBusy('forecast')
        const err = await updateTaskFields(task.id, { tags: withForecast(task.tags, date || null) })
        if (!err) await onRefreshTask(task.id)
        setBusy(null)
        if (err) setMsg(err === QUEUED ? 'Mất sóng — đã lưu trên máy, có sóng sẽ tự gửi.' : 'Không lưu được ngày dự kiến: ' + err)
    }

    const setIssue = async (id: string, patch: Partial<SiteIssue>) => {
        setBusy('issues')
        const err = await patchIssue(task.id, id, patch)
        if (!err) await onRefreshTask(task.id)
        setBusy(null)
        if (err) setMsg('Không lưu được lỗi: ' + err)
    }

    const startEdit = (i: SiteIssue) => { setEditId(i.id); setDraft({ title: i.title || '', floor: i.floor || '', area: i.area || '', team: i.team || '', due: (i.dueDate || '').slice(0, 10) }) }
    const saveEdit = async () => {
        if (!editId) return
        const t = (v: string) => v.trim() || null
        if (!draft.title.trim()) { setMsg('Lỗi phải có mô tả.'); return }
        await setIssue(editId, { title: draft.title.trim(), floor: t(draft.floor), area: t(draft.area), team: t(draft.team), dueDate: draft.due || null } as Partial<SiteIssue>)
        setEditId(null)
    }
    const deleteIssue = async (id: string) => {
        if (!window.confirm('Xoá hẳn lỗi này? Không khôi phục được.')) return
        setBusy('issues')
        const err = await removeIssue(task.id, id)
        if (!err) await onRefreshTask(task.id)
        setBusy(null); setEditId(null)
        setMsg(err ? 'Không xoá được: ' + err : 'Đã xoá lỗi.')
    }
    const sendPdf = async () => {
        const open = issues.filter(i => i.status !== 'RESOLVED')
        if (!open.length) return
        setBusy('pdf'); setMsg('')
        try {
            const teams = [...new Set(open.map(i => i.team || ''))]
            const label = teams.length === 1 && teams[0] ? teams[0] : task.name
            const blob = await buildDefectPdf({ projectName, team: label, today, author: authorName,
                items: open.map((i, k) => ({ no: k + 1, taskName: task.name, issue: i, team: teams.length > 1 ? i.team || undefined : undefined })) })
            const res = await shareOrDownloadPdf(blob, pdfFileName(projectName, label, today))
            if (res === 'downloaded') setMsg('Đã tải PDF về máy.')
        } catch (e) { setMsg(e instanceof Error ? e.message : 'Không tạo được PDF.') }
        setBusy(null)
    }

    const addAfterPhoto = async (id: string, file?: File) => {
        if (!file) return
        setBusy('photo-' + id)
        const url = await uploadPhoto(projectId, file, 'loi-sau')
        setBusy(null)
        if (!url) { setMsg('Tải ảnh thất bại — cần có sóng để gửi ảnh đã sửa.'); return }
        await setIssue(id, { photoAfter: url, status: 'FIXING' })
    }

    const totalCong = logs.reduce((s, l) => s + workersOf(l), 0)
    const totalChi = expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0)
    const forecastLate = !!forecast && !!task.end_date && forecast > task.end_date

    return (
        <div className="fixed inset-0 z-[65] bg-black/50 flex items-end sm:items-center justify-center" onClick={onClose}>
            {viewer && <PhotoViewer urls={viewer.urls} title={viewer.title} caption={viewer.caption} onClose={() => setViewer(null)}
                {...(canWrite && viewer.issue ? (it => ({
                    text: it.title || '',
                    onSaveText: async (t: string) => { if (!t) return 'Lỗi phải có mô tả.'; const e = await patchIssue(task.id, it.id, { title: t }); if (!e) await onRefreshTask(task.id); return e },
                    onDelete: async (url: string) => {
                        const left = viewer.urls.filter(u => u !== url)
                        if (!left.length) return 'Lỗi phải có ít nhất 1 ảnh. Muốn bỏ cả lỗi thì dùng nút "Xoá lỗi".'
                        const e = await patchIssue(task.id, it.id, { photos: left, photoBefore: left[0] })
                        if (!e) { setViewer(v => v ? { ...v, urls: left } : v); await onRefreshTask(task.id) }
                        return e
                    },
                }))(viewer.issue) : {})} />}
            <div className="bg-slate-50 w-full sm:max-w-xl max-h-[94vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl" onClick={e => e.stopPropagation()}>
                <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-4 py-3 flex items-start gap-3">
                    <div className="flex-1 min-w-0">
                        <div className="text-base font-bold text-slate-900 leading-snug">{task.name}</div>
                        <div className="text-[12px] text-slate-500 mt-0.5">
                            {[task.category, task.subcontractor].filter(Boolean).join(' · ')}
                        </div>
                        {row.flags.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1">
                            {row.flags.map(f => <span key={f.key} className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700">{f.label}</span>)}
                        </div>}
                    </div>
                    <button onClick={onClose} className="w-12 h-12 -mr-1 flex items-center justify-center rounded-full bg-slate-100 text-slate-700 active:bg-slate-200" aria-label="Đóng"><X className="w-6 h-6" /></button>
                </div>

                <div className="p-4 space-y-4">
                    {msg && <div className="text-sm px-3 py-2 rounded-lg bg-amber-50 text-amber-800 border border-amber-200">{msg}</div>}

                    {/* Tiến độ: 3 trạng thái + ngày dự kiến xong */}
                    <Section title="Tiến độ" right={busy === 'stage' || busy === 'forecast' ? <Loader2 className="w-4 h-4 animate-spin text-slate-400" /> : null}>
                        <div className="grid grid-cols-3 gap-1.5">
                            {(['todo', 'doing', 'done'] as Stage[]).map(sg => {
                                const blocked = sg === 'done' && row.open > 0
                                return <button key={sg} disabled={!canWrite || busy === 'stage'} onClick={() => setStage(sg)}
                                    className={`py-3 rounded-xl text-sm font-bold border ${stage === sg ? (sg === 'done' ? 'bg-emerald-600 border-emerald-600 text-white' : sg === 'doing' ? 'bg-slate-900 border-slate-900 text-white' : 'bg-slate-200 border-slate-200 text-slate-700') : 'bg-white border-slate-200 text-slate-600'} ${blocked && stage !== 'done' ? 'opacity-50' : ''}`}>
                                    {STAGE_LABEL[sg]}
                                </button>
                            })}
                        </div>
                        {(task.start_date || task.end_date) && <div className="mt-3 grid grid-cols-2 gap-1.5">
                            <div className="rounded-xl border border-slate-200 bg-white px-3 py-2"><div className="text-[11px] font-semibold text-slate-500">Bắt đầu</div><div className="text-sm font-bold text-slate-900 tabular-nums">{task.start_date ? fmtD(task.start_date) : '—'}</div></div>
                            <div className={`rounded-xl border bg-white px-3 py-2 ${stage !== 'done' && task.end_date && task.end_date < today ? 'border-rose-300' : 'border-slate-200'}`}><div className="text-[11px] font-semibold text-slate-500">Hạn xong</div><div className={`text-sm font-bold tabular-nums ${stage !== 'done' && task.end_date && task.end_date < today ? 'text-rose-700' : 'text-slate-900'}`}>{task.end_date ? fmtD(task.end_date) : '—'}</div></div>
                        </div>}
                        {row.open > 0 && stage !== 'done' && <p className="text-[12px] text-slate-500 mt-1.5">Còn {row.open} lỗi mở — đóng hết lỗi mới bấm được Xong.</p>}
                        {stage !== 'done' && (
                            <label className="mt-3 flex items-center gap-3 text-sm text-slate-700">
                                <span className="shrink-0">Dự kiến xong</span>
                                <input type="date" value={forecast} disabled={!canWrite} onChange={e => saveForecast(e.target.value)}
                                    className={`flex-1 px-3 py-2.5 border rounded-xl text-base sm:text-sm bg-white ${forecastLate ? 'border-rose-300 text-rose-700' : 'border-slate-200 text-slate-900'}`} />
                            </label>
                        )}
                        {forecastLate && task.end_date && <p className="text-[12px] text-rose-600 mt-1">Trễ {daysBetween(task.end_date, forecast)} ngày so với kế hoạch {fmtD(task.end_date)}.</p>}
                    </Section>

                    {/* Lỗi */}
                    <Section title={`Lỗi · ${row.open} đang mở`} icon={<AlertTriangle className="w-4 h-4" />}
                        right={<div className="flex items-center gap-3">
                            {row.open > 0 && <button onClick={sendPdf} disabled={busy === 'pdf'} className="text-sm font-semibold text-slate-700 flex items-center gap-1 disabled:opacity-50">{busy === 'pdf' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}Gửi PDF</button>}
                            {canWrite && <button onClick={onAddIssue} className="text-sm font-semibold text-[#7A1216] flex items-center gap-1"><Camera className="w-4 h-4" />Chụp lỗi</button>}
                        </div>}>
                        {issues.length === 0 && <p className="text-sm text-slate-500">Chưa có lỗi.</p>}
                        <datalist id="dqh-floors">{floorOpts.map(v => <option key={v} value={v} />)}</datalist>
                        <datalist id="dqh-teams">{teamOpts.map(v => <option key={v} value={v} />)}</datalist>
                        <div className="space-y-2">
                            {[...issues].sort((a, b) => Number(a.status === 'RESOLVED') - Number(b.status === 'RESOLVED')).map(i => {
                                const overdue = i.status !== 'RESOLVED' && i.dueDate && i.dueDate < today
                                return (
                                    <div key={i.id} className={`bg-white rounded-xl border p-3 ${i.status === 'RESOLVED' ? 'border-slate-200 opacity-70' : overdue ? 'border-rose-300' : isWaitingCheck(i) ? 'border-amber-300' : 'border-slate-200'}`}>
                                        <div className="flex gap-3">
                                            <div className="flex gap-1.5 shrink-0">
                                                <Thumb url={beforePhotos(i)[0]} more={beforePhotos(i).length - 1} label="Trước" onOpen={() => setViewer({ urls: beforePhotos(i), title: `${defectCode(i)} · ảnh lỗi`, caption: [i.title, locationOf(i), i.team].filter(Boolean).join(' · '), issue: i })} />
                                                <Thumb url={i.photoAfter || undefined} label="Sau" onOpen={() => i.photoAfter && setViewer({ urls: [i.photoAfter], title: `${defectCode(i)} · sau khi sửa`, caption: i.title || '' })} />
                                            </div>
                                            <div className={`flex-1 min-w-0 ${canWrite ? 'cursor-pointer' : ''}`} onClick={() => canWrite && editId !== i.id && startEdit(i)}>
                                                <div className={`text-sm font-semibold ${i.title ? 'text-slate-900' : 'text-rose-600'}`}><span className="mr-1.5 text-[11px] font-bold text-white bg-[#7A1216] rounded px-1.5 py-0.5 align-middle">{defectCode(i)}</span>{i.title || 'Lỗi chưa mô tả — chạm để ghi'}{i.severity === 'HIGH' && <span className="ml-1.5 text-[11px] font-bold text-rose-600">NẶNG</span>}</div>
                                                {locationOf(i) && <div className="text-[12px] font-medium text-[#7A1216]">{locationOf(i)}</div>}
                                                <div className="text-[12px] text-slate-500 mt-0.5">
                                                    {[i.team, i.dueDate ? `Hạn ${fmtD(i.dueDate)}${overdue ? ` (quá ${daysBetween(i.dueDate, today)} ngày)` : ''}` : null, CAUSES.find(c => c.value === i.cause)?.label].filter(Boolean).join(' · ')}
                                                </div>
                                                {isWaitingCheck(i) && <div className="text-[12px] font-semibold text-amber-700 mt-0.5">Tổ báo đã sửa — chờ giám sát kiểm tại chỗ{(i as SiteIssue & { fixNote?: string }).fixNote ? `: ${(i as SiteIssue & { fixNote?: string }).fixNote}` : ''}</div>}
                                                {canWrite && isWaitingCheck(i) && editId !== i.id && <div className="mt-1.5 flex gap-1.5" onClick={e => e.stopPropagation()}>
                                                    <button type="button" disabled={busy === 'issues'} onClick={() => setIssue(i.id, { status: 'RESOLVED' })} className="flex-1 min-h-[40px] rounded-lg bg-emerald-600 text-white text-[13px] font-bold disabled:opacity-40">Đạt · Đóng lỗi</button>
                                                    <button type="button" disabled={busy === 'issues'} onClick={() => setIssue(i.id, { status: 'OPEN', photoAfter: null } as unknown as Partial<SiteIssue>)} className="flex-1 min-h-[40px] rounded-lg border border-rose-300 text-rose-700 bg-white text-[13px] font-bold disabled:opacity-40">Chưa đạt · Trả lại đội</button>
                                                </div>}
                                            </div>
                                        </div>
                                        {editId === i.id && <div className="mt-2.5 space-y-2 border-t border-slate-100 pt-2.5">
                                            <VoiceButton big label="Bấm để nói mô tả lỗi" onText={sp => setDraft(d => ({ ...d, title: appendSpoken(d.title, sp) }))} />
                                            <textarea rows={2} value={draft.title} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))} placeholder="Mô tả lỗi: VD Đế âm lệch tim vách 20mm"
                                                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm" />
                                            <div className="grid grid-cols-2 gap-2">
                                                <input list="dqh-floors" value={draft.floor} onChange={e => setDraft(d => ({ ...d, floor: e.target.value }))} placeholder="Tầng" className="px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm min-w-0" />
                                                <input value={draft.area} onChange={e => setDraft(d => ({ ...d, area: e.target.value }))} placeholder="Khu vực: phòng ngủ 1…" className="px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm min-w-0" />
                                            </div>
                                            <input list="dqh-teams" value={draft.team} onChange={e => setDraft(d => ({ ...d, team: e.target.value }))} placeholder="Đội chịu trách nhiệm" className="w-full px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm" />
                                            <label className="flex items-center gap-2 text-[13px] font-semibold text-slate-600">Hạn sửa
                                                <input type="date" value={draft.due} onChange={e => setDraft(d => ({ ...d, due: e.target.value }))} className="flex-1 px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm min-h-[44px] font-normal text-slate-900" />
                                            </label>
                                            <div className="flex gap-2">
                                                <button onClick={saveEdit} disabled={busy === 'issues'} className="flex-1 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-bold disabled:opacity-50">Lưu</button>
                                                <button onClick={() => setEditId(null)} className="px-4 py-2.5 rounded-lg border border-slate-200 text-sm font-semibold text-slate-600">Huỷ</button>
                                                <button onClick={() => deleteIssue(i.id)} className="px-4 py-2.5 rounded-lg border border-rose-200 text-sm font-semibold text-rose-600">Xoá lỗi</button>
                                            </div>
                                        </div>}
                                        {canWrite && editId !== i.id && <div className="flex gap-1.5 mt-2.5 items-center flex-wrap">
                                            {(['OPEN', 'FIXING', 'RESOLVED'] as IssueStatus[]).map(st => {
                                                const blocked = st === 'RESOLVED' && !canResolve(i)
                                                return <button key={st} disabled={busy === 'issues' || blocked} title={blocked ? 'Cần ảnh sau khi sửa' : undefined}
                                                    onClick={() => i.status !== st && setIssue(i.id, { status: st })}
                                                    className={`px-3 py-2 rounded-lg text-[12px] font-semibold border disabled:opacity-35 ${i.status === st ? (st === 'RESOLVED' ? 'bg-emerald-600 border-emerald-600 text-white' : st === 'FIXING' ? 'bg-amber-500 border-amber-500 text-white' : 'bg-rose-600 border-rose-600 text-white') : 'bg-white border-slate-200 text-slate-600'}`}>{st === 'RESOLVED' ? 'Kiểm xong · Đóng' : STATUS_LABEL[st]}</button>
                                            })}
                                            {i.status !== 'RESOLVED' && <label className="ml-auto text-[12px] font-semibold text-slate-700 flex items-center gap-1 cursor-pointer px-2.5 py-2 rounded-lg border border-slate-200 bg-white">
                                                {busy === 'photo-' + i.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}Ảnh đã sửa
                                                <input type="file" accept="image/*" capture="environment" hidden onChange={e => { addAfterPhoto(i.id, e.target.files?.[0]); e.target.value = '' }} />
                                            </label>}
                                            {(i.mark || i.status !== 'RESOLVED') && <button type="button" onClick={() => onPin(i.id)} aria-label={i.mark ? 'Xem vị trí trên mặt bằng' : 'Ghim lên mặt bằng'} className={`${i.status === 'RESOLVED' ? 'ml-auto ' : ''}w-10 h-10 flex items-center justify-center rounded-lg border ${i.mark ? 'border-[#7A1216] bg-[#7A1216] text-white' : 'border-slate-200 bg-white text-[#7A1216]'}`}><MapPin className="w-4 h-4" /></button>}
                                            <button type="button" aria-label="Sửa lỗi" onClick={() => startEdit(i)} className={`${i.status === 'RESOLVED' && !i.mark ? 'ml-auto ' : ''}w-10 h-10 flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700`}><Pencil className="w-4 h-4" /></button>
                                        </div>}
                                    </div>
                                )
                            })}
                        </div>
                    </Section>
                </div>
            </div>
        </div>
    )
}

const Section = ({ title, icon, right, children }: { title: string; icon?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode }) => (
    <section>
        <div className="flex items-center gap-1.5 mb-2">
            {icon && <span className="text-slate-500">{icon}</span>}
            <h3 className="text-sm font-bold text-slate-800 flex-1">{title}</h3>
            {right}
        </div>
        {children}
    </section>
)

const Thumb = ({ url, label, more = 0, onOpen }: { url?: string; label: string; more?: number; onOpen: () => void }) => url
    ? <button type="button" onClick={onOpen} className="relative block w-14 h-14 rounded-lg overflow-hidden bg-slate-100 border border-slate-200"><ThumbImg src={url} alt={`Ảnh ${label.toLowerCase()}`} className="w-full h-full object-cover" />{more > 0 && <span className="absolute bottom-0.5 right-0.5 text-[10px] font-bold text-white bg-black/70 rounded px-1">+{more}</span>}</button>
    : <div className="w-14 h-14 rounded-lg border border-dashed border-slate-300 text-[10px] text-slate-400 flex items-center justify-center">{label}</div>

const fmtD = (s?: string | null) => { if (!s) return ''; const [y, m, d] = s.slice(0, 10).split('-'); return `${d}/${m}/${y}` }
const stripTag = (desc: string | null | undefined, name: string) => {
    const d = String(desc || '')
    const tag = expenseTag(name)
    return d.startsWith(tag) ? d.slice(tag.length).trim() || '(không mô tả)' : d || '(không mô tả)'
}

const ExpenseForm = ({ projectId, task, today, onSaved, onCancel }: { projectId: string; task: SupabaseTask; today: string; onSaved: () => Promise<void>; onCancel: () => void }) => {
    const [amount, setAmount] = useState('')
    const [desc, setDesc] = useState('')
    const [supplier, setSupplier] = useState('')
    const [photo, setPhoto] = useState<File | null>(null)
    const [saving, setSaving] = useState(false)
    const [err, setErr] = useState('')
    const value = Number(amount.replace(/[^\d]/g, '')) || 0

    const save = async () => {
        setSaving(true); setErr('')
        try {
            let receipt: string[] = []
            if (photo) { const url = await uploadPhoto(projectId, photo, 'hoa-don'); if (url) receipt = [url] }
            const base = {
                project_id: projectId, date: today, category: null, expense_type: 'Khác',
                supplier_id: null, supplier_name: supplier.trim() || null, amount: value, amount_paid: 0,
                payment_status: 'unpaid', receipt_photos: receipt, note: null, boq_item_id: null,
            }
            let { error } = await supabase.from('construction_expenses').insert([{ ...base, description: desc.trim() || task.name, task_id: task.id }])
            // DB chưa có cột task_id → gắn hạng mục bằng tiền tố trong nội dung
            if (error && /task_id/.test(error.message || '')) {
                ({ error } = await supabase.from('construction_expenses').insert([{ ...base, description: `${expenseTag(task.name)} ${desc.trim()}`.trim() }]))
            }
            if (error) { setErr(error.message || 'Không lưu được'); setSaving(false); return }
            await onSaved()
        } catch (e) { setErr(e instanceof Error ? e.message : 'Không lưu được'); setSaving(false) }
    }

    return (
        <div className="bg-white rounded-xl border border-slate-200 p-3 mb-2 space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
                <label className="text-[12px] text-slate-500">Số tiền (đ)
                    <input inputMode="numeric" value={amount} onChange={e => setAmount(e.target.value)} placeholder="1.500.000"
                        className="mt-0.5 w-full px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm text-slate-900 tabular-nums" />
                </label>
                <label className="text-[12px] text-slate-500">Người nhận / NCC
                    <input value={supplier} onChange={e => setSupplier(e.target.value)} className="mt-0.5 w-full px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm text-slate-900" />
                </label>
            </div>
            <input value={desc} onChange={e => setDesc(e.target.value)} placeholder="Nội dung, VD: Keo dán gạch 20 bao"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm" />
            <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer">
                <Camera className="w-4 h-4" />{photo ? photo.name : 'Chụp hoá đơn (không bắt buộc)'}
                <input type="file" accept="image/*" capture="environment" hidden onChange={e => setPhoto(e.target.files?.[0] || null)} />
            </label>
            {err && <p className="text-[12px] text-rose-600">{err}</p>}
            <div className="flex gap-2">
                <button onClick={onCancel} className="flex-1 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600">Huỷ</button>
                <button onClick={save} disabled={saving || value <= 0} className="flex-[2] py-2.5 rounded-xl bg-[#7A1216] text-white text-sm font-bold disabled:opacity-40">
                    {saving ? 'Đang lưu…' : `Ghi ${value ? money(value) : 'chi phí'}`}
                </button>
            </div>
        </div>
    )
}

const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`

/** MỤC TIÊU TUẦN — hạng mục phải xong trong tuần này (theo ngày kết thúc trên timeline) + việc nợ từ tuần trước. */
const GoalRow = ({ t, late, today, onOpen, onQuick }: { t: SupabaseTask; late: boolean; today: string; onOpen: (id: string) => void; onQuick?: QuickFn }) => {
    const q = useQuick(t, onQuick)
    const overdue = !q.done && !!t.end_date && t.end_date < today
    return (
        <div className="border-t border-slate-100">
            <div className="w-full flex items-center gap-2 px-3 py-2">
                <Tick done={q.done} warn={overdue} onClick={onQuick ? () => (q.done ? q.setPick(v => !v) : q.set(100)) : undefined} />
                <button type="button" onClick={() => onOpen(t.id)} className={`flex-1 min-w-0 truncate text-left text-sm py-1.5 ${q.done ? 'text-slate-400 line-through' : 'text-slate-900'}`}>{t.name}</button>
                <span className={`shrink-0 text-[12px] font-semibold ${!q.done && (late || overdue) ? 'text-rose-700' : 'text-slate-500'}`}>{t.end_date ? ddmm(t.end_date) : ''}</span>
                {onQuick
                    ? <button type="button" onClick={() => q.setPick(v => !v)} className="shrink-0 min-w-[52px] min-h-[36px] px-2 rounded-lg border border-slate-200 bg-white text-[13px] font-bold text-slate-800 tabular-nums">{q.pct}%</button>
                    : <span className="shrink-0 text-[12px] text-slate-500">{q.pct}%</span>}
            </div>
            {q.pick && <PctChips value={q.pct} onPick={q.set} />}
        </div>
    )
}

const WeekGoalsCard = ({ tasks, today, onOpen, onQuick }: { tasks: SupabaseTask[]; today: string; onOpen: (id: string) => void; onQuick?: QuickFn }) => {
    const [all, setAll] = useState(false)
    const g = useMemo(() => weekGoals(tasks, today), [tasks, today])
    if (!g.total) return (
        <div className="bg-white rounded-xl border border-slate-200 px-3 py-2.5 text-sm text-slate-500">Mục tiêu tuần {ddmm(g.from)}–{ddmm(g.to)}: không có hạng mục nào đến hạn.</div>
    )
    const items = [...g.carried.map(t => ({ t, late: true })), ...g.due.map(t => ({ t, late: false }))]
    const shown = all ? items : items.slice(0, 6)
    const pct = Math.round((g.done / Math.max(1, g.total)) * 100)
    return (
        <div className="bg-white rounded-xl border border-slate-200">
            <div className="px-3 pt-3 pb-2">
                <div className="flex items-baseline gap-2">
                    <div className="flex-1 font-bold text-slate-900">Mục tiêu tuần {ddmm(g.from)}–{ddmm(g.to)}</div>
                    <div className="text-sm font-bold text-slate-900">{g.done}/{g.total} xong</div>
                </div>
                <div className="mt-1.5 h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full bg-emerald-600" style={{ width: `${pct}%` }} /></div>
                {g.carried.length > 0 && <p className="mt-1.5 text-[12px] font-semibold text-rose-700">{g.carried.length} hạng mục nợ từ tuần trước</p>}
            </div>
            {shown.map(({ t, late }) => <GoalRow key={t.id} t={t} late={late} today={today} onOpen={onOpen} onQuick={onQuick} />)}
            {items.length > 6 && <button onClick={() => setAll(v => !v)} className="w-full py-2 text-[13px] font-semibold text-slate-600 border-t border-slate-100">{all ? 'Thu gọn' : `Xem cả ${items.length} hạng mục`}</button>}
        </div>
    )
}

/** Dòng vuốt được: kéo sang trái lộ nút Xoá đỏ (kiểu danh sách iPhone). Kéo dọc vẫn cuộn trang bình thường. */
const SwipeRow = ({ children, onDelete, canDelete, busy }: { children: React.ReactNode; onDelete: () => void; canDelete: boolean; busy?: boolean }) => {
    const W = 92
    const [dx, setDx] = useState(0)
    const [drag, setDrag] = useState(false)
    const g = useRef({ x: 0, y: 0, base: 0, lock: '' as '' | 'h' | 'v', moved: false })
    if (!canDelete) return <div className="border-t border-slate-100">{children}</div>
    const start = (e: React.TouchEvent) => { const t = e.touches[0]; g.current = { x: t.clientX, y: t.clientY, base: dx, lock: '', moved: false } }
    const move = (e: React.TouchEvent) => {
        const t = e.touches[0], mx = t.clientX - g.current.x, my = t.clientY - g.current.y
        if (!g.current.lock) { if (Math.abs(mx) < 8 && Math.abs(my) < 8) return; g.current.lock = Math.abs(mx) > Math.abs(my) ? 'h' : 'v' }
        if (g.current.lock !== 'h') return
        g.current.moved = true; setDrag(true)
        setDx(Math.max(-W - 24, Math.min(0, g.current.base + mx)))
    }
    const end = () => { setDrag(false); if (g.current.lock === 'h') setDx(d => (d < -W / 2 ? -W : 0)) }
    return (
        <div className="relative overflow-hidden border-t border-slate-100" style={{ touchAction: 'pan-y' }}>
            <button type="button" onClick={onDelete} disabled={busy} aria-label="Xoá dòng này" tabIndex={dx ? 0 : -1}
                className="absolute top-0 right-0 h-full bg-rose-600 text-white text-sm font-bold flex items-center justify-center gap-1 disabled:opacity-60" style={{ width: W }}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}Xoá
            </button>
            <div onTouchStart={start} onTouchMove={move} onTouchEnd={end} onTouchCancel={end}
                onClickCapture={e => { if (g.current.moved || dx) { e.preventDefault(); e.stopPropagation(); g.current.moved = false; if (dx) setDx(0) } }}
                style={{ transform: `translateX(${dx}px)`, transition: drag ? 'none' : 'transform .18s ease-out' }}>
                {children}
            </div>
        </div>
    )
}
