import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Camera, CheckCircle2, ChevronDown, FileDown, List, Loader2, MapPin, Maximize, MapPinOff, Trash2, Upload, X } from 'lucide-react'
import { supabase } from '../../services/supabase'
import type { SupabaseTask } from '../../hooks/useSiteData'
import { compressImageToBlob } from '../../utils/imageCompress'
import { uploadFile } from '../../utils/uploadUtils'
import { DUE_DAYS, GENERAL_NAME, NO_TEAM, defectCode, GENERAL_TAG, asIssues, beforePhotos, canResolve, fold, isGeneralTask, todayLocal, type SiteIssue } from './hangMucLogic'
import { ROWS_PER_SHEET, acceptanceCode, bornPinned, markFromDrag, markedRows, nextNo, photoSheets, plansOf, sheetPages, teamColors, unpinnedRows, withPatches, withPlan, type MarkedRow, type PlanMark } from './nghiemThuLogic'
import { noticeNewDefects, onQueueChange, patchIssueSafe, pendingIssues, pendingPatches, removeIssue, saveIssue, type PendingIssue, type PendingPatch } from './issueStore'
import { cachePlans, keepPlan, planSrc } from './planStore'
import { pdfFileName, shareOrDownloadPdf } from './defectPdf'
import { contentBox, openPlanFile, type PlanSource } from './planImage'
import { ThumbImg } from './Thumb'
import { VoiceButton } from './VoiceInput'
import { appendSpoken } from './voiceText'

/**
 * GHIM LỖI (dùng khi nghiệm thu): cùng 1 kho lỗi với Chụp lỗi. Lỗi đã chụp thì ghim thêm vị trí, lỗi mới thì khoanh rồi ghi luôn.
 * Mở mặt bằng tầng → khoanh chỗ lỗi → số tự nhảy → ghi lỗi, chọn đội → xuất tờ A3 giao đội.
 * 1 ngón khoanh, 2 ngón phóng to / kéo bản vẽ — không cần nút đổi chế độ.
 * iPad: có Apple Pencil thì bút luôn khoanh, ngón tay luôn kéo (tì tay lên màn không ra vòng khoanh nhầm).
 * Bản vẽ chiếm trọn màn; nút chỉ nổi ở góc, lựa chọn nằm trong ô xổ xuống. Màn ngang từ cỡ iPad mini có thêm cột hẹp bên phải: danh sách / phần ghi lỗi.
 */
interface Props {
    projectId: string; projectName: string; authorName?: string
    tasks: SupabaseTask[]; teams: string[]; floors: string[]
    onRefreshTask: (id: string) => Promise<void> | void
    /** Mở thẳng 1 lỗi: đã ghim thì nhảy tới chỗ ghim, chưa thì chờ chạm để ghim. */
    issueId?: string
    /** Mở sẵn danh sách lỗi đã chụp chưa ghim (vừa chụp xong). */
    startUnpinned?: boolean
    onClose: () => void
}
type Pt = { x: number; y: number }
const PHRASES = ['Bộp', 'Nứt', 'Không phẳng', 'Loang màu', 'Hở ron', 'Trầy xước', 'Thấm', 'Cửa kẹt', 'Thiếu chi tiết', 'Chưa vệ sinh']
const SURFACES = ['Sàn', 'Tường', 'Trần', 'Cửa', 'Tủ', 'Thiết bị']
const TAP = 24 // bán kính vòng tròn mặc định, px màn hình

/** Khung dưới (dọc) ↔ cột phải (ngang, từ iPad mini trở lên) */
const SIDE = 'md:landscape:w-[248px] md:landscape:shrink-0 md:landscape:h-full md:landscape:max-h-none md:landscape:border-t-0 md:landscape:border-l'

const plusDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return todayLocal(d) }
const MENU = 'w-full min-h-[48px] px-3.5 py-2 text-left text-[15px] text-slate-900 flex items-center gap-3 border-b border-slate-100 last:border-0 active:bg-slate-50 disabled:opacity-40'
const FLOAT = 'bg-white border border-slate-300 text-slate-900 rounded-xl min-h-[44px]'

export const NghiemThuLoi = ({ projectId, projectName, authorName, tasks: serverTasks, teams, floors, onRefreshTask, onClose, issueId, startUnpinned }: Props) => {
    const today = todayLocal()
    // Mất mạng: ghim / ảnh sửa / đạt vừa làm nằm trên máy, đắp lên dữ liệu máy chủ để thấy ngay
    const [patches, setPatches] = useState<PendingPatch[]>([])
    const tasks = useMemo(() => withPatches(serverTasks, patches), [serverTasks, patches])
    const general = tasks.find(isGeneralTask)
    const generalId = useRef<string | null>(null)
    /** Mặt bằng vừa nạp ở phiên này (hiện ngay, không chờ tải lại hạng mục) */
    const [fresh, setFresh] = useState<Record<string, string>>({})
    const plans = useMemo(() => ({ ...plansOf(general?.tags), ...fresh }), [general?.tags, fresh])
    const floorList = useMemo(() => [...Object.keys(plans), ...floors.filter(f => !Object.keys(plans).some(p => fold(p) === fold(f)))], [plans, floors])
    const unpinned = useMemo(() => unpinnedRows(tasks), [tasks])
    const asked = useMemo(() => tasks.flatMap(t => asIssues(t)).find(i => i.id === issueId), [issueId]) // eslint-disable-line react-hooks/exhaustive-deps
    /** Tên tầng đúng như trong danh sách mặt bằng (lỗi có thể gõ "lầu 1", mặt bằng là "Lầu 1") */
    const floorNamed = (f?: string | null) => floorList.find(x => fold(x) === fold(f))
    const [floor, setFloor] = useState(() => floorNamed(asked?.floor) || Object.keys(plansOf(general?.tags))[0] || floors[0] || 'Tầng trệt')
    const planUrl = plans[floor]
    const [shown, setShown] = useState<{ url: string; src: string } | null>(null)
    const src = shown && shown.url === planUrl ? shown.src : null
    /** Số mặt bằng đã nằm sẵn trên máy (dùng được khi không có mạng) */
    const [saved, setSaved] = useState(0)

    const [queue, setQueue] = useState<PendingIssue[]>([])
    /** Lỗi vừa lưu, giữ tới khi danh sách hạng mục tải lại xong để số không bị nhảy trùng. */
    const [justSaved, setJustSaved] = useState<{ taskId: string; issue: SiteIssue }[]>([])
    const [gone, setGone] = useState<string[]>([])
    useEffect(() => {
        let alive = true
        const made = new Map<Blob, string>()   // ảnh còn nằm trên máy → link tạm để xem và in
        const link = (b: Blob, key: Blob = b) => { let u = made.get(key); if (!u) { u = URL.createObjectURL(b); made.set(key, u) } return u }
        const load = () => {
            void pendingIssues(projectId).then(l => { if (alive) setQueue(l.map(q => ({ ...q, issue: { ...q.issue, photos: q.blobs.map(b => link(b)) } }))) })
            void pendingPatches(projectId).then(l => { if (alive) setPatches(l.map(q => q.photo ? { ...q, patch: { ...q.patch, photoAfter: link(q.photo) } } : q)) })
        }
        load()
        const off = onQueueChange(load)
        return () => { alive = false; off(); made.forEach(u => URL.revokeObjectURL(u)) }
    }, [projectId])
    const rows = useMemo(() => markedRows(tasks, [...queue, ...justSaved.filter(j => !queue.some(q => q.issue.id === j.issue.id))])
        .map(r => ({ ...r, pending: queue.some(q => q.issue.id === r.issue.id) })).filter(r => !gone.includes(r.issue.id)), [tasks, queue, justSaved, gone])
    const colors = useMemo(() => teamColors(rows), [rows])
    const colorOf = (r: MarkedRow) => r.issue.status === 'RESOLVED' ? '#2E7D4F' : colors.get(fold(r.team)) || '#C8102E'
    const onFloor = rows.filter(r => fold(r.issue.floor) === fold(floor))

    const [msg, setMsg] = useState('')
    const [busy, setBusy] = useState('')
    useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(''), 6000); return () => clearTimeout(t) }, [msg])
    const [menu, setMenu] = useState(false)
    const [draft, setDraft] = useState<PlanMark | null>(null)
    const [editing, setEditing] = useState(false)
    const [sel, setSel] = useState<string | null>(() => asked?.mark ? asked.id : null)
    /** Lỗi đã chụp đang chờ chạm lên mặt bằng */
    const [placing, setPlacing] = useState<string | null>(() => asked && !asked.mark ? asked.id : null)
    const place = unpinned.find(r => r.issue.id === placing) || null
    const selected = rows.find(r => r.issue.id === sel) || null
    const [listOpen, setListOpen] = useState(!!startUnpinned)
    const [pdfOpen, setPdfOpen] = useState(false)
    const savedTeams = useRef<string[]>([])

    const close = () => { noticeNewDefects(projectId, savedTeams.current); savedTeams.current = []; onClose() }

    const ensureGeneral = async (): Promise<{ id: string; error?: string }> => {
        const known = general?.id || generalId.current
        if (known) return { id: known }
        const found = await supabase.from('construction_tasks').select('id').eq('project_id', projectId).contains('tags', [GENERAL_TAG]).limit(1)
        if (found.error) return { id: '', error: found.error.message }
        if (found.data?.[0]) return { id: (generalId.current = found.data[0].id as string) }
        const r = await supabase.from('construction_tasks').insert({ project_id: projectId, name: GENERAL_NAME, category: 'Phát sinh', subcontractor: null, status: 'TODO', progress: 0, budget: 0, spent: 0, days: 1,
            start_date: today, end_date: today, checklist: [], dependencies: [], issues: [], tags: [GENERAL_TAG], approved: false }).select('id').single()
        if (r.error || !r.data) return { id: '', error: r.error?.message || 'mất kết nối' }
        return { id: (generalId.current = r.data.id as string) }
    }

    // ── Nạp mặt bằng ──
    const [source, setSource] = useState<PlanSource | null>(null)
    const [thumbs, setThumbs] = useState<string[]>([])
    const [askReplace, setAskReplace] = useState(false)
    const fileRef = useRef<HTMLInputElement>(null)
    const savePlan = async (src: PlanSource, page: number) => {
        setBusy('Đang nạp mặt bằng…'); setMsg('')
        try {
            const blob = await src.blob(page)
            const url = await uploadFile(blob, 'project-media', `hang-muc/${projectId}/mat-bang-${Date.now()}.${blob.type.includes('webp') ? 'webp' : blob.type.includes('png') ? 'png' : 'jpg'}`)
            if (!url) throw new Error('Không tải lên được, kiểm tra mạng.')
            await keepPlan(url, blob)
            const g = await ensureGeneral()
            if (g.error) throw new Error(g.error)
            const cur = await supabase.from('construction_tasks').select('tags').eq('id', g.id).single()
            if (cur.error) throw new Error(cur.error.message)
            const { error } = await supabase.from('construction_tasks').update({ tags: withPlan(cur.data.tags as string[] | null, floor, url) }).eq('id', g.id)
            if (error) throw new Error(error.message)
            setFresh(f => ({ ...f, [floor]: url })); setSource(null); setThumbs([])
            void onRefreshTask(g.id)
        } catch (e) { setMsg('Chưa nạp được mặt bằng: ' + (e instanceof Error ? e.message : String(e))) }
        finally { setBusy('') }
    }
    useEffect(() => {
        if (!planUrl) return
        let alive = true
        planSrc(planUrl).then(s => { if (alive) setShown({ url: planUrl, src: s }) }, () => { if (alive) setMsg('Mặt bằng tầng này chưa lưu trên máy. Cần có mạng để tải lần đầu.') })
        return () => { alive = false }
    }, [planUrl])
    useEffect(() => { void cachePlans(Object.values(plans)).then(setSaved) }, [plans])
    const pickPlan = async (f?: File) => {
        if (!f) return
        if (!navigator.onLine) { setMsg('Nạp mặt bằng cần có mạng. Nạp sẵn trước khi ra công trình.'); return }
        setBusy('Đang đọc file…'); setMsg(''); setAskReplace(false)
        try {
            const src = await openPlanFile(f)
            if (src.pages === 1) { await savePlan(src, 0); return }
            setSource(src); setThumbs([])
            for (let i = 0; i < Math.min(src.pages, 40); i++) { const t = await src.thumb(i); setThumbs(a => [...a, t]) }
        } catch { setMsg('Không đọc được file này. Dùng PDF hoặc ảnh JPG, PNG.') }
        finally { setBusy('') }
    }

    // ── Khung bản vẽ: phóng to, kéo, khoanh ──
    const box = useRef<HTMLDivElement>(null)
    // Gắn khổ ảnh với đúng bản vẽ: ảnh có sẵn trong máy hiện ra tức thì, xoá khổ bằng effect sẽ xoá nhầm khổ vừa đọc.
    const [size, setSize] = useState<{ url: string; w: number; h: number; box: { x: number; y: number; w: number; h: number } } | null>(null)
    const img = size && size.url === planUrl ? size : null
    const [view, setView] = useState({ s: 1, x: 0, y: 0 })
    const viewRef = useRef(view); viewRef.current = view
    const ptrs = useRef(new Map<number, Pt>())
    const start = useRef<Pt | null>(null)
    const pinched = useRef(false)
    const [pencil, setPencil] = useState(false)
    const penDown = useRef(false)
    /** Vừa khung theo phần có nét vẽ (bỏ viền trắng quanh bản vẽ) để mặt bằng to nhất có thể; chừa hàng nút nổi phía trên. */
    const fit = useCallback((c: { x: number; y: number; w: number; h: number }) => {
        const b = box.current; if (!b) return
        const top = 60, s = Math.min(b.clientWidth / c.w, (b.clientHeight - top) / c.h) * 0.98
        const y = Math.max(top, (b.clientHeight - c.h * s) / 2)
        setView({ s, x: (b.clientWidth - c.w * s) / 2 - c.x * s, y: y - c.y * s })
    }, [])
    const firstPlan = useRef(true)
    useEffect(() => { if (firstPlan.current) { firstPlan.current = false; return } setDraft(null); setSel(null); setAskReplace(false) }, [planUrl])
    useEffect(() => { if (!img) return; const f = () => fit(img.box); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f) }, [img, fit])
    const local = (e: { clientX: number; clientY: number }): Pt => { const r = box.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
    const toImg = (p: Pt): Pt => ({ x: (p.x - viewRef.current.x) / viewRef.current.s, y: (p.y - viewRef.current.y) / viewRef.current.s })
    const zoomAt = (c: Pt, k: number, dx = 0, dy = 0) => setView(v => {
        const b = box.current, base = img && b ? Math.min(b.clientWidth / img.w, b.clientHeight / img.h) : v.s
        const s = Math.max(base * 0.6, Math.min(base * 14, v.s * k)), r = s / v.s
        return { s, x: c.x + dx - (c.x - v.x) * r, y: c.y + dy - (c.y - v.y) * r }
    })
    /** Đã dùng bút thì ngón tay chỉ kéo bản vẽ. */
    const panning = (e: React.PointerEvent) => pencil && e.pointerType === 'touch'
    const down = (e: React.PointerEvent) => {
        if (!img || editing || busy) return
        const pen = e.pointerType === 'pen'
        if (pen) {      // đặt bút xuống: bỏ hết điểm chạm của bàn tay đang tì
            setPencil(true); penDown.current = true; ptrs.current.clear()
        } else if (penDown.current) return
        box.current!.setPointerCapture(e.pointerId)
        const p = local(e); ptrs.current.set(e.pointerId, p)
        if (ptrs.current.size === 1) { pinched.current = false; start.current = p; setSel(null) }
        else { pinched.current = true; setDraft(null) }
    }
    const move = (e: React.PointerEvent) => {
        const prev = ptrs.current.get(e.pointerId); if (!prev || !img) return
        const p = local(e)
        if (ptrs.current.size === 2) {
            const other = [...ptrs.current.entries()].find(([id]) => id !== e.pointerId)![1]
            const d0 = Math.hypot(prev.x - other.x, prev.y - other.y) || 1, d1 = Math.hypot(p.x - other.x, p.y - other.y)
            zoomAt({ x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 }, d1 / d0, (p.x - prev.x) / 2, (p.y - prev.y) / 2)
        } else if (!pinched.current) {
            if (panning(e)) setView(v => ({ ...v, x: v.x + p.x - prev.x, y: v.y + p.y - prev.y }))
            else if (start.current) setDraft(markFromDrag(toImg(start.current), toImg(p), img, TAP / viewRef.current.s))
        }
        ptrs.current.set(e.pointerId, p)
    }
    const up = (e: React.PointerEvent) => {
        if (e.pointerType === 'pen') penDown.current = false
        if (!ptrs.current.delete(e.pointerId) || !img) return
        if (e.type === 'pointercancel') { setDraft(null); return }
        if (ptrs.current.size || pinched.current || panning(e) || !start.current) return
        const a = toImg(start.current), b = toImg(local(e))
        if (a.x < 0 || a.y < 0 || a.x > img.w || a.y > img.h) { setDraft(null); return }
        const m = markFromDrag(a, b, img, TAP / viewRef.current.s)
        setMsg('')
        if (place) { setDraft(m); void pinExisting(m) } else { setDraft(m); setEditing(true) }
    }

    // Mở phần ghi lỗi / xem lỗi làm khung bản vẽ nhỏ lại → kéo chỗ đang ghi vào giữa để vẫn nhìn thấy; đóng lại thì trả về chỗ cũ (trừ khi đã tự kéo)
    const moved = useRef<{ from: typeof view; to: typeof view } | null>(null)
    const focus = editing ? draft : selected?.issue.mark
    const focusKey = editing ? 'draft' : sel
    useEffect(() => {
        const b = box.current
        if (!focusKey) { const m = moved.current; moved.current = null; if (m && viewRef.current === m.to) setView(m.from); return }
        if (!focus || !img || !b) return
        const v = viewRef.current, x = v.x + focus.x * img.w * v.s, y = v.y + focus.y * img.h * v.s, pad = 56
        if (x < pad || y < pad || x > b.clientWidth - pad || y > b.clientHeight - pad) {
            // Đưa vào giữa nhưng không kéo quá mép bản vẽ, khỏi chừa mảng trống
            const c = img.box, hold = (n: number, lo: number, hi: number) => lo < hi ? Math.max(lo, Math.min(hi, n)) : n
            const to = {
                s: v.s,
                x: hold(v.x + b.clientWidth / 2 - x, b.clientWidth - (c.x + c.w) * v.s - 8, 8 - c.x * v.s),
                y: hold(v.y + b.clientHeight / 2 - y, b.clientHeight - (c.y + c.h) * v.s - 8, 60 - c.y * v.s),
            }
            moved.current = { from: moved.current && moved.current.to === v ? moved.current.from : v, to }; setView(to)
        }
    }, [focusKey]) // eslint-disable-line react-hooks/exhaustive-deps

    // ── Lưu lỗi ──
    const no = nextNo(rows.map(r => r.issue))
    const [last, setLast] = useState({ team: '', surface: '' })
    const save = async (v: { title: string; team: string; surface: string; due: string; photos: Blob[] }): Promise<string | null> => {
        const g = await ensureGeneral()
        if (g.error) return 'Không lưu được: ' + g.error
        const issue: SiteIssue = {
            id: `iss-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, code: acceptanceCode(no, today), title: v.title, status: 'OPEN', severity: 'LOW',
            createdAt: new Date().toISOString(), dueDate: v.due || null, team: v.team, floor, area: v.surface || null, createdBy: (authorName || '').trim() || null, mark: draft!,
        }
        const res = await saveIssue({ projectId, taskId: g.id, taskName: GENERAL_NAME, issue, blobs: v.photos })
        if (res.status === 'error') return 'Không lưu được: ' + res.error
        setJustSaved(l => [...l, { taskId: g.id, issue: { ...issue, photos: v.photos.map(b => URL.createObjectURL(b)) } }])
        if (res.status === 'sent') { savedTeams.current.push(v.team); void onRefreshTask(g.id) }
        else setMsg('Mất sóng, lỗi đã giữ trên máy và sẽ tự gửi.')
        setLast({ team: v.team, surface: v.surface }); setDraft(null); setEditing(false)
        return null
    }
    /** Ghim lỗi đã chụp: chỉ thêm vị trí, giữ nguyên mã, ảnh, đội, hạng mục. Xong thì trả về danh sách để ghim lỗi kế. */
    const pinExisting = async (m: PlanMark) => {
        const r = place!
        setBusy('Đang ghim…')
        const res = await patchIssueSafe({ projectId, taskId: r.task.id, issueId: r.issue.id, patch: { mark: { ...m, no }, floor } })
        if (res.status === 'error') { setMsg('Chưa ghim được: ' + res.error); setDraft(null); setBusy(''); return }
        if (res.status === 'sent') await onRefreshTask(r.task.id)
        setDraft(null); setPlacing(null); setBusy('')
        setMsg(`Đã ghim ${defectCode(r.issue)} thành số ${no}${res.status === 'queued' ? ', đã giữ trên máy, có mạng sẽ tự gửi' : ''}.`)
        if (!issueId && unpinned.length > 1) setListOpen(true)
    }
    const startPlace = (id: string) => {
        const f = floorNamed(unpinned.find(r => r.issue.id === id)?.issue.floor)
        if (f && plans[f]) setFloor(f)
        setPlacing(id); setSel(null); setListOpen(false); setMsg('')
    }
    const patch = async (r: MarkedRow, p: Partial<SiteIssue>, photo?: Blob) => {
        setBusy('Đang lưu…')
        const res = await patchIssueSafe({ projectId, taskId: r.taskId, issueId: r.issue.id, patch: p, photo })
        if (res.status === 'error') setMsg(res.error); else if (res.status === 'queued') setMsg('Đã giữ trên máy, có mạng sẽ tự gửi.'); else await onRefreshTask(r.taskId)
        setBusy('')
    }

    const [pdfTeam, setPdfTeam] = useState('')
    const [pdfDone, setPdfDone] = useState(false)
    const pdfRows = rows.filter(r => (pdfDone || r.issue.status !== 'RESOLVED') && (!pdfTeam || fold(r.team) === fold(pdfTeam)))
    const exportPdf = async () => {
        setBusy('Đang tạo tờ A3…'); setMsg('')
        try {
            const { buildAcceptanceSheet } = await import('./nghiemThuPdf')
            const label = pdfTeam || 'Tất cả các đội'
            const local = Object.fromEntries(await Promise.all(Object.entries(plans).map(async ([f, u]) => [f, await planSrc(u).catch(() => u)] as const)))
            const blob = await buildAcceptanceSheet({ projectName, label, today, author: authorName, rows: pdfRows, allRows: rows, plans: local })
            const r = await shareOrDownloadPdf(blob, 'Ghim ' + pdfFileName(projectName, label, today))
            if (r !== 'cancelled') setPdfOpen(false)
            if (r === 'downloaded') setMsg('Đã tải tờ A3 về máy.')
        } catch (e) { setMsg(e instanceof Error ? e.message : 'Không tạo được PDF.') }
        finally { setBusy('') }
    }

    const rowCls = 'w-full flex items-center gap-3 px-3 py-2.5 text-left border-b border-slate-100 active:bg-slate-50'
    const headCls = 'px-3 pt-3 pb-1.5 text-[13px] font-bold text-slate-600'
    /** 1 danh sách duy nhất: lỗi đã chụp chưa ghim (bấm để ghim) rồi tới lỗi đã ghim ở tầng này (bấm để nhảy tới chỗ). */
    const issueList = <>
        {unpinned.length > 0 && <div className={headCls}>Chưa ghim · {unpinned.length}</div>}
        {unpinned.map(({ issue: i, team }) => (
            <button key={i.id} disabled={!!busy} onClick={() => startPlace(i.id)} className={rowCls}>
                {beforePhotos(i)[0] ? <ThumbImg src={beforePhotos(i)[0]} className="w-14 h-14 rounded-lg object-cover shrink-0" /> : <span className="w-14 h-14 rounded-lg bg-slate-100 shrink-0" />}
                <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-slate-900 line-clamp-2">{i.title || 'Chưa mô tả'}</span><span className="block text-[13px] text-slate-600 truncate">{[defectCode(i), team === NO_TEAM ? '' : team, i.floor, i.area].filter(Boolean).join(' · ')}</span></span>
                <MapPin className="w-5 h-5 text-[#7A1216] shrink-0" />
            </button>))}
        {onFloor.length > 0 && <div className={headCls}>Đã ghim ở {floor} · {onFloor.length}</div>}
        {onFloor.map(r => { const ph = r.issue.photoAfter || beforePhotos(r.issue)[0]; return (
            <button key={r.issue.id} onClick={() => { setPlacing(null); setSel(r.issue.id); setListOpen(false); setMsg('') }} className={rowCls}>
                <span className="relative w-14 h-14 shrink-0 rounded-lg bg-slate-100 flex items-center justify-center">
                    {ph && <ThumbImg src={ph} className="w-full h-full rounded-lg object-cover" />}
                    <span className={`min-w-[26px] h-[26px] px-1 rounded-full border-2 border-white text-white text-[13px] font-bold flex items-center justify-center ${ph ? 'absolute top-0 left-0' : ''}`} style={{ background: colorOf(r) }}>{r.no}</span>
                </span>
                <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-slate-900 line-clamp-2">{r.issue.title || 'Chưa mô tả'}</span><span className="block text-[13px] text-slate-600 truncate">{r.team}{r.issue.status === 'RESOLVED' ? ' · đã đạt' : r.issue.photoAfter ? ' · chờ kiểm' : ''}</span></span>
            </button>) })}
    </>

    return (
        <div className="fixed inset-0 z-[70] bg-slate-100 flex flex-col" role="dialog" aria-label="Ghim lỗi">
            <input ref={fileRef} type="file" accept="image/*,application/pdf" hidden onChange={e => { void pickPlan(e.target.files?.[0]); e.target.value = '' }} />
            {menu && <div className="fixed inset-0 z-[4]" onClick={() => { setMenu(false); setAskReplace(false) }} />}
            {!editing && <div className="absolute z-[5] right-2 top-[max(env(safe-area-inset-top),8px)] flex gap-2">
                <button onClick={() => { setMenu(v => !v); setAskReplace(false) }} aria-expanded={menu} disabled={!!busy} className={`${FLOAT} px-3.5 text-sm font-bold flex items-center gap-1.5 disabled:opacity-50`}>Tuỳ chọn<ChevronDown className="w-4 h-4" /></button>
                <button onClick={close} aria-label="Đóng" className={`${FLOAT} w-11 flex items-center justify-center`}><X className="w-6 h-6" /></button>
                {menu && <div className="absolute right-0 top-[52px] w-60 bg-white border border-slate-300 rounded-xl overflow-hidden">
                    <button disabled={!rows.length} onClick={() => { setMenu(false); setMsg(''); setPdfOpen(true) }} className={MENU}><FileDown className="w-5 h-5 shrink-0" />Xuất A3</button>
                    {planUrl && <button onClick={() => { setMenu(false); if (img) fit(img.box) }} className={MENU}><Maximize className="w-5 h-5 shrink-0" />Xem cả bản vẽ</button>}
                    {planUrl && <button onClick={() => { if (onFloor.length && !askReplace) setAskReplace(true); else { setMenu(false); fileRef.current?.click() } }} className={MENU}><Upload className="w-5 h-5 shrink-0" />{askReplace ? 'Khác khổ thì ghim sẽ lệch. Bấm lần nữa để đổi' : 'Đổi mặt bằng'}</button>}
                    {Object.keys(plans).length > 0 && <p className="px-3.5 py-2.5 text-[13px] text-slate-600 bg-slate-50">{saved >= Object.keys(plans).length ? `Đã lưu ${saved} mặt bằng trên máy, dùng được khi mất mạng` : `Mới lưu ${saved}/${Object.keys(plans).length} mặt bằng trên máy`}</p>}
                </div>}
            </div>}
            <div className="flex-1 min-h-0 flex flex-col md:landscape:flex-row">
            <div className="relative flex-1 min-h-0 min-w-0 flex flex-col">
            <label className="absolute z-[3] left-2 top-[max(env(safe-area-inset-top),8px)]">
                <span className="sr-only">Chọn tầng</span>
                <select value={floor} disabled={!!busy || editing} onChange={e => { setFloor(e.target.value); setMsg('') }} className={`${FLOAT} appearance-none pl-3.5 pr-9 text-base font-bold max-w-[46vw] disabled:opacity-100`}>
                    {floorList.map(f => { const n = rows.filter(r => fold(r.issue.floor) === fold(f) && r.issue.status !== 'RESOLVED').length; return <option key={f} value={f}>{f}{n ? ` · ${n} lỗi` : plans[f] ? '' : ' (chưa có mặt bằng)'}</option> })}
                </select>
                <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            </label>
            {!planUrl ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
                    <p className="text-slate-700">{floor} chưa có mặt bằng.</p>
                    <button onClick={() => fileRef.current?.click()} disabled={!!busy} className="px-5 py-4 rounded-2xl bg-[#7A1216] text-white font-bold flex items-center gap-2 disabled:opacity-50"><Upload className="w-5 h-5" />Nạp mặt bằng (PDF hoặc ảnh)</button>
                </div>
            ) : (
                <div ref={box} data-testid="plan" className="flex-1 min-h-0 min-w-0 relative overflow-hidden select-none" style={{ touchAction: 'none', WebkitTouchCallout: 'none' }}
                    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={e => zoomAt(local(e), e.deltaY < 0 ? 1.15 : 1 / 1.15)}>
                    <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.s})`, width: img?.w, height: img?.h, visibility: img ? 'visible' : 'hidden' }}>
                        {src && <img key={planUrl} src={src} alt={`Mặt bằng ${floor}`} draggable={false} className="max-w-none block bg-white"
                            crossOrigin="anonymous" onLoad={e => {
                                const el = e.currentTarget, w = el.naturalWidth, h = el.naturalHeight
                                let c = { x: 0, y: 0, w, h }
                                try { c = contentBox(el, onFloor.map(r => r.issue.mark)) } catch { /* không đọc được điểm ảnh thì dùng cả tấm */ }
                                setSize({ url: planUrl, w, h, box: c }); fit(c)
                            }} onError={() => setMsg('Không tải được mặt bằng, kiểm tra mạng.')} />}
                        {img && <svg className="absolute inset-0 pointer-events-none" width={img.w} height={img.h}>
                            {onFloor.map(r => <ellipse key={r.issue.id} cx={r.issue.mark.x * img.w} cy={r.issue.mark.y * img.h} rx={r.issue.mark.rx * img.w} ry={r.issue.mark.ry * img.h}
                                fill={colorOf(r)} fillOpacity={r.issue.id === sel ? 0.25 : 0.08} stroke={colorOf(r)} strokeWidth={(r.issue.id === sel ? 4 : 2.5) / view.s} />)}
                            {draft && <ellipse cx={draft.x * img.w} cy={draft.y * img.h} rx={draft.rx * img.w} ry={draft.ry * img.h} fill="#C8102E" fillOpacity={0.12} stroke="#C8102E" strokeWidth={3 / view.s} strokeDasharray={`${7 / view.s} ${4 / view.s}`} />}
                        </svg>}
                    </div>
                    {!img && !msg && <Loader2 className="absolute inset-0 m-auto w-7 h-7 animate-spin text-slate-400" />}
                    {img && onFloor.map(r => (
                        <button key={r.issue.id} aria-label={`Lỗi số ${r.no}`} onPointerDown={e => e.stopPropagation()} onClick={() => { setSel(r.issue.id); setMsg('') }}
                            className="absolute -translate-x-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center"
                            style={{ left: view.x + (r.issue.mark.x + r.issue.mark.rx * 0.71) * img.w * view.s, top: view.y + (r.issue.mark.y - r.issue.mark.ry * 0.71) * img.h * view.s }}>
                            <span className="min-w-[28px] h-7 px-1.5 rounded-full border-2 border-white text-white text-[13px] font-bold flex items-center justify-center" style={{ background: colorOf(r) }}>{r.no}</span>
                        </button>
                    ))}
                </div>
            )}
            <div className="absolute z-[3] left-2 right-2 bottom-2 flex flex-col items-end gap-2 pointer-events-none">
                {(msg || busy) && <div role="status" className="self-center max-w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-900 text-white flex items-center gap-2">{busy && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}{busy || msg}</div>}
                {place ? (
                    <div className="pointer-events-auto w-full max-w-md self-center px-2.5 py-2 rounded-xl bg-[#7A1216] text-white flex items-center gap-3">
                        {beforePhotos(place.issue)[0] && <ThumbImg src={beforePhotos(place.issue)[0]} className="w-11 h-11 rounded-lg object-cover shrink-0" />}
                        <div className="flex-1 min-w-0"><div className="text-sm font-bold truncate">{planUrl ? 'Chạm chỗ lỗi trên mặt bằng' : 'Nạp mặt bằng rồi chạm chỗ lỗi'}</div><div className="text-[13px] truncate">{defectCode(place.issue)} · {place.issue.title || 'Chưa mô tả'}</div></div>
                        <button onClick={() => { setPlacing(null); setDraft(null) }} disabled={!!busy} className="min-h-[44px] px-3 rounded-lg border border-white/60 text-sm font-bold">Thôi</button>
                    </div>
                ) : !editing && !selected && <>
                    {planUrl && !onFloor.length && !msg && !busy && <p className="self-center px-3 py-2 rounded-xl bg-white border border-slate-300 text-sm text-slate-700">Chạm hoặc khoanh chỗ lỗi. 2 ngón để phóng to, kéo.</p>}
                    {(unpinned.length > 0 || onFloor.length > 0) && <button onClick={() => setListOpen(true)} className={`${FLOAT} pointer-events-auto md:landscape:hidden mb-[env(safe-area-inset-bottom)] px-3.5 text-sm font-bold flex items-center gap-2`}><List className="w-5 h-5" />Danh sách{unpinned.length ? <span className="min-w-[22px] h-[22px] px-1 rounded-full bg-[#7A1216] text-white text-[12px] flex items-center justify-center" aria-label={`${unpinned.length} chưa ghim`}>{unpinned.length}</span> : null}</button>}
                </>}
            </div>
            </div>

            {!editing && !selected && (
                <div className={`hidden md:landscape:block bg-white border-slate-200 overflow-y-auto pb-3 ${SIDE} md:landscape:pt-[60px]`}>
                    {unpinned.length || onFloor.length ? issueList : <p className="p-3 text-sm text-slate-600">Chưa có lỗi nào.</p>}
                </div>
            )}

            {editing && draft && <NoteForm no={no} teams={teams} init={last} due={plusDays(today, DUE_DAYS.LOW)} onSave={save} onCancel={() => { setDraft(null); setEditing(false) }} />}

            {selected && !editing && (
                <div className={`bg-white border-t border-slate-200 p-3 pb-[max(env(safe-area-inset-bottom),12px)] space-y-3 max-h-[50vh] overflow-y-auto ${SIDE} md:landscape:pt-[64px]`}>
                    <div className="flex gap-3">
                        {(selected.issue.photoAfter || beforePhotos(selected.issue)[0]) && <a href={selected.issue.photoAfter || beforePhotos(selected.issue)[0]} target="_blank" rel="noreferrer"><img src={selected.issue.photoAfter || beforePhotos(selected.issue)[0]} alt="Ảnh lỗi" className="w-20 h-20 rounded-lg object-cover" /></a>}
                        <div className="flex-1 min-w-0">
                            <div className="font-bold text-slate-900">{selected.no}. {selected.issue.title || 'Chưa mô tả'}</div>
                            <div className="text-sm text-slate-600">{[selected.team, selected.issue.area, selected.issue.dueDate && `hạn ${selected.issue.dueDate.slice(8, 10)}/${selected.issue.dueDate.slice(5, 7)}`].filter(Boolean).join(' · ')}</div>
                            <div className="text-[13px] font-semibold text-slate-700">{defectCode(selected.issue)} · {selected.pending ? 'Chờ gửi (mất sóng)' : selected.issue.status === 'RESOLVED' ? 'Đã đạt' : selected.issue.photoAfter ? 'Đội báo xong, chờ kiểm' : 'Chưa sửa'}</div>
                        </div>
                        <button onClick={() => setSel(null)} aria-label="Đóng lỗi" className="w-11 h-11 rounded-full bg-slate-100 flex items-center justify-center shrink-0"><X className="w-5 h-5" /></button>
                    </div>
                    {!selected.pending && <div className="flex flex-wrap gap-2">
                        {selected.issue.status !== 'RESOLVED' && <>
                            <label className="flex-1 md:landscape:basis-full min-h-[48px] rounded-xl border border-slate-300 text-sm font-bold text-slate-800 flex items-center justify-center gap-2 cursor-pointer"><Camera className="w-4 h-4" />Ảnh đã sửa
                                <input type="file" accept="image/*" capture="environment" hidden onChange={async e => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; const r = selected; try { await patch(r, { status: 'FIXING' }, await compressImageToBlob(f, 1600, 0.82)) } catch { setMsg('Không đọc được ảnh, chụp lại giúp.') } }} /></label>
                            <button disabled={!canResolve(selected.issue) || !!busy} onClick={() => patch(selected, { status: 'RESOLVED' })} className="flex-1 min-h-[48px] rounded-xl bg-emerald-700 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-40"><CheckCircle2 className="w-4 h-4" />Đạt</button>
                        </>}
                        {!bornPinned(selected.issue) ? <button disabled={!!busy} onClick={async () => { const r = selected; setSel(null); await patch(r, { mark: null }) }} className="min-h-[48px] px-3.5 rounded-xl border border-slate-300 text-slate-700 text-sm font-bold flex items-center gap-1.5"><MapPinOff className="w-4 h-4" />Gỡ ghim</button>
                        : <DeleteButton key={selected.issue.id} disabled={!!busy} onDelete={async () => { if (!navigator.onLine) { setMsg('Xoá lỗi cần có mạng.'); return } const r = selected; setBusy('Đang xoá…'); const err = await removeIssue(r.taskId, r.issue.id); setBusy(''); if (err) { setMsg(err); return } setGone(g => [...g, r.issue.id]); setSel(null); void onRefreshTask(r.taskId) }} />}
                    </div>}
                    {!selected.pending && selected.issue.status !== 'RESOLVED' && !canResolve(selected.issue) && <p className="text-[13px] text-slate-600">Cần ảnh đã sửa mới bấm Đạt được.</p>}
                </div>
            )}

            </div>

            {source && <div className="absolute inset-0 z-10 bg-white flex flex-col">
                <div className="p-3 border-b border-slate-200 flex items-center"><b className="flex-1 text-slate-900">Trang nào là {floor}?</b><button onClick={() => { setSource(null); setThumbs([]) }} aria-label="Huỷ chọn trang" className="w-11 h-11 rounded-full bg-slate-100 flex items-center justify-center"><X className="w-5 h-5" /></button></div>
                {(msg || busy) && <p role="status" className="px-3 py-2 text-sm text-slate-700">{busy || msg}</p>}
                <div className="flex-1 overflow-y-auto p-3 grid grid-cols-2 sm:grid-cols-4 gap-3 content-start">{thumbs.map((t, i) => <button key={i} disabled={!!busy && thumbs.length >= Math.min(source.pages, 40)} onClick={() => savePlan(source, i)} className="border border-slate-300 rounded-lg overflow-hidden"><img src={t} alt="" className="w-full" /><span className="block py-2 text-sm text-slate-700">Trang {i + 1}</span></button>)}</div>
            </div>}

            {listOpen && <div className="absolute inset-0 z-10 bg-white flex flex-col md:landscape:hidden">
                <div className="p-3 border-b border-slate-200 flex items-center"><b className="flex-1 text-slate-900">Danh sách lỗi</b><button onClick={() => setListOpen(false)} aria-label="Đóng danh sách" className="w-11 h-11 rounded-full bg-slate-100 flex items-center justify-center"><X className="w-5 h-5" /></button></div>
                {msg && <p role="status" className="px-3 py-2 text-sm bg-amber-50 text-amber-900">{msg}</p>}
                <div className="flex-1 overflow-y-auto">{issueList}</div>
            </div>}

            {pdfOpen && <div className="absolute inset-0 z-10 bg-black/50 flex items-end sm:items-center justify-center" onClick={() => !busy && setPdfOpen(false)}>
                <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl p-4 pb-[max(env(safe-area-inset-bottom),16px)] space-y-3" onClick={e => e.stopPropagation()}>
                    <div className="font-bold text-slate-900">Xuất tờ A3 cho đội nào?</div>
                    <Pick label="Đội" value={pdfTeam} onChange={setPdfTeam} options={[...new Set(rows.map(r => r.team))]} empty="Tất cả các đội" />
                    <label className="flex items-center gap-2 min-h-[44px] text-sm text-slate-800"><input type="checkbox" className="w-5 h-5" checked={pdfDone} onChange={e => setPdfDone(e.target.checked)} />In cả lỗi đã đạt</label>
                    {msg && <p className="text-sm text-rose-700">{msg}</p>}
                    <button onClick={exportPdf} disabled={!pdfRows.length || !!busy} className="w-full min-h-[52px] rounded-xl bg-[#7A1216] text-white font-bold flex items-center justify-center gap-2 disabled:opacity-40">{busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileDown className="w-5 h-5" />}{busy || `Xuất ${pdfRows.length} lỗi, ${sheetPages(pdfRows, plans, ROWS_PER_SHEET).length + photoSheets(pdfRows, plans).length} tờ`}</button>
                </div>
            </div>}
        </div>
    )
}

const DeleteButton = ({ onDelete, disabled }: { onDelete: () => void; disabled: boolean }) => {
    const [ask, setAsk] = useState(false)
    return <button disabled={disabled} onClick={() => ask ? onDelete() : setAsk(true)} className={`min-h-[48px] px-3.5 rounded-xl border text-sm font-bold flex items-center gap-1.5 ${ask ? 'bg-rose-700 border-rose-700 text-white' : 'border-slate-300 text-rose-700'}`} aria-label={ask ? 'Xác nhận xoá lỗi' : 'Xoá lỗi'}><Trash2 className="w-4 h-4" />{ask ? 'Xoá hẳn?' : ''}</button>
}

/** Ô xổ xuống chọn 1 giá trị (dùng bảng chọn của máy). */
const Pick = ({ label, value, options, empty, onChange }: { label: string; value: string; options: string[]; empty: string; onChange: (v: string) => void }) => {
    const all = !value || options.some(o => fold(o) === fold(value)) ? options : [value, ...options]
    return <label className="relative block"><span className="sr-only">{label}</span>
        <select value={all.find(o => fold(o) === fold(value)) || ''} onChange={e => onChange(e.target.value)} className={`w-full min-h-[48px] appearance-none rounded-xl border border-slate-300 bg-white pl-3 pr-8 text-base truncate ${value ? 'text-slate-900 font-semibold' : 'text-slate-600'}`}>
            <option value="">{empty}</option>{all.map(o => <option key={o} value={o}>{o}</option>)}
        </select><ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-slate-600" /></label>
}

interface FormProps { no: number; teams: string[]; init: { team: string; surface: string }; due: string; onCancel: () => void; onSave: (v: { title: string; team: string; surface: string; due: string; photos: Blob[] }) => Promise<string | null> }
const NoteForm = ({ no, teams, init, due: due0, onCancel, onSave }: FormProps) => {
    const [title, setTitle] = useState('')
    const [team, setTeam] = useState(init.team)
    const [surface, setSurface] = useState(init.surface)
    const [due, setDue] = useState(due0)
    const [photos, setPhotos] = useState<{ blob: Blob; url: string }[]>([])
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState('')
    const area = useRef<HTMLTextAreaElement>(null)
    const urls = useRef<string[]>([])
    // Bảng này hiện ra ngay dưới tay vừa nhấc: bỏ qua cú chạm rớt lại trong 0,4 giây đầu, không thì tự chọn nhầm chữ
    const openedAt = useRef(0)
    useEffect(() => { openedAt.current = performance.now() }, [])
    useEffect(() => () => urls.current.forEach(u => URL.revokeObjectURL(u)), [])
    const add = async (files: FileList | null) => {
        setBusy(true)
        for (const f of Array.from(files || []).slice(0, 3 - photos.length)) {
            try { const blob = await compressImageToBlob(f, 1600, 0.82); const url = URL.createObjectURL(blob); urls.current.push(url); setPhotos(p => [...p, { blob, url }]) } catch { setErr('Không đọc được ảnh, chụp lại giúp.') }
        }
        setBusy(false)
    }
    const submit = async () => {
        if (!title.trim()) { setErr('Ghi lỗi gì: chạm chữ có sẵn, gõ hoặc bấm Nói.'); return }
        if (!team.trim()) { setErr('Chọn đội sửa.'); return }
        setBusy(true); setErr('')
        const e = await onSave({ title: title.trim(), team: team.trim(), surface, due, photos: photos.map(p => p.blob) })
        if (e) { setErr(e); setBusy(false) }
    }
    return (
        <div className={`bg-white border-t border-slate-200 p-3 pb-[max(env(safe-area-inset-bottom),12px)] space-y-3 max-h-[62vh] overflow-y-auto ${SIDE}`}
            onClickCapture={e => { if (performance.now() - openedAt.current < 400) { e.preventDefault(); e.stopPropagation() } }}>
            <div className="flex items-center gap-2"><span className="min-w-[32px] h-8 px-2 rounded-full bg-[#C8102E] text-white font-bold flex items-center justify-center">{no}</span><b className="flex-1 text-slate-900">Lỗi gì?</b><VoiceButton onText={t => setTitle(c => appendSpoken(c, t))} onFallback={() => area.current?.focus()} /></div>
            <textarea ref={area} rows={2} value={title} onChange={e => { setTitle(e.target.value); setErr('') }} placeholder="VD: Loang màu, sơn lại cả mảng" className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-base text-slate-900" />
            <div className="grid grid-cols-2 md:landscape:grid-cols-1 gap-2">
                <Pick label="Đội sửa" value={team} onChange={v => { setTeam(v); setErr('') }} options={teams} empty="Chọn đội sửa" />
                <Pick label="Vị trí" value={surface} onChange={setSurface} options={SURFACES} empty="Vị trí: sàn, tường…" />
                <Pick label="Lỗi hay gặp" value="" onChange={v => { if (v) setTitle(c => appendSpoken(c, v)); setErr('') }} options={PHRASES} empty="Thêm lỗi hay gặp" />
                {/* iPhone viết ngày dài "ngày 29 thg 12, 2026" tràn ô → tự ghi 29/12, ô chọn ngày của máy nằm trong suốt phía trên */}
                <label className="relative min-h-[48px] rounded-xl border border-slate-300 text-base text-slate-900 flex items-center pl-3 pr-8 focus-within:ring-2 focus-within:ring-slate-900">{due ? `Hạn ${due.slice(8, 10)}/${due.slice(5, 7)}` : <span className="text-slate-600">Hạn sửa</span>}
                    <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-slate-600" />
                    <input type="date" aria-label="Hạn sửa" value={due} onChange={e => setDue(e.target.value)} onClick={e => { try { e.currentTarget.showPicker() } catch { /* máy tự mở */ } }} className="absolute inset-0 w-full h-full opacity-0 appearance-none" /></label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <label className="min-h-[48px] flex-1 justify-center px-4 rounded-xl border border-slate-300 text-sm font-bold text-slate-800 flex items-center gap-2 cursor-pointer"><Camera className="w-5 h-5" />Chụp ảnh<input type="file" accept="image/*" capture="environment" hidden onChange={e => { void add(e.target.files); e.target.value = '' }} /></label>
                {photos.map(p => <button key={p.url} aria-label="Bỏ ảnh" onClick={() => setPhotos(l => l.filter(x => x.url !== p.url))} className="relative shrink-0"><img src={p.url} alt="" className="w-12 h-12 rounded-lg object-cover" /><X className="absolute -top-1 -right-1 w-4 h-4 bg-slate-900 text-white rounded-full" /></button>)}
            </div>
            {err && <p role="alert" className="text-sm text-rose-700">{err}</p>}
            <div className="sticky bottom-0 bg-white pt-2 flex gap-2"><button onClick={onCancel} disabled={busy} className="px-5 min-h-[52px] rounded-xl border border-slate-300 font-bold text-slate-700">Huỷ</button><button onClick={submit} disabled={busy} className="flex-1 min-h-[52px] rounded-xl bg-[#7A1216] text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">{busy && <Loader2 className="w-5 h-5 animate-spin" />}Lưu lỗi {no}</button></div>
        </div>
    )
}
