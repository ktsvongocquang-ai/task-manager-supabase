import { useEffect, useMemo, useRef, useState } from 'react'
import { stampImage } from './stampPhoto'
import { AlertTriangle, Camera, CheckCircle2, CloudOff, ImagePlus, Loader2, Send, X } from 'lucide-react'
import type { SupabaseTask } from '../../hooks/useSiteData'
import { supabase } from '../../services/supabase'
import { compressImageToBlob } from '../../utils/imageCompress'
import {
    DEFAULT_FLOORS, allIssues, computeRow, defectCode, distinctValues, fold, splitWorkItems, todayLocal,
    type LogLike,
} from './hangMucLogic'
import { VoiceButton } from './VoiceInput'
import { InAppCamera } from './InAppCamera'
import { canUseInAppCamera, type Shot } from './cameraSupport'
import { appendSpoken } from './voiceText'
import { pendingNotes, saveQuickNote } from './noteStore'
import {
    RATING, RATING_KEYS, WEATHER, defaultRatings, defaultWeather, ratingLine, weatherLine,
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
                <button onClick={onClose} className="w-10 h-10 flex items-center justify-center rounded-lg text-slate-500" aria-label="Đóng"><X className="w-5 h-5" /></button>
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
    /** Chuyển sang form lỗi; kèm ảnh đã chụp (đã gạt "Lỗi") nếu có */
    onSwitchToIssue: (shots?: Shot[]) => void
    onClose: () => void
}

export const QuickNote = ({ projectId, tasks, engineerId, onSaved, onSwitchToIssue, onClose }: QuickProps) => {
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
            if (issues.length) onSwitchToIssue(issues); else onClose()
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
        {cam && <InAppCamera mode="mix" title="Chụp" hint="Bấm chụp rồi nói luôn — VD: ốp xong WC lầu 2" onDone={fromCam}
            onCancel={() => { setCam(false); if (!photos.length && !text.trim()) onClose() }} onUnavailable={() => { camBroken = true; setCam(false) }} />}
        <Sheet onClose={close} lock={photos.length > 0}
            title={<>Ghi nhanh{count ? <span className="ml-2 text-[12px] font-semibold text-emerald-700">đã lưu {count}</span> : null}</>}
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

            <button type="button" onClick={() => { if (photos.length) onSwitchToIssue(photos.map((p, i) => ({ id: `p${i}`, blob: p.blob, url: p.url, text: p.text }))); else onSwitchToIssue() }}
                className="w-full py-2.5 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 text-sm font-semibold flex items-center justify-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />Đây là lỗi của đội → Chụp lỗi
            </button>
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
    const clientPhotos = clientNotes.flatMap(n => (n.photo_urls || []).map(url => ({ url, label: String(n.work_item || '').split(';')[0].trim() })))
    // Việc đã làm: mỗi việc 1 dòng + trạng thái. Lấy từ nhật ký đã lưu hôm nay (nếu có), không thì từ ghi nhanh trong buổi.
    const [items, setItems] = useState<WorkItem[]>(() => { const saved = itemsFromText(existing?.today_summary); return saved.length ? saved : itemsFromNotes(clientNotes) })
    const [clientTouched, setClientTouched] = useState(false)
    const [draft, setDraft] = useState('')
    const [tm, setTm] = useState<string[]>(() => itemsFromText(existing?.tomorrow_plan).map(x => x.text))
    const [tmDraft, setTmDraft] = useState('')
    const edit = (f: (l: WorkItem[]) => WorkItem[]) => { setClientTouched(true); setItems(f) }
    const addItem = (text: string, st = '') => { const t = text.trim(); if (t) edit(l => l.some(x => x.text === t) ? l : [...l, { id: 'm' + Date.now() + Math.random().toString(36).slice(2, 5), text: t, st }]) }
    const cycle = (st: string) => { const k = WORK_STATUS.indexOf(st as typeof WORK_STATUS[number]); return k < 0 ? WORK_STATUS[0] : k === WORK_STATUS.length - 1 ? '' : WORK_STATUS[k + 1] }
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
    const TEAM_KEY = 'dqh.bc.team.' + projectId
    const [team, setTeam] = useState(() => { try { return localStorage.getItem(TEAM_KEY) || '' } catch { return '' } })
    const teamOpts = useMemo(() => [...new Set(tasks.map(t => (t.subcontractor || '').trim()).filter(Boolean))].slice(0, 20), [tasks])
    const [moreSug, setMoreSug] = useState(false)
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

    const reportBody = () => ({ body: items.filter(i => i.text.trim()).map(workItemLine).join('\n'), plan: tm.map(x => x.trim()).filter(Boolean).map(x => '- ' + x).join('\n') })
    /** Lưu nhật ký hôm nay (việc đã làm, ngày mai, nhân công, thời tiết, tổ đội) + đưa ảnh thêm từ máy vào app. */
    const saveReport = async (): Promise<boolean> => {
        const { body, plan } = reportBody()
        setWork(body); setTomorrow(plan)
        try { if (team.trim()) localStorage.setItem(TEAM_KEY, team.trim()) } catch { /* bỏ qua */ }
        const ok = await saveDiary({ work: body, tomorrow: plan })
        const fresh = extra.filter(e => !e.saved)
        if (ok && fresh.length) {
            const r = await saveQuickNote({ id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, projectId, date: today, text: '', taskName: null, floor: null, tag: null, engineerId: engineerId || null, at: Date.now() }, fresh.map(e => e.blob))
            if (r.status !== 'error') { setExtra(l => l.map(e => ({ ...e, saved: true }))); onSaved() }
        }
        return ok
    }
    const saveOnly = async () => { setBusy('luu'); setMsg(''); const ok = await saveReport(); setBusy(''); if (ok) setMsg('Đã lưu nhật ký hôm nay.') }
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
            void supabase.auth.getSession().then(({ data }) => fetch('/api/v1/report/client-sent', {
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
        const firstItems = items.map(i => i.text.trim()).filter(Boolean).slice(0, 2).join(' - ')
        const when = `${fmtDay(today)} · ${SESSION_LABEL[session]}`
        const stamp = async (f: File | null, label: string): Promise<File | null> => {
            if (!f) return null
            try {
                const b = await stampImage(f, { title: [projectName, label || firstItems].filter(Boolean).join(' · '), lines: [when] })
                return new File([b], f.name.replace(/\.[a-z0-9]+$/i, '') + '.jpg', { type: 'image/jpeg' })
            } catch { return f }      // không chèn được chữ thì vẫn gửi ảnh gốc
        }
        const files = [
            ...(await Promise.all(clientChosen.map(async (p, i) => stamp(await urlToFile(p.url, `${safeFileName(projectName)} ${today} ${i + 1}`), p.label)))).filter(Boolean) as File[],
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
    const [main, setMain] = useState(String(existing?.main_workers ?? lastFull?.main_workers ?? ''))
    const [sub, setSub] = useState(String(existing?.sub_workers ?? lastFull?.sub_workers ?? ''))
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
    const saveDiary = async (over?: { work: string; tomorrow: string }): Promise<boolean> => {
        const w = over ? over.work : work, tmo = over ? over.tomorrow : tomorrow
        const names = [...new Set(quick.flatMap(q => splitWorkItems(q.work_item)))]
        const payload = {
            project_id: projectId, date: today, entry_mode: 'full',
            work_item: names.join('; ') || null, today_summary: w.trim() || null, tomorrow_plan: tmo.trim() || null,
            notes: [team.trim() ? `Tổ đội: ${team.trim()}` : '', events.trim() ? `Sự kiện:\n${events.trim()}` : '', newIssues.length ? `Lỗi mới: ${newIssues.map(r => defectCode(r.issue.id)).join(', ')}` : ''].filter(Boolean).join('\n') || null,
            main_workers: main ? Number(main) : null, sub_workers: sub ? Number(sub) : null,
            weather_periods: weather, quality_ratings: ratings,
            photo_urls: companyChosen.slice(0, 6).map(p => p.url), is_issue: newIssues.length > 0,
            status: 'pending', engineer_id: engineerId || null,
        }
        // Lưu lần 2 trong cùng lần mở (trước khi danh sách kịp tải lại) phải cập nhật đúng bản vừa tạo, không tạo bản thứ hai.
        const id = existing?.id || diaryId.current
        let error: { message: string } | null = null
        if (id) ({ error } = await supabase.from('daily_logs').update(payload).eq('id', id))
        else {
            const r = await supabase.from('daily_logs').insert(payload).select('id').single()
            error = r.error
            if (r.data?.id) diaryId.current = r.data.id as string
        }
        if (error) { setMsg('Không lưu được nhật ký: ' + error.message); return false }
        onSaved()
        return true
    }

    const sendCompany = async (share: boolean) => {
        setBusy(share ? 'congty' : 'save'); setMsg('')
        const ok = await saveDiary()
        if (!ok || !share) { setBusy(''); if (ok) setMsg('Đã lưu nhật ký hôm nay.'); return }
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
    const workersBlock = (
                <div className="grid grid-cols-2 gap-2">
                    <label className="text-[12px] font-semibold text-slate-500">Thợ chính
                        <input inputMode="numeric" value={main} onChange={e => setMain(e.target.value.replace(/\D/g, ''))} className="mt-1 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base bg-white text-slate-900 font-normal" />
                    </label>
                    <label className="text-[12px] font-semibold text-slate-500">Thợ phụ
                        <input inputMode="numeric" value={sub} onChange={e => setSub(e.target.value.replace(/\D/g, ''))} className="mt-1 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base bg-white text-slate-900 font-normal" />
                    </label>
                </div>
    )
    const wxBlock = (
                <div className="bg-white rounded-xl border border-slate-200">
                    <button type="button" onClick={() => setWxOpen(v => !v)} className="w-full flex items-center gap-2 px-3 py-2.5 text-left">
                        <span className="flex-1 min-w-0 text-[13px] text-slate-800"><b>Thời tiết:</b> {weatherLine(weather)}<br /><b>Tình hình:</b> {ratingLine(ratings)}</span>
                        <span className="shrink-0 text-[13px] font-semibold text-slate-600">{wxOpen ? 'Xong' : 'Sửa'}</span>
                    </button>
                    {wxOpen && <div className="px-3 pb-3 space-y-2 border-t border-slate-100 pt-2.5">
                        {(['sang', 'chieu'] as const).map(k => (
                            <div key={k} className="flex items-center gap-1.5">
                                <span className="w-20 shrink-0 text-[12px] font-semibold text-slate-500">{k === 'sang' ? 'Sáng' : 'Chiều'}</span>
                                {WEATHER.map(w => <button key={w} type="button" onClick={() => setWeather(x => ({ ...x, [k]: w }))} className={`flex-1 px-3 min-h-[40px] rounded-lg text-sm border ${weather[k] === w ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white text-slate-700 border-slate-200'}`}>{w}</button>)}
                            </div>
                        ))}
                        {RATING_KEYS.map(([k, label]) => (
                            <div key={k} className="flex items-center gap-1.5">
                                <span className="w-20 shrink-0 text-[12px] font-semibold text-slate-500">{label}</span>
                                {RATING.map(r => <button key={r} type="button" onClick={() => setRatings(x => ({ ...x, [k]: r }))} className={`flex-1 px-3 min-h-[40px] rounded-lg text-sm border ${ratings[k] === r ? (r === 'Tốt' ? 'bg-emerald-700 text-white border-emerald-700 font-semibold' : r === 'Kém' ? 'bg-rose-700 text-white border-rose-700 font-semibold' : 'bg-amber-600 text-white border-amber-600 font-semibold') : 'bg-white text-slate-700 border-slate-200'}`}>{r}</button>)}
                            </div>
                        ))}
                    </div>}
                </div>
    )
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

    return (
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
                <div className="flex gap-1.5">
                    {(['sang', 'chieu', 'ca_ngay'] as Session[]).map(s => (
                        <button key={s} type="button" onClick={() => pickSession(s)}
                            className={`px-3.5 min-h-[40px] rounded-full text-sm border ${session === s ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-200 text-slate-700'}`}>{SESSION_LABEL[s].replace('buổi ', '').replace('trong ngày', 'cả ngày')}</button>
                    ))}
                </div>

                <label className="block text-[12px] font-semibold text-slate-500">Tổ đội thi công
                    <input value={team} onChange={e => setTeam(e.target.value)} list="bc-team" placeholder="VD: Tổ ốp lát" className="mt-1 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base bg-white text-slate-900" />
                    <datalist id="bc-team">{teamOpts.map(t => <option key={t} value={t} />)}</datalist>
                </label>
                {workersBlock}
                {wxBlock}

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
                        {picking ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}Thêm ảnh
                    </button>
                    {extra.length > 0 && <p className="mt-1 text-[12px] text-slate-500">{extra.length} ảnh thêm · ~{Math.round(extra.reduce((n, e) => n + e.blob.size, 0) / 1024)} KB</p>}
                </div>

                <div>
                    <p className="text-[12px] font-bold tracking-wide text-slate-500 mb-1.5">VIỆC ĐÃ LÀM · chạm ô bên phải để đổi trạng thái</p>
                    <div className="bg-white rounded-xl border border-slate-200">
                        {items.map(it => (
                            <div key={it.id} className="w-full flex items-center gap-1.5 px-2.5 py-1.5 border-t border-slate-100 first:border-0">
                                <input value={it.text} onChange={e => edit(l => l.map(x => x.id === it.id ? { ...x, text: e.target.value } : x))} className="flex-1 min-w-0 py-2 text-[15px] text-slate-900 bg-transparent outline-none" />
                                <button type="button" onClick={() => edit(l => l.map(x => x.id === it.id ? { ...x, st: cycle(x.st) } : x))}
                                    className={`shrink-0 px-2.5 min-h-[36px] rounded-lg text-[12px] font-bold border ${it.st === 'Hoàn thành' ? 'bg-emerald-700 text-white border-emerald-700' : it.st ? 'bg-amber-100 text-amber-900 border-amber-200' : 'bg-white text-slate-400 border-slate-200'}`}>{it.st || 'Trạng thái'}</button>
                                <button type="button" aria-label="Bỏ dòng" onClick={() => edit(l => l.filter(x => x.id !== it.id))} className="shrink-0 w-9 h-9 flex items-center justify-center text-slate-400"><X className="w-4 h-4" /></button>
                            </div>
                        ))}
                        <div className="w-full flex items-center gap-1.5 px-2.5 py-1.5 border-t border-slate-100 first:border-0">
                            <input value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { addItem(draft); setDraft('') } }} list="bc-task" placeholder={items.length ? 'Thêm việc…' : 'Gõ, chọn hạng mục hoặc bấm Nói'} className="flex-1 min-w-0 py-2 text-[15px] bg-transparent outline-none" />
                            <datalist id="bc-task">{tasks.slice(0, 200).map(t => <option key={t.id} value={t.name} />)}</datalist>
                            {draft.trim() ? <button type="button" onClick={() => { addItem(draft); setDraft('') }} className="shrink-0 px-3 min-h-[36px] rounded-lg bg-slate-900 text-white text-[13px] font-bold">Thêm</button> : <VoiceButton onText={t => addItem(t)} />}
                        </div>
                    </div>
                    {sugToday.length > 0 && <div className="mt-2 bg-white rounded-xl border border-slate-200">
                        <p className="px-3 pt-2 text-[12px] text-slate-500">Hạng mục đang chạy hôm nay (theo bảng tiến độ)</p>
                        {(moreSug ? sugToday : sugToday.slice(0, 3)).map(n => <button key={n} type="button" onClick={() => addItem(n, 'Đang thi công')} className="w-full flex items-center gap-2 px-3 py-2.5 text-left border-t border-slate-100 first:border-0">
                            <span className="flex-1 min-w-0 text-[14px] text-slate-800 truncate">{n}</span><span className="shrink-0 text-[13px] font-bold text-emerald-700">+ Thêm</span>
                        </button>)}
                        {sugToday.length > 3 && <button type="button" onClick={() => setMoreSug(v => !v)} className="w-full py-2 text-[13px] font-semibold text-slate-600 border-t border-slate-100">{moreSug ? 'Thu gọn' : `Xem thêm ${sugToday.length - 3} hạng mục`}</button>}
                    </div>}
                </div>

                <div>
                    <p className="text-[12px] font-bold tracking-wide text-slate-500 mb-1.5">DỰ KIẾN NGÀY MAI (theo bảng tiến độ)</p>
                    <div className="bg-white rounded-xl border border-slate-200">
                        {tm.map((x, k) => (
                            <div key={k} className="w-full flex items-center gap-1.5 px-2.5 py-1.5 border-t border-slate-100 first:border-0">
                                <input value={x} onChange={e => setTm(l => l.map((y, q) => q === k ? e.target.value : y))} className="flex-1 min-w-0 py-2 text-[15px] text-slate-900 bg-transparent outline-none" />
                                <button type="button" aria-label="Bỏ dòng" onClick={() => setTm(l => l.filter((_, q) => q !== k))} className="shrink-0 w-9 h-9 flex items-center justify-center text-slate-400"><X className="w-4 h-4" /></button>
                            </div>
                        ))}
                        {sugTm.slice(0, 4).map(n => <button key={n} type="button" onClick={() => addTm('Tiếp tục ' + n.charAt(0).toLowerCase() + n.slice(1))} className="w-full flex items-center gap-2 px-3 py-2.5 text-left border-t border-slate-100 first:border-0">
                            <span className="flex-1 min-w-0 text-[14px] text-slate-500 truncate">{n}</span><span className="shrink-0 text-[13px] font-bold text-emerald-700">+ Thêm</span>
                        </button>)}
                        <div className="w-full flex items-center gap-1.5 px-2.5 py-1.5 border-t border-slate-100 first:border-0">
                            <input value={tmDraft} onChange={e => setTmDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { addTm(tmDraft); setTmDraft('') } }} placeholder="Thêm việc ngày mai…" className="flex-1 min-w-0 py-2 text-[15px] bg-transparent outline-none" />
                            {tmDraft.trim() ? <button type="button" onClick={() => { addTm(tmDraft); setTmDraft('') }} className="shrink-0 px-3 min-h-[36px] rounded-lg bg-slate-900 text-white text-[13px] font-bold">Thêm</button> : <VoiceButton onText={t => addTm(t)} />}
                        </div>
                    </div>
                </div>

                <div>
                    <div className="flex items-center justify-between mb-1.5"><p className="text-[12px] font-bold tracking-wide text-slate-500">GHI CHÚ / SỰ CỐ · nội bộ, không gửi khách</p><VoiceButton onText={t => setEvents(x => appendSpoken(x, t))} /></div>
                    <textarea value={events} onChange={e => setEvents(e.target.value)} rows={2} placeholder="Vấn đề phát sinh, đề xuất…" className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                </div>
                <p className="text-[12px] text-slate-500">Gửi Zalo 2 bước như giám sát vẫn làm: chữ trước, ảnh sau. Lỗi và mã lỗi không vào tin này.</p>
            </>}

            {aud === 'congty' && <>
                {existing && <p className="text-[13px] text-emerald-700 flex items-center gap-1.5"><CheckCircle2 className="w-4 h-4" />Hôm nay đã có nhật ký — lưu lần này sẽ cập nhật bản đó.</p>}
                {workersBlock}
                {wxBlock}
                <div>
                    <div className="flex items-center justify-between mb-1.5"><p className="text-[12px] font-semibold text-slate-500">Việc đã làm</p><VoiceButton onText={s => setWork(t => appendSpoken(t, s))} /></div>
                    <textarea value={work} onChange={e => setWork(e.target.value)} rows={Math.min(8, Math.max(3, work.split('\n').length + 1))} className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                </div>
                <div>
                    <div className="flex items-center justify-between mb-1.5"><p className="text-[12px] font-semibold text-slate-500">Sự kiện: vật tư, an toàn, vệ sinh</p><VoiceButton onText={s => setEvents(t => appendSpoken(t, s))} /></div>
                    <textarea value={events} onChange={e => setEvents(e.target.value)} rows={2} placeholder="Tự lấy từ ghi nhanh có nhãn Vật tư / An toàn" className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                </div>
                {(newIssues.length > 0 || waiting.length > 0) && <div className="bg-white rounded-xl border border-slate-200 p-3 text-[13px] space-y-1">
                    {newIssues.length > 0 && <p className="font-semibold text-rose-700">Lỗi mới hôm nay: {newIssues.map(r => defectCode(r.issue.id)).join(', ')}</p>}
                    {waiting.length > 0 && <p className="font-semibold text-amber-700">Chờ kiểm: {waiting.map(r => defectCode(r.issue.id)).join(', ')}</p>}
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
    )
}
