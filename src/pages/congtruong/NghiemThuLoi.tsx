import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Camera, CheckCircle2, Circle, FileDown, Hand, List, Loader2, Trash2, Upload, X } from 'lucide-react'
import { supabase } from '../../services/supabase'
import type { SupabaseTask } from '../../hooks/useSiteData'
import { compressImageToBlob } from '../../utils/imageCompress'
import { uploadFile } from '../../utils/uploadUtils'
import { DUE_DAYS, GENERAL_NAME, GENERAL_TAG, beforePhotos, canResolve, fold, isGeneralTask, todayLocal, type SiteIssue } from './hangMucLogic'
import { ROWS_PER_SHEET, acceptanceCode, markFromDrag, markedRows, nextNo, photoSheets, plansOf, sheetPages, teamColors, withPlan, type MarkedRow, type PlanMark } from './nghiemThuLogic'
import { noticeNewDefects, onQueueChange, patchIssue, pendingIssues, removeIssue, saveIssue, type PendingIssue } from './issueStore'
import { pdfFileName, shareOrDownloadPdf } from './defectPdf'
import { openPlanFile, type PlanSource } from './planImage'
import { uploadIssuePhoto } from './loiUpload'
import { ThumbImg } from './Thumb'
import { VoiceButton } from './VoiceInput'
import { appendSpoken } from './voiceText'

/**
 * NOTE LỖI NGHIỆM THU: mở mặt bằng tầng → khoanh chỗ lỗi → số tự nhảy → ghi lỗi, chọn đội → xuất tờ A3 giao đội.
 * 1 ngón khoanh (hoặc kéo bản vẽ khi bật "Di chuyển"), 2 ngón phóng to / kéo ở cả 2 chế độ.
 * iPad: có Apple Pencil thì bút luôn khoanh, ngón tay luôn kéo (tì tay lên màn không ra vòng khoanh nhầm).
 * Màn ngang từ cỡ iPad mini: bản vẽ bên trái, cột phải là danh sách / phần ghi lỗi.
 */
interface Props {
    projectId: string; projectName: string; authorName?: string
    tasks: SupabaseTask[]; teams: string[]; floors: string[]
    onRefreshTask: (id: string) => Promise<void> | void
    onClose: () => void
}
type Pt = { x: number; y: number }
const PHRASES = ['Bộp', 'Nứt', 'Không phẳng', 'Loang màu', 'Hở ron', 'Trầy xước', 'Thấm', 'Cửa kẹt', 'Thiếu chi tiết', 'Chưa vệ sinh']
const SURFACES = ['Sàn', 'Tường', 'Trần', 'Cửa', 'Tủ', 'Thiết bị']
const TAP = 24 // bán kính vòng tròn mặc định, px màn hình

/** Khung dưới (dọc) ↔ cột phải (ngang, từ iPad mini trở lên) */
const SIDE = 'md:landscape:w-[384px] md:landscape:shrink-0 md:landscape:h-full md:landscape:max-h-none md:landscape:border-t-0 md:landscape:border-l'

const plusDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return todayLocal(d) }
const chip = (on: boolean) => `shrink-0 px-3.5 min-h-[44px] rounded-full text-sm border ${on ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-300 text-slate-700'}`

export const NghiemThuLoi = ({ projectId, projectName, authorName, tasks, teams, floors, onRefreshTask, onClose }: Props) => {
    const today = todayLocal()
    const general = tasks.find(isGeneralTask)
    const generalId = useRef<string | null>(null)
    /** Mặt bằng vừa nạp ở phiên này (hiện ngay, không chờ tải lại hạng mục) */
    const [fresh, setFresh] = useState<Record<string, string>>({})
    const plans = useMemo(() => ({ ...plansOf(general?.tags), ...fresh }), [general?.tags, fresh])
    const floorList = useMemo(() => [...Object.keys(plans), ...floors.filter(f => !Object.keys(plans).some(p => fold(p) === fold(f)))], [plans, floors])
    const [floor, setFloor] = useState(() => Object.keys(plansOf(general?.tags))[0] || floors[0] || 'Tầng trệt')
    const planUrl = plans[floor]

    const [queue, setQueue] = useState<PendingIssue[]>([])
    /** Lỗi vừa lưu, giữ tới khi danh sách hạng mục tải lại xong để số không bị nhảy trùng. */
    const [justSaved, setJustSaved] = useState<{ taskId: string; issue: SiteIssue }[]>([])
    const [gone, setGone] = useState<string[]>([])
    useEffect(() => {
        let alive = true
        const load = () => { void pendingIssues(projectId).then(l => { if (alive) setQueue(l) }) }
        load()
        const off = onQueueChange(load)
        return () => { alive = false; off() }
    }, [projectId])
    const rows = useMemo(() => markedRows(tasks, [...queue, ...justSaved.filter(j => !queue.some(q => q.issue.id === j.issue.id))])
        .map(r => ({ ...r, pending: queue.some(q => q.issue.id === r.issue.id) })).filter(r => !gone.includes(r.issue.id)), [tasks, queue, justSaved, gone])
    const colors = useMemo(() => teamColors(rows), [rows])
    const colorOf = (r: MarkedRow) => r.issue.status === 'RESOLVED' ? '#2E7D4F' : colors.get(fold(r.team)) || '#C8102E'
    const onFloor = rows.filter(r => fold(r.issue.floor) === fold(floor))

    const [msg, setMsg] = useState('')
    const [busy, setBusy] = useState('')
    const [draft, setDraft] = useState<PlanMark | null>(null)
    const [editing, setEditing] = useState(false)
    const [sel, setSel] = useState<string | null>(null)
    const selected = rows.find(r => r.issue.id === sel) || null
    const [listOpen, setListOpen] = useState(false)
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
    const pickPlan = async (f?: File) => {
        if (!f) return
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
    const [size, setSize] = useState<{ url: string; w: number; h: number } | null>(null)
    const img = size && size.url === planUrl ? size : null
    const [view, setView] = useState({ s: 1, x: 0, y: 0 })
    const viewRef = useRef(view); viewRef.current = view
    const [tool, setTool] = useState<'draw' | 'move'>('draw')
    const ptrs = useRef(new Map<number, Pt>())
    const start = useRef<Pt | null>(null)
    const pinched = useRef(false)
    const [pencil, setPencil] = useState(false)
    const penDown = useRef(false)
    const fit = useCallback((size: { w: number; h: number }) => {
        const b = box.current; if (!b) return
        const s = Math.min(b.clientWidth / size.w, b.clientHeight / size.h) * 0.96
        setView({ s, x: (b.clientWidth - size.w * s) / 2, y: (b.clientHeight - size.h * s) / 2 })
    }, [])
    useEffect(() => { setDraft(null); setSel(null); setAskReplace(false) }, [planUrl])
    useEffect(() => { if (!img) return; const f = () => fit(img); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f) }, [img, fit])
    const local = (e: { clientX: number; clientY: number }): Pt => { const r = box.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
    const toImg = (p: Pt): Pt => ({ x: (p.x - viewRef.current.x) / viewRef.current.s, y: (p.y - viewRef.current.y) / viewRef.current.s })
    const zoomAt = (c: Pt, k: number, dx = 0, dy = 0) => setView(v => {
        const b = box.current, base = img && b ? Math.min(b.clientWidth / img.w, b.clientHeight / img.h) : v.s
        const s = Math.max(base * 0.6, Math.min(base * 14, v.s * k)), r = s / v.s
        return { s, x: c.x + dx - (c.x - v.x) * r, y: c.y + dy - (c.y - v.y) * r }
    })
    /** Đã dùng bút thì ngón tay chỉ kéo bản vẽ. */
    const panning = (e: React.PointerEvent) => e.pointerType === 'pen' ? false : tool === 'move' || (pencil && e.pointerType === 'touch')
    const down = (e: React.PointerEvent) => {
        if (!img || editing) return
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
        setDraft(markFromDrag(a, b, img, TAP / viewRef.current.s)); setEditing(true); setMsg('')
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
            const to = { s: v.s, x: v.x + b.clientWidth / 2 - x, y: v.y + b.clientHeight / 2 - y }
            moved.current = { from: moved.current && moved.current.to === v ? moved.current.from : v, to }; setView(to)
        }
    }, [focusKey]) // eslint-disable-line react-hooks/exhaustive-deps

    // ── Lưu lỗi ──
    const no = nextNo(rows.map(r => r.issue.code))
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
    const patch = async (r: MarkedRow, p: Partial<SiteIssue>) => {
        setBusy('Đang lưu…')
        const err = await patchIssue(r.taskId, r.issue.id, p)
        if (err) setMsg(err); else await onRefreshTask(r.taskId)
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
            const blob = await buildAcceptanceSheet({ projectName, label, today, author: authorName, rows: pdfRows, allRows: rows, plans })
            const r = await shareOrDownloadPdf(blob, 'Nghiem thu ' + pdfFileName(projectName, label, today))
            if (r !== 'cancelled') setPdfOpen(false)
            if (r === 'downloaded') setMsg('Đã tải tờ A3 về máy.')
        } catch (e) { setMsg(e instanceof Error ? e.message : 'Không tạo được PDF.') }
        finally { setBusy('') }
    }

    /** Danh sách kiểu Pin Map: hình gắn số, bấm vào là nhảy tới đúng chỗ trên bản vẽ. */
    const issueList = onFloor.length ? onFloor.map(r => { const ph = r.issue.photoAfter || beforePhotos(r.issue)[0]; return (
        <button key={r.issue.id} onClick={() => { setSel(r.issue.id); setListOpen(false); setMsg('') }} className="w-full flex items-center gap-3 px-3 py-2.5 text-left border-b border-slate-100 active:bg-slate-50">
            <span className="relative w-14 h-14 shrink-0 rounded-lg bg-slate-100 flex items-center justify-center">
                {ph && <ThumbImg src={ph} className="w-full h-full rounded-lg object-cover" />}
                <span className={`min-w-[26px] h-[26px] px-1 rounded-full border-2 border-white text-white text-[13px] font-bold flex items-center justify-center ${ph ? 'absolute top-0 left-0' : ''}`} style={{ background: colorOf(r) }}>{r.no}</span>
            </span>
            <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-slate-900 line-clamp-2">{r.issue.title}</span><span className="block text-[13px] text-slate-600 truncate">{r.team}{r.issue.status === 'RESOLVED' ? ' · đã đạt' : r.issue.photoAfter ? ' · chờ kiểm' : ''}</span></span>
        </button>) }) : <p className="p-4 text-sm text-slate-600">Khoanh chỗ lỗi trên bản vẽ. Dùng Apple Pencil thì bút khoanh, ngón tay kéo bản vẽ.</p>

    return (
        <div className="fixed inset-0 z-[70] bg-slate-100 flex flex-col" role="dialog" aria-label="Note lỗi nghiệm thu">
            <div className="bg-white border-b border-slate-200 px-3 pt-[max(env(safe-area-inset-top),8px)] pb-2 space-y-2">
                <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0"><div className="font-bold text-slate-900 truncate">Note lỗi nghiệm thu</div><div className="text-[12px] text-slate-500 truncate">{projectName}</div></div>
                    <button onClick={() => { setMsg(''); setPdfOpen(true) }} disabled={!rows.length || !!busy} className="px-3 min-h-[44px] rounded-xl bg-[#7A1216] text-white text-sm font-bold flex items-center gap-1.5 disabled:opacity-40"><FileDown className="w-4 h-4" />Xuất A3</button>
                    <button onClick={close} aria-label="Đóng" className="w-11 h-11 rounded-full bg-slate-100 text-slate-700 flex items-center justify-center"><X className="w-6 h-6" /></button>
                </div>
                <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                    {floorList.map(f => { const n = rows.filter(r => fold(r.issue.floor) === fold(f) && r.issue.status !== 'RESOLVED').length; return (
                        <button key={f} onClick={() => { setFloor(f); setMsg('') }} disabled={!!busy || editing} className={chip(f === floor)}>{f}{n ? <span className="ml-1.5 opacity-70">{n}</span> : null}</button>) })}
                </div>
            </div>
            <input ref={fileRef} type="file" accept="image/*,application/pdf" hidden onChange={e => { void pickPlan(e.target.files?.[0]); e.target.value = '' }} />
            {(msg || busy) && <div role="status" className="px-3 py-2 text-sm bg-amber-50 border-b border-amber-200 text-amber-900 flex items-center gap-2">{busy && <Loader2 className="w-4 h-4 animate-spin" />}{busy || msg}</div>}

            <div className="flex-1 min-h-0 flex flex-col md:landscape:flex-row">
            {!planUrl ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
                    <p className="text-slate-700">{floor} chưa có mặt bằng.</p>
                    <button onClick={() => fileRef.current?.click()} disabled={!!busy} className="px-5 py-4 rounded-2xl bg-[#7A1216] text-white font-bold flex items-center gap-2 disabled:opacity-50"><Upload className="w-5 h-5" />Nạp mặt bằng (PDF hoặc ảnh)</button>
                </div>
            ) : (
                <div ref={box} data-testid="plan" className="flex-1 min-h-0 min-w-0 relative overflow-hidden select-none" style={{ touchAction: 'none', WebkitTouchCallout: 'none' }}
                    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={e => zoomAt(local(e), e.deltaY < 0 ? 1.15 : 1 / 1.15)}>
                    <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.s})`, width: img?.w, height: img?.h, visibility: img ? 'visible' : 'hidden' }}>
                        <img key={planUrl} src={planUrl} alt={`Mặt bằng ${floor}`} draggable={false} className="max-w-none block bg-white"
                            onLoad={e => { const s = { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }; setSize({ ...s, url: planUrl }); fit(s) }} onError={() => setMsg('Không tải được mặt bằng, kiểm tra mạng.')} />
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

            {planUrl && !editing && !selected && (
                <div className={`bg-white border-t border-slate-200 px-3 pt-2 pb-[max(env(safe-area-inset-bottom),10px)] md:landscape:flex md:landscape:flex-col ${SIDE}`}>
                    <div className="hidden md:landscape:block flex-1 min-h-0 overflow-y-auto -mx-3 mb-2">
                        {issueList}
                    </div>
                    <div className="flex items-center gap-2">
                    <button onClick={() => setTool('draw')} aria-pressed={tool === 'draw'} className={`flex-1 min-h-[48px] rounded-xl font-bold text-sm whitespace-nowrap flex items-center justify-center gap-2 border ${tool === 'draw' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300'}`}><Circle className="w-5 h-5" />Khoanh lỗi {no}</button>
                    <button onClick={() => setTool('move')} aria-pressed={tool === 'move'} className={`flex-1 min-h-[48px] rounded-xl font-bold text-sm whitespace-nowrap flex items-center justify-center gap-2 border ${tool === 'move' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300'}`}><Hand className="w-5 h-5" />Di chuyển</button>
                    <button onClick={() => setListOpen(true)} disabled={!onFloor.length} aria-label="Danh sách lỗi" className="md:landscape:hidden w-12 min-h-[48px] shrink-0 rounded-xl border border-slate-300 text-slate-700 bg-white flex items-center justify-center disabled:opacity-40"><List className="w-5 h-5" /></button>
                    <button onClick={() => { if (onFloor.length && !askReplace) { setAskReplace(true); setMsg('Tầng này đã khoanh lỗi, đổi bản vẽ khác khổ thì vòng khoanh sẽ lệch. Bấm lần nữa để đổi.') } else fileRef.current?.click() }} disabled={!!busy}
                        aria-label="Đổi mặt bằng" className="min-h-[48px] px-3 rounded-xl border border-slate-300 text-slate-700 text-sm font-semibold flex items-center gap-1.5 bg-white"><Upload className="w-4 h-4" /><span className="hidden md:inline">Đổi</span></button>
                    </div>
                </div>
            )}

            {editing && draft && <NoteForm no={no} teams={teams} init={last} due={plusDays(today, DUE_DAYS.LOW)} onSave={save} onCancel={() => { setDraft(null); setEditing(false) }} />}

            {selected && !editing && (
                <div className={`bg-white border-t border-slate-200 p-3 pb-[max(env(safe-area-inset-bottom),12px)] space-y-3 max-h-[50vh] overflow-y-auto ${SIDE}`}>
                    <div className="flex gap-3">
                        {(selected.issue.photoAfter || beforePhotos(selected.issue)[0]) && <a href={selected.issue.photoAfter || beforePhotos(selected.issue)[0]} target="_blank" rel="noreferrer"><img src={selected.issue.photoAfter || beforePhotos(selected.issue)[0]} alt="Ảnh lỗi" className="w-20 h-20 rounded-lg object-cover" /></a>}
                        <div className="flex-1 min-w-0">
                            <div className="font-bold text-slate-900">{selected.no}. {selected.issue.title}</div>
                            <div className="text-sm text-slate-600">{[selected.team, selected.issue.area, selected.issue.dueDate && `hạn ${selected.issue.dueDate.slice(8, 10)}/${selected.issue.dueDate.slice(5, 7)}`].filter(Boolean).join(' · ')}</div>
                            <div className="text-[13px] font-semibold text-slate-700">{selected.issue.code} · {selected.pending ? 'Chờ gửi (mất sóng)' : selected.issue.status === 'RESOLVED' ? 'Đã đạt' : selected.issue.photoAfter ? 'Đội báo xong, chờ kiểm' : 'Chưa sửa'}</div>
                        </div>
                        <button onClick={() => setSel(null)} aria-label="Đóng lỗi" className="w-11 h-11 rounded-full bg-slate-100 flex items-center justify-center shrink-0"><X className="w-5 h-5" /></button>
                    </div>
                    {!selected.pending && <div className="flex gap-2">
                        {selected.issue.status !== 'RESOLVED' && <>
                            <label className="flex-1 min-h-[48px] rounded-xl border border-slate-300 text-sm font-bold text-slate-800 flex items-center justify-center gap-2 cursor-pointer"><Camera className="w-4 h-4" />Ảnh đã sửa
                                <input type="file" accept="image/*" capture="environment" hidden onChange={async e => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; const r = selected; setBusy('Đang tải ảnh…'); const url = await uploadIssuePhoto(projectId, f, 'sua').catch(() => null); if (url) await patch(r, { photoAfter: url, status: 'FIXING' }); else { setBusy(''); setMsg('Tải ảnh không được, kiểm tra mạng.') } }} /></label>
                            <button disabled={!canResolve(selected.issue) || !!busy} onClick={() => patch(selected, { status: 'RESOLVED' })} className="flex-1 min-h-[48px] rounded-xl bg-emerald-700 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-40"><CheckCircle2 className="w-4 h-4" />Đạt</button>
                        </>}
                        <DeleteButton key={selected.issue.id} disabled={!!busy} onDelete={async () => { const r = selected; setBusy('Đang xoá…'); const err = await removeIssue(r.taskId, r.issue.id); setBusy(''); if (err) { setMsg(err); return } setGone(g => [...g, r.issue.id]); setSel(null); void onRefreshTask(r.taskId) }} />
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
                <div className="p-3 border-b border-slate-200 flex items-center"><b className="flex-1 text-slate-900">Danh sách lỗi {floor} ({onFloor.length})</b><button onClick={() => setListOpen(false)} aria-label="Đóng danh sách" className="w-11 h-11 rounded-full bg-slate-100 flex items-center justify-center"><X className="w-5 h-5" /></button></div>
                <div className="flex-1 overflow-y-auto">{issueList}</div>
            </div>}

            {pdfOpen && <div className="absolute inset-0 z-10 bg-black/50 flex items-end sm:items-center justify-center" onClick={() => !busy && setPdfOpen(false)}>
                <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl p-4 pb-[max(env(safe-area-inset-bottom),16px)] space-y-3" onClick={e => e.stopPropagation()}>
                    <div className="font-bold text-slate-900">Xuất tờ A3 cho đội nào?</div>
                    <div className="flex flex-wrap gap-1.5">{['', ...new Set(rows.map(r => r.team))].map(t => <button key={t} onClick={() => setPdfTeam(t)} className={chip(pdfTeam === t)}>{t || 'Tất cả'}</button>)}</div>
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
            <div className="flex items-center gap-2"><span className="min-w-[32px] h-8 px-2 rounded-full bg-[#C8102E] text-white font-bold flex items-center justify-center">{no}</span><b className="flex-1 text-slate-900">Lỗi gì ở đây?</b><VoiceButton onText={t => setTitle(c => appendSpoken(c, t))} onFallback={() => area.current?.focus()} /></div>
            <textarea ref={area} rows={2} value={title} onChange={e => { setTitle(e.target.value); setErr('') }} placeholder="VD: Loang màu, sơn lại cả mảng" className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-base text-slate-900" />
            <div className="flex gap-1.5 overflow-x-auto md:flex-wrap">{PHRASES.map(p => <button key={p} onClick={() => { setTitle(c => appendSpoken(c, p)); setErr('') }} className={chip(false)}>{p}</button>)}</div>
            <div className="flex gap-1.5 overflow-x-auto md:flex-wrap" aria-label="Vị trí">{SURFACES.map(p => <button key={p} aria-pressed={surface === p} onClick={() => setSurface(surface === p ? '' : p)} className={chip(surface === p)}>{p}</button>)}</div>
            <div><div className="text-[13px] font-semibold text-slate-600 mb-1">Đội sửa</div>
                <div className="flex gap-1.5 overflow-x-auto md:flex-wrap pb-1">{teams.map(t => <button key={t} aria-pressed={fold(t) === fold(team)} onClick={() => { setTeam(t); setErr('') }} className={chip(fold(t) === fold(team))}>{t}</button>)}</div></div>
            <div className="flex flex-wrap items-center gap-2">
                <label className="min-h-[48px] px-4 rounded-xl border border-slate-300 text-sm font-bold text-slate-800 flex items-center gap-2 cursor-pointer"><Camera className="w-5 h-5" />Ảnh<input type="file" accept="image/*" capture="environment" hidden onChange={e => { void add(e.target.files); e.target.value = '' }} /></label>
                {photos.map(p => <button key={p.url} aria-label="Bỏ ảnh" onClick={() => setPhotos(l => l.filter(x => x.url !== p.url))} className="relative shrink-0"><img src={p.url} alt="" className="w-12 h-12 rounded-lg object-cover" /><X className="absolute -top-1 -right-1 w-4 h-4 bg-slate-900 text-white rounded-full" /></button>)}
                <label className="ml-auto text-sm text-slate-700 flex items-center gap-1.5">Hạn<input type="date" value={due} onChange={e => setDue(e.target.value)} className="border border-slate-300 rounded-lg px-2 min-h-[44px] text-base" /></label>
            </div>
            {err && <p role="alert" className="text-sm text-rose-700">{err}</p>}
            <div className="sticky bottom-0 bg-white pt-2 flex gap-2"><button onClick={onCancel} disabled={busy} className="px-5 min-h-[52px] rounded-xl border border-slate-300 font-bold text-slate-700">Huỷ</button><button onClick={submit} disabled={busy} className="flex-1 min-h-[52px] rounded-xl bg-[#7A1216] text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">{busy && <Loader2 className="w-5 h-5 animate-spin" />}Lưu lỗi {no}</button></div>
        </div>
    )
}
