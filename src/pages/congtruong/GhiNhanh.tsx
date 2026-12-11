import { useProjectTeams } from './projectTeams'
import { authFetch } from '../../services/authFetch'
import { saveDiaryRow, saveTaskFields } from './writeQueue'
import { useEffect, useMemo, useRef, useState } from 'react'
import { stampImage } from './stampPhoto'
import { AlertTriangle, Camera, CheckCircle2, CloudOff, ImagePlus, Loader2, Send, X } from 'lucide-react'
import type { SupabaseTask } from '../../hooks/useSiteData'
import { supabase } from '../../services/supabase'
import { compressImageToBlob } from '../../utils/imageCompress'
import {
    DEFAULT_FLOORS, allIssues, canMarkDone, computeRow, defectCode, distinctValues, fold, isTaskDone, quickFields, splitWorkItems, todayLocal,
    type LogLike,
} from './hangMucLogic'
import { VoiceButton } from './VoiceInput'
import { InAppCamera } from './InAppCamera'
import { canUseInAppCamera, type Shot } from './cameraSupport'
import { appendSpoken } from './voiceText'
import { pendingNotes, saveQuickNote } from './noteStore'
import {
    RATING, RATING_KEYS, WEATHER, defaultRatings, defaultWeather, ratingLine, ratingsUnset, weatherLine, weatherUnset,
    WORK_STATUS, itemsFromNotes, itemsFromText, tomorrowOf, workItemLine, zaloReport, type WorkItem,
    INTERNAL_TAGS, NOTE_TAGS, SESSION_LABEL, companySections, companyShortText, inSession, isInternal, newToday, parseNoteText,
    safeFileName, sessionNow, teamsWithOpen, waitingCheck, workLines, markClientSent, floorOfNote, photosByFloor, type Session,
} from './reportText'
import { buildDefectPdf, shareOrDownloadPdf } from './defectPdf'
import { buildDiaryPdf } from './diaryPdf'

/**
 * GHI NHANH + GOM BÁO CÁO CUỐI NGÀY.
 * Trong ngày: chụp → bấm nói 1 câu → chạm hạng mục/tầng/nhãn → Lưu (≈10 giây).
 * Cuối ngày: "Gom báo cáo" ráp mọi ghi nhanh + lỗi trong ngày thành nhật ký, gửi Zalo chữ + 1 file PDF ảnh.
 * App chỉ ráp lại đúng những gì người dùng đã chụp/nói — không tự viết thêm.
 */

export type DayLog = LogLike & { entry_mode?: string | null; notes?: string | null; photo_urls?: string[] | null; created_at?: string | null; today_summary?: string | null; tomorrow_plan?: string | null; weather_periods?: Record<string, string> | null; quality_ratings?: Record<string, string> | null }

const MAX_PHOTOS = 20
/** Máy này không mở được camera trong app (đã thử 1 lần) → các lần sau dùng camera của máy. */
let camBroken = false

const lastKey = (p: string) => `dqh.nhanh.last.${p}`
const readLast = (p: string): { task?: string; floor?: string } => { try { return JSON.parse(localStorage.getItem(lastKey(p)) || '{}') } catch { return {} } }
const writeLast = (p: string, v: { task?: string; floor?: string }) => { try { localStorage.setItem(lastKey(p), JSON.stringify(v)) } catch { /* bỏ qua */ } }

const Chips = ({ values, value, onPick }: { values: string[]; value: string; onPick: (v: string) => void }) => (
    <div className="flex flex-wrap gap-1.5">
        {values.map(v => (
            <button key={v} type="button" onClick={() => onPick(fold(v) === fold(value) ? '' : v)}
                className={`px-3 min-h-[44px] rounded-full text-sm border ${fold(v) === fold(value) ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-200 text-slate-700'}`}>{v}</button>
        ))}
    </div>
)

const Sheet = ({ title, onClose, children, footer, tall, lock }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer: React.ReactNode; tall?: boolean; /** đang có ảnh chưa lưu → chạm nền mờ không đóng */ lock?: boolean }) => (
    <div className="fixed inset-0 z-[70] bg-black/50 flex items-end sm:items-center justify-center" onClick={lock ? undefined : onClose}>
        <div className={`bg-slate-50 w-full sm:max-w-lg max-h-[94vh] flex flex-col rounded-t-2xl sm:rounded-2xl ${tall ? 'h-[90vh]' : ''}`} onClick={e => e.stopPropagation()}>
            <div className="bg-white border-b border-slate-200 px-4 py-3 flex items-center gap-2 rounded-t-2xl">
                <div className="flex-1 font-bold text-slate-900">{title}</div>
                <button onClick={onClose} className="w-12 h-12 flex items-center justify-center rounded-full bg-slate-100 text-slate-700 active:bg-slate-200" aria-label="Đóng"><X className="w-6 h-6" /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-4">{children}</div>
            <div className="bg-white border-t border-slate-200 p-3 flex gap-2">{footer}</div>
        </div>
    </div>
)

// ── GHI NHANH ─────────────────────────────────────────────────────────────

interface QuickProps {
    projectId: string; tasks: SupabaseTask[]; engineerId?: string | null
    onSaved: (status: 'sent' | 'queued') => void
    /** Chuyển sang form lỗi; kèm ảnh đã chụp nếu có. Không truyền = chỉ chụp ảnh thi công (mở từ Báo cáo): không có lối sang lỗi. */
    onSwitchToIssue?: (shots?: Shot[]) => void
    onClose: () => void
}

export const QuickNote = ({ projectId, tasks, engineerId, onSaved, onSwitchToIssue, onClose }: QuickProps) => {
    const { names: setNames } = useProjectTeams(projectId)
    const camTeams = setNames.length ? setNames : [...new Set(tasks.map(t => (t.subcontractor || '').trim()).filter(Boolean))].slice(0, 20)
    const today = todayLocal()
    const last = useMemo(() => readLast(projectId), [projectId])
    const [photos, setPhotos] = useState<{ blob: Blob; url: string; text: string }[]>([])
    /** Ảnh đang được nói/ghi chú — mỗi ảnh 1 câu riêng. */
    const [sel, setSel] = useState(0)
    const [busyPhoto, setBusyPhoto] = useState(false)
    const [text, setText] = useState('')
    const [tag, setTag] = useState('')
    const [task, setTask] = useState(last.task || '')
    const [floor, setFloor] = useState(last.floor || '')
    const [saving, setSaving] = useState(false)
    const [err, setErr] = useState('')
    const [note, setNote] = useState('')
    const [count, setCount] = useState(0)
    const camRef = useRef<HTMLInputElement>(null)
    const textRef = useRef<HTMLTextAreaElement>(null)

    // Mở là bật camera luôn (máy nào chặn thì vẫn có nút Chụp to bên dưới)
    // Máy ảnh trong app (chụp + nói trên 1 màn). Không mở được → dùng camera của máy như cũ.
    const [cam, setCam] = useState(() => !camBroken && canUseInAppCamera())
    useEffect(() => { if (camBroken || !canUseInAppCamera()) try { camRef.current?.click() } catch { /* bỏ qua */ } }, [])
    const openCam = () => { if (!camBroken && canUseInAppCamera()) setCam(true); else try { camRef.current?.click() } catch { /* bỏ qua */ } }
    const fromCam = (shots: Shot[]) => {
        setCam(false)
        if (!shots.length) return
        // Chụp chung: ảnh gạt "Lỗi" → sang form lỗi (chọn đội); ảnh còn lại lưu luôn thành ghi nhanh, không hỏi thêm.
        // Không ảnh nào là lỗi → lưu luôn rồi đóng, không qua form nữa (tầng/nhãn sửa được ở tab Nhật ký).
        const issues = shots.filter(x => x.isIssue)
        {
            const notes = shots.filter(x => !x.isIssue)
            void (async () => {
                let st: 'sent' | 'queued' = 'sent'
                for (const x of notes) {
                    const r = await saveQuickNote({ id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, projectId, date: today, text: x.text, taskName: task || null, floor: floor || null, tag: null, engineerId: engineerId || null, at: Date.now() }, [x.blob])
                    if (r.status === 'queued') st = 'queued'
                    URL.revokeObjectURL(x.url)
                }
                if (notes.length) onSaved(st)
            })()
            if (issues.length && onSwitchToIssue) onSwitchToIssue(issues); else onClose()
            return
        }
        // Đã gõ ghi chú chung trước khi chụp → chuyển sang ảnh đầu chưa có chữ, không để mất
        const carry = photos.length === 0 ? text.trim() : ''
        const add = shots.map(x => ({ blob: x.blob, url: x.url, text: x.text }))
        if (carry) { const k = add.findIndex(a => !a.text.trim()); if (k >= 0) add[k] = { ...add[k], text: carry }; else add[0] = { ...add[0], text: appendSpoken(carry, add[0].text) }; setText('') }
        setPhotos(p => { setSel(p.length + add.length - 1); return [...p, ...add] })
    }

    const taskOpts = useMemo(() => {
        const running = tasks.filter(t => computeRow(t, [], [], today).running).map(t => t.name)
        const rest = tasks.filter(t => !computeRow(t, [], [], today).done).map(t => t.name)
        return distinctValues([last.task, ...running, ...rest].filter(Boolean) as string[]).slice(0, 8)
    }, [tasks, today, last.task])
    const floorOpts = useMemo(() => distinctValues([last.floor, ...allIssues(tasks).map(r => r.issue.floor)].filter(Boolean) as string[], DEFAULT_FLOORS).slice(0, 8), [tasks, last.floor])

    const pick = async (files: FileList | null) => {
        const list = Array.from(files || []).slice(0, MAX_PHOTOS - photos.length)
        if (!list.length) return
        setBusyPhoto(true); setErr('')
        for (const f of list) {
            try {
                const blob = await compressImageToBlob(f, 1600, 0.82)
                setPhotos(p => { setSel(p.length); return [...p, { blob, url: URL.createObjectURL(blob), text: p.length === 0 ? text.trim() : '' }] })
                if (photos.length === 0 && text.trim()) setText('')
            }
            catch { setErr('Không đọc được ảnh, chụp lại giúp.') }
        }
        setBusyPhoto(false)
    }

    /** Chữ đang sửa: chú thích của ảnh đang chọn, chưa có ảnh thì là ghi chú chung. */
    const curText = photos.length ? (photos[Math.min(sel, photos.length - 1)]?.text ?? '') : text
    const setCurText = (f: (t: string) => string) => {
        if (photos.length) setPhotos(ps => ps.map((p, i) => i === Math.min(sel, ps.length - 1) ? { ...p, text: f(p.text) } : p))
        else setText(f)
    }

    const save = async (keepGoing: boolean) => {
        if (!photos.length && !text.trim()) { setErr('Chụp ít nhất 1 ảnh hoặc nói 1 câu.'); return }
        setSaving(true); setErr(''); setNote('')
        // Mỗi ảnh 1 dòng nhật ký với câu nói của chính nó (không có ảnh → 1 dòng chữ).
        const items = photos.length ? photos.map(p => ({ text: p.text, blobs: [p.blob] })) : [{ text, blobs: [] as Blob[] }]
        let res: Awaited<ReturnType<typeof saveQuickNote>> = { status: 'sent' }
        for (const it of items) {
            const r = await saveQuickNote({
                id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, projectId, date: today,
                text: it.text, taskName: task || null, floor: floor || null, tag: tag || null, engineerId: engineerId || null, at: Date.now(),
            }, it.blobs)
            if (r.status === 'error') { res = r; break }
            if (r.status === 'queued') res = r
        }
        setSaving(false)
        if (res.status === 'error') { setErr('Không lưu được: ' + res.error); return }
        writeLast(projectId, { task, floor })
        onSaved(res.status)
        photos.forEach(p => URL.revokeObjectURL(p.url))
        if (!keepGoing) { onClose(); return }
        setPhotos([]); setSel(0); setText(''); setTag(''); setCount(c => c + items.length)
        setNote(res.status === 'queued' ? 'Đã lưu trên máy (mất sóng), có sóng tự gửi.' : 'Đã lưu, đang gửi nền. Chụp tiếp.')
        setTimeout(openCam, 50)
    }
    const close = () => { photos.forEach(p => URL.revokeObjectURL(p.url)); onClose() }

    return (
        <>
        {cam && <InAppCamera mode={onSwitchToIssue ? 'mix' : 'note'} title={onSwitchToIssue ? 'Chụp' : 'Chụp ảnh thi công'} teamOpts={onSwitchToIssue ? camTeams : undefined} taskOpts={onSwitchToIssue ? tasks : undefined} hint="Bấm chụp rồi nói luôn — VD: ốp xong WC lầu 2" onDone={fromCam}
            onCancel={() => { setCam(false); if (!photos.length && !text.trim()) onClose() }} onUnavailable={() => { camBroken = true; setCam(false) }} />}
        <Sheet onClose={close} lock={photos.length > 0}
            title={<>{onSwitchToIssue ? 'Ghi nhanh' : 'Ảnh thi công'}{count ? <span className="ml-2 text-[12px] font-semibold text-emerald-700">đã lưu {count}</span> : null}</>}
            footer={<>
                <button onClick={() => save(true)} disabled={saving || busyPhoto} className="flex-1 py-3 rounded-xl border border-slate-900 text-slate-900 text-sm font-bold disabled:opacity-40">Lưu & chụp tiếp</button>
                <button onClick={() => save(false)} disabled={saving || busyPhoto} className="flex-1 py-3 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-40">{saving ? 'Đang lưu…' : 'Lưu'}</button>
            </>}>
            {err && <p role="alert" className="text-sm font-semibold px-3 py-2 rounded-lg bg-rose-50 text-rose-700 border border-rose-200">{err}</p>}
            {note && <p className="text-sm px-3 py-2 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">{note}</p>}
            <div className="flex gap-2 flex-wrap">
                {photos.map((p, i) => {
                    const active = i === Math.min(sel, photos.length - 1)
                    return (
                        <div key={p.url} onClick={() => setSel(i)} className={`relative w-20 h-20 rounded-xl overflow-hidden border-2 cursor-pointer ${active && photos.length > 1 ? 'border-rose-600' : 'border-slate-200'}`}>
                            <img src={p.url} alt={`Ảnh ${i + 1}`} className="w-full h-full object-cover" />
                            {p.text && <span className="absolute inset-x-0 bottom-0 bg-black/60 text-white text-[10px] leading-tight px-1 py-0.5 line-clamp-2">{p.text}</span>}
                            <button onClick={e => { e.stopPropagation(); URL.revokeObjectURL(p.url); setPhotos(x => x.filter(y => y.url !== p.url)); setSel(0) }} className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/60 text-white flex items-center justify-center" aria-label="Bỏ ảnh"><X className="w-3.5 h-3.5" /></button>
                        </div>
                    )
                })}
                {photos.length < MAX_PHOTOS && <>
                    <label onClick={e => { if (!camBroken && canUseInAppCamera()) { e.preventDefault(); setCam(true) } }} className="w-20 h-20 rounded-xl border-2 border-dashed border-slate-400 bg-white flex flex-col items-center justify-center text-[12px] text-slate-700 font-semibold cursor-pointer">
                        {busyPhoto ? <Loader2 className="w-6 h-6 animate-spin" /> : <><Camera className="w-6 h-6 mb-0.5" />Chụp</>}
                        <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={e => { pick(e.target.files); e.target.value = '' }} />
                    </label>
                    {photos.length === 0 && <label className="w-20 h-20 rounded-xl border border-dashed border-slate-300 bg-white flex flex-col items-center justify-center text-[12px] text-slate-500 cursor-pointer">
                        <ImagePlus className="w-6 h-6 mb-0.5" />Thư viện
                        <input type="file" accept="image/*" multiple hidden onChange={e => { pick(e.target.files); e.target.value = '' }} />
                    </label>}
                </>}
            </div>

            <div>
                {photos.length > 1 && photos.some(p => !p.text.trim()) && <p className="text-[12px] font-semibold text-rose-700 mb-1.5">Đang nói cho ảnh {Math.min(sel, photos.length - 1) + 1}/{photos.length} — chạm ảnh khác để nói tiếp cho ảnh đó</p>}
                <VoiceButton key={`${count}-${sel}`} big label={photos.length ? 'Bấm để nói về ảnh này' : 'Bấm để nói'} onText={s => setCurText(t => appendSpoken(t, s))} onFallback={() => textRef.current?.focus()} />
                <textarea ref={textRef} value={curText} onChange={e => { const v = e.target.value; setCurText(() => v) }} rows={2} placeholder="VD: ốp xong WC lầu 2, còn 3 viên góc"
                    className="mt-2 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white resize-none" />
            </div>

            <div>
                <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Nhãn {INTERNAL_TAGS.some(t => fold(t) === fold(tag)) && <span className="text-amber-700">· nội bộ, không gửi khách</span>}</p>
                <Chips values={NOTE_TAGS} value={tag} onPick={setTag} />
            </div>
            {taskOpts.length > 0 && <div>
                <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Hạng mục</p>
                <Chips values={taskOpts} value={task} onPick={setTask} />
            </div>}
            <div>
                <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Tầng</p>
                <Chips values={floorOpts} value={floor} onPick={setFloor} />
            </div>

{onSwitchToIssue && <button type="button" onClick={() => { if (photos.length) onSwitchToIssue(photos.map((p, i) => ({ id: `p${i}`, blob: p.blob, url: p.url, text: p.text }))); else onSwitchToIssue() }}
                className="w-full py-2.5 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 text-sm font-semibold flex items-center justify-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />Đây là lỗi của đội → Chụp lỗi
            </button>}
        </Sheet>
        </>
    )
}

// ── BÁO CÁO: KHÁCH · CÔNG TY · ĐỘI ─────────────────────────────────────────

interface ReportProps {
    projectId: string; projectName: string; authorName?: string; engineerId?: string | null
    tasks: SupabaseTask[]; logs: DayLog[]
    onSaved: () => void
    onOpenFullDiary?: () => void
    onClose: () => void
}

type Audience = 'khach' | 'congty' | 'doi'
const fmtDay = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`
const hhmm = (iso?: string | null) => { if (!iso) return ''; const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

const TabBtn = ({ v, cur, label, sub, onPick }: { v: Audience; cur: Audience; label: string; sub: string; onPick: (v: Audience) => void }) => (
    <button type="button" onClick={() => onPick(v)} className={`flex-1 py-2 rounded-lg text-center ${cur === v ? 'bg-white shadow-sm' : ''}`}>
        <div className={`text-sm font-bold ${cur === v ? 'text-slate-900' : 'text-slate-500'}`}>{label}</div>
        <div className="text-[11px] text-slate-400">{sub}</div>
    </button>
)

const PhotoPick = ({ photos, off, setOff }: { photos: { url: string }[]; off: Set<string>; setOff: (f: (s: Set<string>) => Set<string>) => void }) => (
    <div className="grid grid-cols-4 gap-1.5">
        {photos.map(p => {
            const on = !off.has(p.url)
            return <button key={p.url} type="button" onClick={() => setOff(s => { const n = new Set(s); if (n.has(p.url)) n.delete(p.url); else n.add(p.url); return n })}
                className={`relative aspect-square rounded-lg overflow-hidden border-2 ${on ? 'border-emerald-500' : 'border-transparent opacity-35'}`}>
                <img src={p.url} alt="" className="w-full h-full object-cover" />
                {on && <CheckCircle2 className="absolute top-1 right-1 w-5 h-5 text-white drop-shadow" />}
            </button>
        })}
    </div>
)

/** Chia sẻ qua bảng chia sẻ của điện thoại (chọn Zalo). Luôn copy chữ trước, vì Zalo hay bỏ chữ khi kèm file. */
async function shareFiles(files: File[], text: string): Promise<'shared' | 'cancelled' | 'fallback'> {
    if (text) { try { await navigator.clipboard?.writeText(text) } catch { /* bỏ qua */ } }
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
    if (nav.share && (!files.length || nav.canShare?.({ files }))) {
        try { await nav.share(files.length ? (text ? { files, text } : { files }) : { text }); return 'shared' }
        catch (e) { if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled' }
    }
    for (const f of files.slice(0, 1)) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click(); a.remove() }
    return 'fallback'
}

async function urlToFile(url: string, name: string): Promise<File | null> {
    try {
        const r = await fetch(url)
        if (!r.ok) return null
        const b = await r.blob()
        const ext = b.type.includes('png') ? 'png' : b.type.includes('webp') ? 'webp' : 'jpg'
        return new File([b], `${name}.${ext}`, { type: b.type || 'image/jpeg' })
    } catch { return null }
}

/** Ô chữ 1 dòng, dài thì tự xuống dòng (không cắt chữ như input). Enter không tạo dòng mới. */
const AutoText = ({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) => {
    const ref = useRef<HTMLTextAreaElement>(null)
    useEffect(() => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px' } }, [value])
    return <textarea ref={ref} rows={1} aria-label={label} value={value} onChange={e => onChange(e.target.value.replace(/\n/g, ' '))}
        className="flex-1 min-w-0 py-2 text-[15px] leading-snug text-slate-900 bg-transparent outline-none resize-none overflow-hidden" />
}

export const DayReport = ({ projectId, projectName, authorName, engineerId, tasks, logs, onSaved, onOpenFullDiary, onClose }: ReportProps) => {
    const today = todayLocal()
    const [aud, setAud] = useState<Audience>('khach')
    const quick = useMemo(() => logs.filter(l => l.date?.slice(0, 10) === today && (l.entry_mode === 'photo' || l.entry_mode === 'note'))
        .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))), [logs, today])
    const existing = logs.find(l => l.date?.slice(0, 10) === today && (!l.entry_mode || l.entry_mode === 'full'))
    const lastFull = logs.find(l => !l.entry_mode || l.entry_mode === 'full')
    const rows = useMemo(() => allIssues(tasks), [tasks])
    const newIssues = newToday(rows, today)
    const waiting = waitingCheck(rows)
    const teams = teamsWithOpen(rows, today)
    const [busy, setBusy] = useState('')
    const [msg, setMsg] = useState('')
    const [pend, setPend] = useState(0)
    useEffect(() => { let a = true; pendingNotes(projectId).then(l => { if (a) setPend(l.length) }); return () => { a = false } }, [projectId])

    // ── 1. Khách: 2 lần/ngày, chỉ ghi nhanh không mang nhãn nội bộ
    const [session, setSession] = useState<Session>(sessionNow())
    const clientNotes = quick.filter(n => !isInternal(n) && inSession(n.created_at, session))
    // label: hạng mục của ghi nhanh chứa ảnh → chèn lên ảnh khi gửi ("MS trang · Sơn nước")
    const clientPhotos = clientNotes.flatMap(n => (n.photo_urls || []).map(url => ({ url, label: String(n.work_item || '').split(';')[0].trim(), at: n.created_at || '' })))
    // Việc đã làm: mỗi việc 1 dòng + trạng thái. Lấy từ nhật ký đã lưu hôm nay (nếu có), không thì từ ghi nhanh trong buổi.
    const [items, setItems] = useState<WorkItem[]>(() => { const saved = itemsFromText(existing?.today_summary); return saved.length ? saved : itemsFromNotes(clientNotes) })
    const [clientTouched, setClientTouched] = useState(false)
    // Chụp ảnh thi công ngay trong báo cáo: mỗi lần chụp lưu luôn thành ghi nhận của ngày (đóng form cũng không mất).
    const [shoot, setShoot] = useState(false)
    // Ghi nhận mới về (vừa chụp xong, hoặc máy khác gửi) → thêm việc của nó vào danh sách, không đụng các dòng đang có.
    const seenNotes = useRef(new Set(clientNotes.map(n => n.id)))
    useEffect(() => {
        const fresh = clientNotes.filter(n => !seenNotes.current.has(n.id))
        if (!fresh.length) return
        fresh.forEach(n => seenNotes.current.add(n.id))
        const add = itemsFromNotes(fresh)
        if (add.length) setItems(l => [...l, ...add.filter(a => !l.some(x => x.id === a.id || x.text.trim() === a.text.trim()))])
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clientNotes.map(n => n.id).join(',')])
    const [draft, setDraft] = useState('')
    const [tm, setTm] = useState<string[]>(() => itemsFromText(existing?.tomorrow_plan).map(x => x.text))
    const [tmDraft, setTmDraft] = useState('')
    const edit = (f: (l: WorkItem[]) => WorkItem[]) => { setClientTouched(true); setItems(f) }
    const addItem = (text: string, st = '') => { const t = text.trim(); if (t) edit(l => l.some(x => x.text === t) ? l : [...l, { id: 'm' + Date.now() + Math.random().toString(36).slice(2, 5), text: t, st }]) }
    const addTm = (text: string) => { const t = text.trim(); if (t) setTm(l => l.includes(t) ? l : [...l, t]) }
    const pickSession = (s: Session) => {
        setSession(s)
        if (!clientTouched) setItems(itemsFromNotes(quick.filter(n => !isInternal(n) && inSession(n.created_at, s))))
    }
    // Gợi ý chạm-để-thêm: hạng mục đang chạy hôm nay / ngày mai theo Sheet tiến độ
    const tmrw = tomorrowOf(today)
    const live = (day: string) => tasks.filter(t => !computeRow(t, [], [], today).done && !!t.start_date && !!t.end_date && t.start_date <= day && t.end_date >= day).map(t => t.name)
    const sugToday = live(today).filter(n => !items.some(i => i.text.startsWith(n))).slice(0, 8)
    const sugTm = live(tmrw).filter(n => !tm.some(x => x.toLowerCase().includes(n.toLowerCase()))).slice(0, 8)
    /** Gõ vài chữ (có/không dấu) → tối đa 5 hạng mục khớp trong bảng tiến độ, bỏ cái đã có trong danh sách. */
    const match = (q: string, have: string[]) => { const f = fold(q.trim()); if (f.length < 2) return []; const got = new Set(have.map(x => fold(x))); return [...new Set(tasks.map(t => t.name))].filter(n => fold(n).includes(f) && !got.has(fold(n)) && fold(n) !== f).slice(0, 5) }
    const ST_SHORT: Record<string, string> = { 'Hoàn thành': 'Xong', 'Đang hoàn thiện': 'Hoàn thiện', 'Đang thi công': 'Đang làm' }
    // Tổ đội: chọn được nhiều tổ, lưu thành "Tổ A, Tổ B". Mở form là trống (không tự lấy lại lần trước); đã lưu hôm nay thì lấy lại đúng cái đã lưu.
    const [team, setTeam] = useState(() => /^Tổ đội: (.+)$/m.exec(existing?.notes || '')?.[1]?.trim() || '')
    const crew = team.split(',').map(x => x.trim()).filter(Boolean)
    const toggleTeam = (t: string) => setTeam(crew.includes(t) ? crew.filter(x => x !== t).join(', ') : [...crew, t].join(', '))
    const [teamDraft, setTeamDraft] = useState('')
    const addTeam = () => { const t = teamDraft.trim().replace(/,/g, ' '); if (t && !crew.some(x => fold(x) === fold(t))) setTeam([...crew, t].join(', ')); setTeamDraft(''); setTeamType(false) }
    const { names: setTeams } = useProjectTeams(projectId)
    const teamOpts = useMemo(() => setTeams.length ? setTeams : [...new Set(tasks.map(t => (t.subcontractor || '').trim()).filter(Boolean))].slice(0, 20), [tasks, setTeams])
    const [teamType, setTeamType] = useState(false)
    const [ticked, setTicked] = useState(0)        // số hạng mục vừa được tick xong bên Tiến độ
    const [stOpen, setStOpen] = useState('')      // id dòng đang mở chọn trạng thái
    /** Sau khi gửi chữ: bước 2 gửi ảnh (Zalo hay bỏ chữ nếu gửi chung với ảnh, nên tách 2 lần như cách giám sát vẫn làm). */
    const [step2, setStep2] = useState(false)
    // Ảnh thêm từ thư viện máy (ngoài ảnh đã chụp trong app)
    const [extra, setExtra] = useState<{ url: string; blob: Blob; saved?: boolean }[]>([])
    const [picking, setPicking] = useState(false)
    const pickRef = useRef<HTMLInputElement>(null)
    const onPick = async (fl: FileList | null) => {
        if (!fl?.length) return
        setPicking(true)
        const add: { url: string; blob: Blob }[] = []
        for (const f of Array.from(fl).slice(0, 12)) { try { const blob = await compressImageToBlob(f, 1600, 0.82); add.push({ url: URL.createObjectURL(blob), blob }) } catch { /* bỏ ảnh hỏng */ } }
        setExtra(l => [...l, ...add].slice(0, 12)); setPicking(false)
        if (pickRef.current) pickRef.current.value = ''
    }
    const [offC, setOffC] = useState<Set<string>>(new Set())
    const clientChosen = clientPhotos.filter(p => !offC.has(p.url)).slice(0, 12)

    const doneTargets = () => {
        const out: SupabaseTask[] = []
        for (const it of items) {
            if (it.st !== 'Hoàn thành') continue
            const t = tasks.find(x => fold(x.name) === fold(it.text.trim()))
            if (t && !isTaskDone(t) && canMarkDone(t) && !out.includes(t)) out.push(t)
        }
        return out
    }
    const doneBlocked = () => items.filter(it => it.st === 'Hoàn thành').map(it => tasks.find(x => fold(x.name) === fold(it.text.trim()))).filter((t): t is SupabaseTask => !!t && !isTaskDone(t) && !canMarkDone(t))
    const syncDone = async (): Promise<number> => {
        let n = 0
        for (const t of doneTargets()) {
            const r = await saveTaskFields(t.id, quickFields(t.tags, 100))      // mất sóng thì xếp hàng chờ, có sóng tự gửi
            if (r.ok) n++
        }
        return n
    }
    const reportBody = () => ({ body: items.filter(i => i.text.trim()).map(workItemLine).join('\n'), plan: tm.map(x => x.trim()).filter(Boolean).map(x => '- ' + x).join('\n') })
    /** Lưu nhật ký hôm nay (việc đã làm, ngày mai, nhân công, thời tiết, tổ đội) + đưa ảnh thêm từ máy vào app. */
    const saveReport = async (): Promise<boolean> => {
        const { body, plan } = reportBody()
        setWork(body); setTomorrow(plan)
        const ok = await saveDiary({ work: body, tomorrow: plan })
        if (ok) { const n = await syncDone(); setTicked(n); if (n) onSaved() }
        const fresh = extra.filter(e => !e.saved)
        if (ok && fresh.length) {
            const r = await saveQuickNote({ id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, projectId, date: today, text: '', taskName: null, floor: null, tag: null, engineerId: engineerId || null, at: Date.now() }, fresh.map(e => e.blob))
            if (r.status !== 'error') { setExtra(l => l.map(e => ({ ...e, saved: true }))); onSaved() }
        }
        return ok
    }
    const saveOnly = async () => { setBusy('luu'); setMsg(''); const ok = await saveReport(); setBusy(''); if (ok) setMsg(queuedSave.current ? OFFLINE_MSG : 'Đã lưu nhật ký hôm nay.') }
    const photoCount = clientChosen.length + extra.length
    /** Bước 1 — Lưu & gửi Zalo: lưu, rồi mở bảng chia sẻ CHỈ CÓ CHỮ (chọn Zalo → chọn nhóm). */
    const sendClient = async () => {
        setBusy('khach'); setMsg('')
        const ok = await saveReport()
        if (!ok) { setBusy(''); return }
        const r = await shareFiles([], zaloReport({ day: today, session, items, tomorrow: tm }))
        setBusy('')
        if (r === 'cancelled') { setMsg('Đã lưu nhật ký (chưa gửi). Chữ đã copy sẵn.'); return }
        if (session !== 'ca_ngay') {
            markClientSent(projectId, today, session)
            // Báo máy chủ để lịch nhắc Zalo không nhắc buổi này nữa
            void supabase.auth.getSession().then(({ data }) => authFetch('/api/v1/report/client-sent', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token || ''}` },
                body: JSON.stringify({ projectId, session }),
            })).catch(() => { /* mất sóng: bỏ qua, chỉ bị nhắc thừa 1 lần */ })
        }
        setMsg(r === 'fallback' ? 'Đã lưu. Chữ báo cáo đã copy — dán vào nhóm Zalo.' : 'Đã lưu và mở chia sẻ chữ.')
        if (photoCount) { setStep2(true); void preparePhotos() }
    }
    /** Bước 2 — gửi ảnh vào cùng nhóm Zalo. */
    // Ảnh đã chèn chữ được dựng sẵn ngay sau bước 1: iPhone chỉ cho mở bảng chia sẻ ngay lúc bấm nút, dựng ảnh lúc đó là trễ.
    const prepared = useRef<{ key: string; files: Promise<File[]> } | null>(null)
    const photoKey = () => [session, ...clientChosen.map(p => p.url), ...extra.map(e => e.url), ...items.map(i => i.text)].join('|')
    const buildPhotoFiles = async (): Promise<File[]> => {
        // Chèn chữ lên từng ảnh: công trình · hạng mục, dòng dưới là ngày · buổi. Ảnh gốc trong app giữ nguyên.
        // Ngày giờ năm đứng đầu dòng: ảnh ghi nhanh lấy đúng giờ chụp, ảnh thêm lúc làm báo cáo lấy giờ hiện tại.
        const whenOf = (at?: string) => `${fmtDay(today)} ${hhmm(at || new Date().toISOString())} · ${SESSION_LABEL[session]}`
        const stamp = async (f: File | null, label: string, at?: string): Promise<File | null> => {
            if (!f) return null
            try {
                const b = await stampImage(f, { title: [projectName, label.trim()].filter(Boolean).join(' · '), lines: [whenOf(at)] })   // chỉ chèn chữ người dùng ghi RIÊNG cho ảnh đó; không tự lấy nội dung báo cáo
                return new File([b], f.name.replace(/\.[a-z0-9]+$/i, '') + '.jpg', { type: 'image/jpeg' })
            } catch { return f }      // không chèn được chữ thì vẫn gửi ảnh gốc
        }
        const files = [
            ...(await Promise.all(clientChosen.map(async (p, i) => stamp(await urlToFile(p.url, `${safeFileName(projectName)} ${today} ${i + 1}`), p.label, p.at)))).filter(Boolean) as File[],
            ...(await Promise.all(extra.map((e, i) => stamp(new File([e.blob], `${safeFileName(projectName)} ${today} them ${i + 1}.jpg`, { type: e.blob.type || 'image/jpeg' }), '')))).filter(Boolean) as File[],
        ]
        return files
    }
    const preparePhotos = () => { const key = photoKey(); if (prepared.current?.key !== key) prepared.current = { key, files: buildPhotoFiles() }; return prepared.current.files }
    const sendPhotos = async () => {
        setBusy('anh'); setMsg('')
        const files = await preparePhotos()
        const r = await shareFiles(files, '')
        setBusy('')
        if (r === 'shared') { setStep2(false); setMsg('Đã gửi chữ và ảnh.') }
        else if (r === 'fallback') setMsg('Máy này không gửi ảnh thẳng được — gửi ảnh từ thư viện trong Zalo.')
    }

    // ── 2. Công ty: nhật ký đầy đủ, PDF có ngày
    const [work, setWork] = useState(existing?.today_summary || workLines(quick.filter(n => !isInternal(n)), { showTags: true }))
    const [events, setEvents] = useState(workLines(quick.filter(isInternal), { showTags: true }))
    const [tomorrow, setTomorrow] = useState(existing?.tomorrow_plan || '')
    const [main, setMain] = useState(String(existing?.main_workers ?? ''))
    const [sub, setSub] = useState(String(existing?.sub_workers ?? ''))
    // Thời tiết + tình hình: sẵn Nắng / Tốt, chỉ chạm khi khác
    const [weather, setWeather] = useState(() => defaultWeather(existing?.weather_periods))
    const [ratings, setRatings] = useState(() => defaultRatings(existing?.quality_ratings))
    const [wxOpen, setWxOpen] = useState(false)
    // Ảnh vào PDF công ty: xếp theo tầng như lúc đi kiểm (tầng trệt → lầu 1 → …), trong tầng theo giờ chụp.
    const companyPhotos = useMemo(() => photosByFloor(quick.flatMap(q => (q.photo_urls || []).map(url => {
        const { tags, text } = parseNoteText(q.notes)
        const floor = floorOfNote(q.notes)
        const rest = tags.filter(t => t !== floor)
        return { url, floor, at: q.created_at || '', caption: [q.work_item, text || rest.join(', ')].filter(Boolean).join(' · ') + (q.created_at ? ` (${hhmm(q.created_at)})` : '') }
    }))), [quick])
    const [offK, setOffK] = useState<Set<string>>(new Set())
    const companyChosen = companyPhotos.filter(p => !offK.has(p.url))
    const running = tasks.filter(t => computeRow(t, [], [], today).running).map(t => t.name).slice(0, 6)

    const diaryId = useRef<string | null>(null)
    // Lần lưu gần nhất chỉ nằm trên máy (mất sóng) → các thông báo "Đã lưu" phía sau phải nói đúng như vậy.
    const queuedSave = useRef(false)
    const OFFLINE_MSG = 'Mất sóng — nhật ký đã lưu trên máy, có sóng sẽ tự gửi.'
    const saveDiary = async (over?: { work: string; tomorrow: string }): Promise<boolean> => {
        const w = over ? over.work : work, tmo = over ? over.tomorrow : tomorrow
        const names = [...new Set(quick.flatMap(q => splitWorkItems(q.work_item)))]
        const payload = {
            project_id: projectId, date: today, entry_mode: 'full',
            work_item: names.join('; ') || null, today_summary: w.trim() || null, tomorrow_plan: tmo.trim() || null,
            notes: [team.trim() ? `Tổ đội: ${team.trim()}` : '', events.trim() ? `Sự kiện:\n${events.trim()}` : '', newIssues.length ? `Lỗi mới: ${newIssues.map(r => defectCode(r.issue)).join(', ')}` : ''].filter(Boolean).join('\n') || null,
            main_workers: main ? Number(main) : null, sub_workers: sub ? Number(sub) : null,
            weather_periods: weatherUnset(weather) ? null : weather, quality_ratings: ratingsUnset(ratings) ? null : ratings,
            photo_urls: companyChosen.slice(0, 6).map(p => p.url), is_issue: newIssues.length > 0,
            status: 'pending', engineer_id: engineerId || null,
        }
        // Lưu lần 2 trong cùng lần mở (trước khi danh sách kịp tải lại) phải cập nhật đúng bản vừa tạo, không tạo bản thứ hai.
        const id = existing?.id || diaryId.current
        const r = await saveDiaryRow(payload, id || null)
        if (!r.ok) { setMsg('Không lưu được nhật ký: ' + r.error); return false }
        if (r.id) diaryId.current = r.id
        queuedSave.current = r.queued
        if (r.queued) { setMsg(OFFLINE_MSG); return true }
        onSaved()
        return true
    }

    const sendCompany = async (share: boolean) => {
        setBusy(share ? 'congty' : 'save'); setMsg('')
        const ok = await saveDiary()
        if (!ok || !share) { setBusy(''); if (ok) setMsg(queuedSave.current ? OFFLINE_MSG : 'Đã lưu nhật ký hôm nay.'); return }
        try {
            const blob = await buildDiaryPdf({
                projectName, dateLabel: fmtDay(today), author: authorName,
                sections: companySections({ work, events, workersMain: main, workersSub: sub, newIssues, waiting, tomorrow, weather, ratings }),
                // Ảnh lỗi không vào nhật ký — lỗi có PDF riêng (Chụp lỗi → Xuất PDF). Nhật ký chỉ liệt kê mã lỗi.
                photos: companyChosen,
            })
            const file = new File([blob], `Nhat ky ${safeFileName(projectName)} ${today}.pdf`, { type: 'application/pdf' })
            const text = companyShortText({ projectName, day: today, author: authorName, notes: quick.length, newIssues: newIssues.length, waiting: waiting.length, photos: companyChosen.length, workersMain: main, workersSub: sub, weather, ratings, work })
            const r = await shareFiles([file], text)
            if (r === 'fallback') setMsg('Đã lưu nhật ký và tải PDF về máy. Chữ đã copy sẵn.')
            else if (r === 'shared') setMsg('Đã lưu và gửi nhật ký.')
        } catch (e) { setMsg('Đã lưu nhật ký, nhưng chưa tạo được PDF: ' + (e instanceof Error ? e.message : '')) }
        setBusy('')
    }

    // ── 3. Đội: PDF lỗi đang mở của 1 đội
    const sendTeam = async (team: string) => {
        setBusy('doi:' + team); setMsg('')
        try {
            const items = rows.filter(r => r.team === team && r.issue.status !== 'RESOLVED')
            const blob = await buildDefectPdf({ projectName, team, today, author: authorName, items: items.map((r, i) => ({ no: i + 1, taskName: r.task.name, issue: r.issue })) })
            await shareOrDownloadPdf(blob, `Loi ${safeFileName(team)} ${safeFileName(projectName)} ${today}.pdf`)
        } catch (e) { setMsg('Không tạo được PDF: ' + (e instanceof Error ? e.message : '')) }
        setBusy('')
    }

    const pickAud = (v: Audience) => { setAud(v); setMsg('') }
    const lastMain = lastFull?.main_workers, lastSub = lastFull?.sub_workers
    const numBox = (label: string, v: string, set: (x: string) => void) => (
        <div className="flex-1 min-w-0 flex items-stretch rounded-lg border border-slate-200 bg-white overflow-hidden">
            <button type="button" aria-label={'Bớt thợ ' + label} onClick={() => set(String(Math.max(0, Number(v || 0) - 1)))} className="w-8 text-lg text-slate-600">−</button>
            <input inputMode="numeric" aria-label={'Thợ ' + label} value={v} onChange={e => set(e.target.value.replace(/\D/g, ''))} placeholder={label} className="flex-1 min-w-0 py-1.5 text-center text-[15px] text-slate-900 outline-none placeholder:text-slate-400 placeholder:text-[12px]" />
            <button type="button" aria-label={'Thêm thợ ' + label} onClick={() => set(String(Number(v || 0) + 1))} className="w-8 text-lg text-slate-600">+</button>
        </div>
    )
    // Thợ: 1 hàng. Chưa nhập mà hôm trước có số → hiện nút lấy lại số cũ ngay trong hàng.
    const workersBlock = (<>
                <div className="flex items-center gap-1.5">
                    <span className="w-14 shrink-0 text-[12px] font-semibold text-slate-500">Thợ</span>
                    {numBox('chính', main, setMain)}{numBox('phụ', sub, setSub)}
                </div>
                {!main && !sub && (lastMain != null || lastSub != null) && <button type="button" onClick={() => { setMain(String(lastMain ?? '')); setSub(String(lastSub ?? '')) }}
                    className="ml-[62px] -mt-0.5 block text-left text-[12px] text-slate-600 underline underline-offset-2 min-h-[28px]">Như hôm trước: {lastMain ?? 0} chính · {lastSub ?? 0} phụ</button>}
    </>)
    const ratingCls = (r: string, on: boolean) => on ? (r === 'Tốt' ? 'bg-emerald-700 text-white border-emerald-700 font-semibold' : r === 'Kém' ? 'bg-rose-700 text-white border-rose-700 font-semibold' : 'bg-amber-600 text-white border-amber-600 font-semibold') : 'bg-white text-slate-700 border-slate-200'
    const allGood = RATING_KEYS.every(([k]) => ratings[k] === 'Tốt')
    const hasIssue = !ratingsUnset(ratings) && !allGood
    // Thời tiết: 1 hàng, áp cho buổi đang chọn (cả ngày → cả sáng lẫn chiều).
    const wxKeys: ('sang' | 'chieu')[] = aud === 'khach' ? (session === 'sang' ? ['sang'] : session === 'chieu' ? ['chieu'] : ['sang', 'chieu']) : ['sang', 'chieu']
    const wxOn = (w: string) => wxKeys.every(k => weather[k] === w)
    const wxBlock = (<>
                <div className="flex items-center gap-1.5">
                    <span className="w-14 shrink-0 text-[12px] font-semibold text-slate-500">Trời</span>
                    {WEATHER.map(w => <button key={w} type="button" aria-pressed={wxOn(w)} onClick={() => setWeather(x => ({ ...x, ...Object.fromEntries(wxKeys.map(k => [k, wxOn(w) ? '' : w])) }))} className={`px-3 min-h-[36px] rounded-full text-[13px] border ${wxOn(w) ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white text-slate-700 border-slate-200'}`}>{w}</button>)}
                </div>
                <div className="flex items-center gap-1.5">
                    <span className="w-14 shrink-0 text-[12px] font-semibold text-slate-500">Tình hình</span>
                    <button type="button" aria-pressed={allGood && !wxOpen} onClick={() => { setRatings(Object.fromEntries(RATING_KEYS.map(([k]) => [k, 'Tốt']))); setWxOpen(false) }} className={`px-3 min-h-[36px] rounded-full text-[13px] border ${ratingCls('Tốt', allGood && !wxOpen)}`}>Tốt</button>
                    <button type="button" aria-pressed={wxOpen || hasIssue} onClick={() => { setRatings(r => ratingsUnset(r) ? Object.fromEntries(RATING_KEYS.map(([k]) => [k, 'Tốt'])) : r); setWxOpen(true) }} className={`px-3 min-h-[36px] rounded-full text-[13px] border ${ratingCls('Trung bình', wxOpen || hasIssue)}`}>Có vấn đề</button>
                </div>
                {(wxOpen || hasIssue) && RATING_KEYS.map(([k, label]) => (
                    <div key={k} className="flex items-center gap-1.5">
                        <span className="w-14 shrink-0 text-[12px] font-semibold text-slate-500">{label}</span>
                        {RATING.map(r => <button key={r} type="button" aria-pressed={ratings[k] === r} onClick={() => setRatings(x => ({ ...x, [k]: r }))} className={`px-3 min-h-[36px] rounded-full text-[13px] border ${ratingCls(r, ratings[k] === r)}`}>{r}</button>)}
                    </div>
                ))}
    </>)
    const footer = aud === 'khach' ? (
        step2 ? <>
            <button onClick={() => setStep2(false)} disabled={!!busy} className="px-4 py-3.5 rounded-xl border border-slate-300 text-slate-700 text-sm font-bold">Xong</button>
            <button onClick={sendPhotos} disabled={!!busy} className="flex-1 py-3.5 rounded-xl bg-emerald-700 text-white text-[15px] font-bold flex items-center justify-center gap-1.5 disabled:opacity-40">
                {busy === 'anh' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}Bước 2: gửi {photoCount} ảnh vào Zalo
            </button>
        </> : <>
            <button onClick={saveOnly} disabled={!!busy || (!items.length && !photoCount)} className="px-4 py-3.5 rounded-xl border border-slate-300 text-slate-700 text-sm font-bold disabled:opacity-40">{busy === 'luu' ? 'Đang lưu…' : 'Lưu'}</button>
            <button onClick={sendClient} disabled={!!busy || !items.some(i => i.text.trim())} className="flex-1 py-3.5 rounded-xl bg-emerald-700 text-white text-[15px] font-bold flex items-center justify-center gap-1.5 disabled:opacity-40">
                {busy === 'khach' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}Lưu & gửi Zalo
            </button>
        </>
    ) : aud === 'congty' ? (<>
        <button onClick={() => sendCompany(false)} disabled={!!busy} className="px-4 py-3 rounded-xl border border-slate-300 text-slate-700 text-sm font-bold disabled:opacity-40">{busy === 'save' ? 'Đang lưu…' : 'Chỉ lưu'}</button>
        <button onClick={() => sendCompany(true)} disabled={!!busy} className="flex-1 py-3 rounded-xl bg-[#7A1216] text-white text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-40">
            {busy === 'congty' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}Lưu & gửi PDF nhật ký
        </button>
    </>) : (
        <button onClick={onClose} className="flex-1 py-3 rounded-xl border border-slate-300 text-slate-700 text-sm font-bold">Xong</button>
    )

    return (<>
        {shoot && <QuickNote projectId={projectId} tasks={tasks} engineerId={engineerId} onClose={() => setShoot(false)}
            onSaved={st => { onSaved(); setMsg(st === 'queued' ? 'Mất sóng — ảnh đã lưu trên máy, có sóng sẽ tự gửi và hiện ở đây.' : 'Đã lưu ảnh — đang gửi lên, vài giây nữa hiện ở mục Ảnh thi công.') }} />}
        <Sheet tall onClose={onClose} title={`Báo cáo ${fmtDay(today)}`} footer={footer}>
            <div className="flex gap-1 p-1 bg-slate-200/70 rounded-xl">
                <TabBtn v="khach" cur={aud} onPick={pickAud} label="Nhật ký" sub="gửi Zalo" />
                <TabBtn v="congty" cur={aud} onPick={pickAud} label="PDF nội bộ" sub="nhật ký ngày" />
                <TabBtn v="doi" cur={aud} onPick={pickAud} label="Lỗi cho đội" sub={`${teams.length} đội · PDF`} />
            </div>
            {msg && <p className="text-sm px-3 py-2 rounded-lg bg-amber-50 text-amber-900 border border-amber-200">{msg}</p>}
            {pend > 0 && <p className="text-sm px-3 py-2 rounded-lg bg-amber-50 text-amber-900 border border-amber-200 flex gap-2"><CloudOff className="w-4 h-4 shrink-0 mt-0.5" />Còn {pend} ghi nhanh chưa gửi (mất sóng). Có sóng app tự gửi, rồi mở lại màn này.</p>}

            {aud === 'khach' && <>
                {step2 && <div className="px-3 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-[14px] text-emerald-900">
                    <b>Chữ đã gửi.</b> Bấm <b>Bước 2</b> ở dưới, chọn lại đúng nhóm Zalo để gửi {photoCount} ảnh.
                </div>}
                <button type="button" onClick={() => setShoot(true)} className="w-full min-h-[56px] rounded-2xl bg-slate-900 text-white text-[16px] font-bold flex items-center justify-center gap-2.5 active:scale-[0.98]">
                    <Camera className="w-6 h-6" />Chụp ảnh thi công
                </button>
                <div className="bg-white rounded-xl border border-slate-200 px-3 py-2.5 space-y-2">
                    <div className="flex items-center gap-1.5">
                        <span className="w-14 shrink-0 text-[12px] font-semibold text-slate-500">Buổi</span>
                        {(['sang', 'chieu', 'ca_ngay'] as Session[]).map(s => (
                            <button key={s} type="button" aria-pressed={session === s} onClick={() => pickSession(s)} className={`px-3 min-h-[36px] rounded-full text-[13px] border ${session === s ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white text-slate-700 border-slate-200'}`}>{SESSION_LABEL[s].replace('buổi ', '').replace('trong ngày', 'cả ngày')}</button>
                        ))}
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="w-14 shrink-0 text-[12px] font-semibold text-slate-500">Tổ đội</span>
                        <div className="flex-1 min-w-0 flex flex-wrap items-center gap-1.5">
                            {[...teamOpts.slice(0, 6), ...crew.filter(t => !teamOpts.slice(0, 6).includes(t))].map(t => <button key={t} type="button" aria-pressed={crew.includes(t)} onClick={() => toggleTeam(t)} className={`shrink-0 px-3 min-h-[36px] rounded-full text-[13px] border ${crew.includes(t) ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white text-slate-700 border-slate-200'}`}>{t}</button>)}
                            {teamType || !teamOpts.length
                                ? <input autoFocus={teamType} value={teamDraft} onChange={e => setTeamDraft(e.target.value)} onBlur={addTeam} onKeyDown={e => { if (e.key === 'Enter') addTeam() }} placeholder="Gõ tên tổ" className="shrink-0 w-32 px-3 min-h-[36px] rounded-full border border-slate-300 text-[13px] bg-white text-slate-900 outline-none" />
                                : <button type="button" onClick={() => setTeamType(true)} className="shrink-0 px-3 min-h-[36px] rounded-full border border-dashed border-slate-300 text-[13px] text-slate-600">+ Khác</button>}
                        </div>
                    </div>
                    {workersBlock}
                    {wxBlock}
                </div>

                <div>
                    <p className="text-[12px] font-bold tracking-wide text-slate-500 mb-1.5">ẢNH THI CÔNG{photoCount ? ` · ${photoCount} ảnh` : ''}{clientPhotos.length ? ' · chạm để bỏ' : ''}</p>
                    {clientPhotos.length > 0 && <PhotoPick photos={clientPhotos} off={offC} setOff={setOffC} />}
                    {extra.length > 0 && <div className="grid grid-cols-4 gap-1.5 mt-1.5">
                        {extra.map(e => <div key={e.url} className="relative aspect-square rounded-lg overflow-hidden border-2 border-emerald-500">
                            <img src={e.url} alt="" className="w-full h-full object-cover" />
                            <button type="button" aria-label="Bỏ ảnh" onClick={() => { URL.revokeObjectURL(e.url); setExtra(l => l.filter(x => x.url !== e.url)) }} className="absolute top-0.5 right-0.5 w-7 h-7 rounded-full bg-rose-600 text-white flex items-center justify-center"><X className="w-4 h-4" /></button>
                        </div>)}
                    </div>}
                    <input ref={pickRef} type="file" accept="image/*" multiple className="hidden" onChange={e => void onPick(e.target.files)} />
                    <button type="button" onClick={() => pickRef.current?.click()} disabled={picking} className="mt-2 w-full min-h-[48px] rounded-xl border border-dashed border-slate-300 bg-white text-sm font-semibold text-slate-700 flex items-center justify-center gap-1.5 disabled:opacity-50">
                        {picking ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}Thêm ảnh từ thư viện
                    </button>
                    {extra.length > 0 && <p className="mt-1 text-[12px] text-slate-500">{extra.length} ảnh thêm · ~{Math.round(extra.reduce((n, e) => n + e.blob.size, 0) / 1024)} KB</p>}
                </div>

                <div>
                    <p className="text-[12px] font-bold tracking-wide text-slate-500 mb-1.5">VIỆC ĐÃ LÀM</p>
                    <div className="bg-white rounded-xl border border-slate-200">
                        {items.map(it => (
                            <div key={it.id} className="px-2.5 py-1.5 border-t border-slate-100 first:border-0">
                              <div className="w-full flex items-center gap-1.5">
                                <AutoText label="Việc đã làm" value={it.text} onChange={v => edit(l => l.map(x => x.id === it.id ? { ...x, text: v } : x))} />
                                <button type="button" aria-expanded={stOpen === it.id} onClick={() => setStOpen(stOpen === it.id ? '' : it.id)}
                                    className={`shrink-0 px-2.5 min-h-[32px] rounded-full text-[12px] border ${it.st === 'Hoàn thành' ? 'bg-emerald-700 text-white border-emerald-700 font-bold' : it.st ? 'bg-amber-100 text-amber-900 border-amber-300 font-bold' : 'bg-white text-slate-500 border-dashed border-slate-300'}`}>{ST_SHORT[it.st] || 'Trạng thái'}</button>
                                <button type="button" aria-label="Bỏ dòng" onClick={() => edit(l => l.filter(x => x.id !== it.id))} className="shrink-0 w-9 h-9 flex items-center justify-center text-slate-400"><X className="w-4 h-4" /></button>
                              </div>
                              {stOpen === it.id && <div className="flex gap-1.5 pb-1.5">
                                {WORK_STATUS.map(st => <button key={st} type="button" aria-pressed={it.st === st} onClick={() => { edit(l => l.map(x => x.id === it.id ? { ...x, st: x.st === st ? '' : st } : x)); setStOpen('') }}
                                    className={`flex-1 px-2 min-h-[36px] rounded-lg text-[12px] border ${it.st === st ? 'bg-slate-900 text-white border-slate-900 font-bold' : 'bg-white text-slate-700 border-slate-200'}`}>{st}</button>)}
                              </div>}
                            </div>
                        ))}
                        <div className="w-full flex items-center gap-1.5 px-2.5 py-1.5 border-t border-slate-100 first:border-0">
                            <input value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { addItem(draft); setDraft('') } }} placeholder={items.length ? 'Gõ thêm việc…' : 'Gõ tên việc (gõ vài chữ sẽ hiện gợi ý)'} className="flex-1 min-w-0 py-2 text-[15px] bg-transparent outline-none" />
                            {draft.trim() ? <button type="button" onClick={() => { addItem(draft); setDraft('') }} className="shrink-0 px-3 min-h-[36px] rounded-lg bg-slate-900 text-white text-[13px] font-bold">Thêm</button> : <VoiceButton label="" onText={t => addItem(t)} />}
                        </div>
                    </div>
                    {match(draft, items.map(i => i.text)).length > 0 && <div className="mt-1 bg-white rounded-xl border border-slate-300 shadow-sm">
                        {match(draft, items.map(i => i.text)).map(n => <button key={n} type="button" onClick={() => { addItem(n); setDraft('') }} className="w-full px-3 py-2.5 text-left text-[14px] text-slate-800 border-t border-slate-100 first:border-0 truncate">{n}</button>)}
                    </div>}
                    {sugToday.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {sugToday.slice(0, 6).map(n => <button key={n} type="button" onClick={() => addItem(n)} className="max-w-full truncate px-3 min-h-[34px] rounded-full border border-slate-200 bg-white text-[13px] text-slate-700">+ {n}</button>)}
                    </div>}
                </div>

                <div>
                    <p className="text-[12px] font-bold tracking-wide text-slate-500 mb-1.5">DỰ KIẾN NGÀY MAI</p>
                    <div className="bg-white rounded-xl border border-slate-200">
                        {tm.map((x, k) => (
                            <div key={k} className="w-full flex items-center gap-1.5 px-2.5 py-1.5 border-t border-slate-100 first:border-0">
                                <AutoText label="Việc ngày mai" value={x} onChange={v => setTm(l => l.map((y, q) => q === k ? v : y))} />
                                <button type="button" aria-label="Bỏ dòng" onClick={() => setTm(l => l.filter((_, q) => q !== k))} className="shrink-0 w-9 h-9 flex items-center justify-center text-slate-400"><X className="w-4 h-4" /></button>
                            </div>
                        ))}
                        <div className="w-full flex items-center gap-1.5 px-2.5 py-1.5 border-t border-slate-100 first:border-0">
                            <input value={tmDraft} onChange={e => setTmDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { addTm(tmDraft); setTmDraft('') } }} placeholder="Gõ việc ngày mai…" className="flex-1 min-w-0 py-2 text-[15px] bg-transparent outline-none" />
                            {tmDraft.trim() ? <button type="button" onClick={() => { addTm(tmDraft); setTmDraft('') }} className="shrink-0 px-3 min-h-[36px] rounded-lg bg-slate-900 text-white text-[13px] font-bold">Thêm</button> : <VoiceButton label="" onText={t => addTm(t)} />}
                        </div>
                    </div>
                    {sugTm.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {sugTm.slice(0, 6).map(n => <button key={n} type="button" onClick={() => addTm('Tiếp tục ' + n.charAt(0).toLowerCase() + n.slice(1))} className="max-w-full truncate px-3 min-h-[34px] rounded-full border border-slate-200 bg-white text-[13px] text-slate-700">+ {n}</button>)}
                    </div>}
                    {match(tmDraft, tm).length > 0 && <div className="mt-1 bg-white rounded-xl border border-slate-300 shadow-sm">
                        {match(tmDraft, tm).map(n => <button key={n} type="button" onClick={() => { addTm(n); setTmDraft('') }} className="w-full px-3 py-2.5 text-left text-[14px] text-slate-800 border-t border-slate-100 first:border-0 truncate">{n}</button>)}
                    </div>}
                </div>

                <div>
                    <div className="flex items-center justify-between mb-1.5"><p className="text-[12px] font-bold tracking-wide text-slate-500">GHI CHÚ / SỰ CỐ · nội bộ, không gửi khách</p><VoiceButton label="" onText={t => setEvents(x => appendSpoken(x, t))} /></div>
                    <textarea value={events} onChange={e => setEvents(e.target.value)} rows={2} placeholder="Gõ vấn đề phát sinh, đề xuất…" className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                </div>
                <div>
                    <p className="text-[12px] font-bold tracking-wide text-slate-500 mb-1.5">TIN SẼ GỬI VÀO ZALO{photoCount ? ` · sau đó ${photoCount} ảnh` : ''}</p>
                    {items.some(i => i.text.trim())
                        ? <div data-preview className="bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2.5 text-[14px] leading-relaxed text-slate-900 whitespace-pre-wrap break-words">{zaloReport({ day: today, session, items, tomorrow: tm })}</div>
                        : <p className="text-[13px] text-slate-500">Chưa có việc nào — thêm việc đã làm ở trên.</p>}
                    {doneTargets().length > 0 && <p className="mt-1.5 text-[12px] text-emerald-800">Khi lưu sẽ tick <b>Xong</b> bên Tiến độ: {doneTargets().map(t => t.name).join('; ')}.</p>}
                    {doneBlocked().length > 0 && <p className="mt-1 text-[12px] text-rose-700">Chưa tick được vì còn lỗi mở: {doneBlocked().map(t => t.name).join('; ')}.</p>}
                    {ticked > 0 && <p className="mt-1 text-[12px] text-emerald-800">Đã tick xong {ticked} hạng mục bên Tiến độ.</p>}
                    <p className="mt-1 text-[12px] text-slate-500">Thợ, thời tiết, tổ đội, ghi chú chỉ lưu vào nhật ký nội bộ, không nằm trong tin này.</p>
                </div>
            </>}

            {aud === 'congty' && <>
                {existing && <p className="text-[13px] text-emerald-700 flex items-center gap-1.5"><CheckCircle2 className="w-4 h-4" />Hôm nay đã có nhật ký — lưu lần này sẽ cập nhật bản đó.</p>}
                <div className="bg-white rounded-xl border border-slate-200 px-3 py-2.5 space-y-2">
                {workersBlock}
                {wxBlock}
                </div>
                <div>
                    <div className="flex items-center justify-between mb-1.5"><p className="text-[12px] font-semibold text-slate-500">Việc đã làm</p><VoiceButton onText={s => setWork(t => appendSpoken(t, s))} /></div>
                    <textarea value={work} onChange={e => setWork(e.target.value)} rows={Math.min(8, Math.max(3, work.split('\n').length + 1))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                </div>
                <div>
                    <div className="flex items-center justify-between mb-1.5"><p className="text-[12px] font-semibold text-slate-500">Sự kiện: vật tư, an toàn, vệ sinh</p><VoiceButton onText={s => setEvents(t => appendSpoken(t, s))} /></div>
                    <textarea value={events} onChange={e => setEvents(e.target.value)} rows={2} placeholder="Tự lấy từ ghi nhanh có nhãn Vật tư / An toàn" className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                </div>
                {(newIssues.length > 0 || waiting.length > 0) && <div className="bg-white rounded-xl border border-slate-200 p-3 text-[13px] space-y-1">
                    {newIssues.length > 0 && <p className="font-semibold text-rose-700">Lỗi mới hôm nay: {newIssues.map(r => defectCode(r.issue)).join(', ')}</p>}
                    {waiting.length > 0 && <p className="font-semibold text-amber-700">Chờ kiểm: {waiting.map(r => defectCode(r.issue)).join(', ')}</p>}
                    <p className="text-slate-500">Tự đưa vào PDF kèm mã lỗi.</p>
                </div>}
                {companyPhotos.length > 0 && <div>
                    <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Ảnh vào PDF — chạm để bỏ ({companyChosen.length}/{companyPhotos.length})</p>
                    <PhotoPick photos={companyPhotos} off={offK} setOff={setOffK} />
                </div>}
                <div>
                    <div className="flex items-center justify-between mb-1.5"><p className="text-[12px] font-semibold text-slate-500">Ngày mai</p><VoiceButton onText={s => setTomorrow(t => appendSpoken(t, s))} /></div>
                    {running.length > 0 && <div className="flex flex-wrap gap-1.5 mb-1.5">
                        {running.map(n => <button key={n} type="button" onClick={() => setTomorrow(t => t.includes(n) ? t : (t.trim() ? t.trim() + '\n' : '') + `• ${n}`)}
                            className="px-2.5 py-1.5 rounded-full text-[13px] border bg-white border-slate-200 text-slate-700">+ {n}</button>)}
                    </div>}
                    <textarea value={tomorrow} onChange={e => setTomorrow(e.target.value)} rows={2} placeholder="Chạm hạng mục ở trên hoặc bấm Nói" className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                </div>
                {onOpenFullDiary && <button type="button" onClick={onOpenFullDiary} className="text-[13px] text-slate-500 underline">Cần thời tiết, khối lượng, checklist? Mở form nhật ký đầy đủ</button>}
            </>}

            {aud === 'doi' && <>
                <p className="text-[12px] text-slate-500">Mỗi đội nhận PDF lỗi đang mở của riêng đội đó (có mã lỗi để nhắn "mã + xong"). Gửi khi cần, không bắt buộc hằng ngày.</p>
                {teams.length === 0 && <p className="text-sm text-slate-500">Không đội nào có lỗi đang mở.</p>}
                <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                    {teams.map(t => (
                        <div key={t.team} className="flex items-center gap-2 px-3 py-2.5">
                            <div className="flex-1 min-w-0">
                                <div className="text-sm font-semibold text-slate-900 truncate">{t.team}</div>
                                <div className="text-[12px] text-slate-500">{t.open} lỗi mở{t.today ? <span className="text-rose-600 font-semibold"> · {t.today} mới hôm nay</span> : ''}</div>
                            </div>
                            <button onClick={() => sendTeam(t.team)} disabled={!!busy} className="px-3 py-2 rounded-lg bg-[#7A1216] text-white text-[13px] font-bold flex items-center gap-1 disabled:opacity-40">
                                {busy === 'doi:' + t.team ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}Gửi PDF
                            </button>
                        </div>
                    ))}
                </div>
            </>}
        </Sheet>
    </>)
}
