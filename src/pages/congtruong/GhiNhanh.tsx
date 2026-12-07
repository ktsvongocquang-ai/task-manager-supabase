import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Camera, CheckCircle2, CloudOff, ImagePlus, Loader2, Send, X } from 'lucide-react'
import type { SupabaseTask } from '../../hooks/useSiteData'
import { supabase } from '../../services/supabase'
import { compressImageToBlob } from '../../utils/imageCompress'
import {
    DEFAULT_FLOORS, allIssues, beforePhotos, computeRow, defectCode, distinctValues, fold, locationOf, splitWorkItems, todayLocal,
    type LogLike,
} from './hangMucLogic'
import { VoiceButton } from './VoiceInput'
import { appendSpoken } from './voiceText'
import { parseNoteText, pendingNotes, saveQuickNote } from './noteStore'
import { buildDiaryPdf } from './diaryPdf'

/**
 * GHI NHANH + GOM BÁO CÁO CUỐI NGÀY.
 * Trong ngày: chụp → bấm nói 1 câu → chạm hạng mục/tầng/nhãn → Lưu (≈10 giây).
 * Cuối ngày: "Gom báo cáo" ráp mọi ghi nhanh + lỗi trong ngày thành nhật ký, gửi Zalo chữ + 1 file PDF ảnh.
 * App chỉ ráp lại đúng những gì người dùng đã chụp/nói — không tự viết thêm.
 */

export type DayLog = LogLike & { entry_mode?: string | null; notes?: string | null; photo_urls?: string[] | null; created_at?: string | null; today_summary?: string | null; tomorrow_plan?: string | null }

const TAGS = ['Đang làm', 'Xong', 'Vật tư về', 'Chờ vật tư', 'Hiện trạng', 'Nghiệm thu', 'Vệ sinh – an toàn']
const MAX_PHOTOS = 4

const lastKey = (p: string) => `dqh.nhanh.last.${p}`
const readLast = (p: string): { task?: string; floor?: string } => { try { return JSON.parse(localStorage.getItem(lastKey(p)) || '{}') } catch { return {} } }
const writeLast = (p: string, v: { task?: string; floor?: string }) => { try { localStorage.setItem(lastKey(p), JSON.stringify(v)) } catch { /* bỏ qua */ } }

const Chips = ({ values, value, onPick }: { values: string[]; value: string; onPick: (v: string) => void }) => (
    <div className="flex flex-wrap gap-1.5">
        {values.map(v => (
            <button key={v} type="button" onClick={() => onPick(fold(v) === fold(value) ? '' : v)}
                className={`px-3 py-2 rounded-full text-sm border ${fold(v) === fold(value) ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-200 text-slate-700'}`}>{v}</button>
        ))}
    </div>
)

const Sheet = ({ title, onClose, children, footer }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) => (
    <div className="fixed inset-0 z-[70] bg-black/50 flex items-end sm:items-center justify-center" onClick={onClose}>
        <div className="bg-slate-50 w-full sm:max-w-lg max-h-[94vh] flex flex-col rounded-t-2xl sm:rounded-2xl" onClick={e => e.stopPropagation()}>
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
    onSwitchToIssue: () => void
    onClose: () => void
}

export const QuickNote = ({ projectId, tasks, engineerId, onSaved, onSwitchToIssue, onClose }: QuickProps) => {
    const today = todayLocal()
    const last = useMemo(() => readLast(projectId), [projectId])
    const [photos, setPhotos] = useState<{ blob: Blob; url: string }[]>([])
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

    // Mở là bật camera luôn (máy nào chặn thì vẫn có nút Chụp to bên dưới)
    useEffect(() => { try { camRef.current?.click() } catch { /* bỏ qua */ } }, [])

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
            try { const blob = await compressImageToBlob(f, 1600, 0.82); setPhotos(p => [...p, { blob, url: URL.createObjectURL(blob) }]) }
            catch { setErr('Không đọc được ảnh, chụp lại giúp.') }
        }
        setBusyPhoto(false)
    }

    const save = async (keepGoing: boolean) => {
        if (!photos.length && !text.trim()) { setErr('Chụp ít nhất 1 ảnh hoặc nói 1 câu.'); return }
        setSaving(true); setErr(''); setNote('')
        const res = await saveQuickNote({
            id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, projectId, date: today,
            text, taskName: task || null, floor: floor || null, tag: tag || null, engineerId: engineerId || null, at: Date.now(),
        }, photos.map(p => p.blob))
        setSaving(false)
        if (res.status === 'error') { setErr('Không lưu được: ' + res.error); return }
        writeLast(projectId, { task, floor })
        onSaved(res.status)
        photos.forEach(p => URL.revokeObjectURL(p.url))
        if (!keepGoing) { onClose(); return }
        setPhotos([]); setText(''); setTag(''); setCount(c => c + 1)
        setNote(res.status === 'queued' ? 'Đã lưu trên máy (mất sóng), có sóng tự gửi.' : 'Đã lưu. Chụp tiếp.')
        setTimeout(() => { try { camRef.current?.click() } catch { /* bỏ qua */ } }, 50)
    }
    const close = () => { photos.forEach(p => URL.revokeObjectURL(p.url)); onClose() }

    return (
        <Sheet onClose={close}
            title={<>Ghi nhanh{count ? <span className="ml-2 text-[12px] font-semibold text-emerald-700">đã lưu {count}</span> : null}</>}
            footer={<>
                <button onClick={() => save(true)} disabled={saving || busyPhoto} className="flex-1 py-3 rounded-xl border border-slate-900 text-slate-900 text-sm font-bold disabled:opacity-40">Lưu & chụp tiếp</button>
                <button onClick={() => save(false)} disabled={saving || busyPhoto} className="flex-1 py-3 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-40">{saving ? 'Đang lưu…' : 'Lưu'}</button>
            </>}>
            {note && <p className="text-sm px-3 py-2 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">{note}</p>}
            <div className="flex gap-2 flex-wrap">
                {photos.map((p, i) => (
                    <div key={p.url} className="relative w-20 h-20 rounded-xl overflow-hidden border border-slate-200">
                        <img src={p.url} alt={`Ảnh ${i + 1}`} className="w-full h-full object-cover" />
                        <button onClick={() => { URL.revokeObjectURL(p.url); setPhotos(x => x.filter(y => y.url !== p.url)) }} className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/60 text-white flex items-center justify-center" aria-label="Bỏ ảnh"><X className="w-3.5 h-3.5" /></button>
                    </div>
                ))}
                {photos.length < MAX_PHOTOS && <>
                    <label className="w-20 h-20 rounded-xl border-2 border-dashed border-slate-400 bg-white flex flex-col items-center justify-center text-[12px] text-slate-700 font-semibold cursor-pointer">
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
                <VoiceButton big label="Bấm để nói" onText={s => setText(t => appendSpoken(t, s))} />
                <textarea value={text} onChange={e => setText(e.target.value)} rows={2} placeholder="VD: ốp xong WC lầu 2, còn 3 viên góc"
                    className="mt-2 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white resize-none" />
            </div>

            <div>
                <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Nhãn</p>
                <Chips values={TAGS} value={tag} onPick={setTag} />
            </div>
            {taskOpts.length > 0 && <div>
                <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Hạng mục</p>
                <Chips values={taskOpts} value={task} onPick={setTask} />
            </div>}
            <div>
                <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Tầng</p>
                <Chips values={floorOpts} value={floor} onPick={setFloor} />
            </div>

            <button type="button" onClick={() => { photos.forEach(p => URL.revokeObjectURL(p.url)); onSwitchToIssue() }}
                className="w-full py-2.5 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 text-sm font-semibold flex items-center justify-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />Đây là lỗi của đội → Chụp lỗi
            </button>
            {err && <p className="text-sm text-rose-600">{err}</p>}
        </Sheet>
    )
}

// ── GOM BÁO CÁO CUỐI NGÀY ──────────────────────────────────────────────────

interface ReportProps {
    projectId: string; projectName: string; authorName?: string; engineerId?: string | null
    tasks: SupabaseTask[]; logs: DayLog[]
    onSaved: () => void
    onOpenFullDiary?: () => void
    onClose: () => void
}

const localDay = (iso?: string | null) => (iso ? todayLocal(new Date(iso)) : '')
const fmtDay = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`
const hhmm = (iso?: string | null) => { if (!iso) return ''; const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

export const DayReport = ({ projectId, projectName, authorName, engineerId, tasks, logs, onSaved, onOpenFullDiary, onClose }: ReportProps) => {
    const today = todayLocal()
    const quick = useMemo(() => logs.filter(l => l.date?.slice(0, 10) === today && (l.entry_mode === 'photo' || l.entry_mode === 'note'))
        .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))), [logs, today])
    const existing = logs.find(l => l.date?.slice(0, 10) === today && (!l.entry_mode || l.entry_mode === 'full'))
    const lastFull = logs.find(l => !l.entry_mode || l.entry_mode === 'full')
    const rows = useMemo(() => allIssues(tasks), [tasks])
    const newIssues = rows.filter(r => localDay(r.issue.createdAt) === today)
    const waiting = rows.filter(r => r.issue.status === 'FIXING')

    const draftSummary = useMemo(() => {
        const groups = new Map<string, string[]>()
        for (const q of quick) {
            const { tags, text } = parseNoteText(q.notes)
            const line = [text, tags.length ? `(${tags.join(', ')})` : ''].filter(Boolean).join(' ')
            if (!line) continue
            const k = q.work_item || ''
            if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(line)
        }
        return [...groups].map(([k, arr]) => `• ${k ? k + ': ' : ''}${arr.join('; ')}`).join('\n')
    }, [quick])

    const [summary, setSummary] = useState(existing?.today_summary || draftSummary)
    const [tomorrow, setTomorrow] = useState(existing?.tomorrow_plan || '')
    const [main, setMain] = useState(String(existing?.main_workers ?? lastFull?.main_workers ?? ''))
    const [sub, setSub] = useState(String(existing?.sub_workers ?? lastFull?.sub_workers ?? ''))
    const allPhotos = useMemo(() => quick.flatMap(q => (q.photo_urls || []).map(url => {
        const { tags, text } = parseNoteText(q.notes)
        return { url, caption: [q.work_item, text || tags.join(', ')].filter(Boolean).join(' · ') + (q.created_at ? ` (${hhmm(q.created_at)})` : '') }
    })), [quick])
    const [off, setOff] = useState<Set<string>>(new Set())
    const [busy, setBusy] = useState<'' | 'save' | 'send'>('')
    const [msg, setMsg] = useState('')
    const [pend, setPend] = useState(0)
    useEffect(() => { let a = true; pendingNotes(projectId).then(l => { if (a) setPend(l.length) }); return () => { a = false } }, [projectId])

    const running = tasks.filter(t => computeRow(t, [], [], today).running).map(t => t.name).slice(0, 6)
    const chosen = allPhotos.filter(p => !off.has(p.url))
    const issueLine = (r: typeof rows[number]) => `• ${defectCode(r.issue.id)} ${r.issue.title || 'Lỗi chưa mô tả'}${locationOf(r.issue) ? ' — ' + locationOf(r.issue) : ''}${r.team ? ' — ' + r.team : ''}`

    const buildText = () => [
        `📋 BÁO CÁO NGÀY ${fmtDay(today)} — ${projectName}`,
        authorName ? `Người báo cáo: ${authorName}` : '',
        (main || sub) ? `👷 Nhân công: chính ${main || 0} · phụ ${sub || 0}` : '',
        summary.trim() ? `\n✔️ Hôm nay:\n${summary.trim()}` : '',
        newIssues.length ? `\n⚠️ Lỗi mới (${newIssues.length}):\n${newIssues.map(issueLine).join('\n')}` : '',
        waiting.length ? `\n🔁 Tổ báo đã sửa, chờ kiểm (${waiting.length}):\n${waiting.map(issueLine).join('\n')}` : '',
        tomorrow.trim() ? `\n📅 Ngày mai:\n${tomorrow.trim()}` : '',
        chosen.length ? `\n📎 ${chosen.length} ảnh trong file PDF đính kèm.` : '',
    ].filter(Boolean).join('\n')

    const save = async (): Promise<boolean> => {
        const names = [...new Set(quick.flatMap(q => splitWorkItems(q.work_item)))]
        const payload = {
            project_id: projectId, date: today, entry_mode: 'full',
            work_item: names.join('; ') || null, today_summary: summary.trim() || null, tomorrow_plan: tomorrow.trim() || null,
            main_workers: main ? Number(main) : null, sub_workers: sub ? Number(sub) : null,
            photo_urls: chosen.slice(0, 6).map(p => p.url), is_issue: newIssues.length > 0,
            notes: newIssues.length ? `Lỗi mới: ${newIssues.map(r => defectCode(r.issue.id)).join(', ')}` : null,
            status: 'pending', engineer_id: engineerId || null,
        }
        const { error } = existing
            ? await supabase.from('daily_logs').update(payload).eq('id', existing.id)
            : await supabase.from('daily_logs').insert(payload)
        if (error) { setMsg('Không lưu được: ' + error.message); return false }
        onSaved()
        return true
    }

    const doSave = async () => { setBusy('save'); setMsg(''); const ok = await save(); setBusy(''); if (ok) onClose() }

    const doSend = async () => {
        setBusy('send'); setMsg('')
        const ok = await save()
        if (!ok) { setBusy(''); return }
        const text = buildText()
        try { await navigator.clipboard?.writeText(text) } catch { /* bỏ qua */ }
        try {
            const files: File[] = []
            if (chosen.length) {
                const extra = newIssues.map(r => ({ url: beforePhotos(r.issue)[0], caption: `${defectCode(r.issue.id)} · ${r.issue.title || 'Lỗi'} · ${r.team}` })).filter(p => !!p.url) as { url: string; caption: string }[]
                const blob = await buildDiaryPdf({
                    projectName, dateLabel: fmtDay(today), author: authorName,
                    sections: [{ title: 'Hôm nay', body: summary }, { title: 'Ngày mai', body: tomorrow }],
                    photos: [...chosen, ...extra],
                })
                const name = `Nhat ky ${projectName} ${today}`.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\w\s-]/g, '').replace(/\s+/g, ' ').trim() + '.pdf'
                files.push(new File([blob], name, { type: 'application/pdf' }))
            }
            const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
            if (nav.share && (!files.length || nav.canShare?.({ files }))) {
                await nav.share(files.length ? { files, text, title: 'Báo cáo thi công' } : { text, title: 'Báo cáo thi công' })
                setBusy(''); onClose(); return
            }
            if (files[0]) { const a = document.createElement('a'); a.href = URL.createObjectURL(files[0]); a.download = files[0].name; document.body.appendChild(a); a.click(); a.remove() }
            setMsg('Đã lưu nhật ký. Máy tính không chia sẻ thẳng được: đã tải PDF về và copy sẵn chữ báo cáo, dán vào Zalo.')
        } catch (e) {
            if (!(e instanceof DOMException && e.name === 'AbortError')) setMsg('Đã lưu nhật ký, nhưng chưa chia sẻ được. Chữ báo cáo đã copy sẵn, dán vào Zalo.')
        }
        setBusy('')
    }

    return (
        <Sheet onClose={onClose} title={`Gom báo cáo ${fmtDay(today)}`}
            footer={<>
                <button onClick={doSave} disabled={!!busy} className="px-4 py-3 rounded-xl border border-slate-300 text-slate-700 text-sm font-bold disabled:opacity-40">{busy === 'save' ? 'Đang lưu…' : 'Chỉ lưu'}</button>
                <button onClick={doSend} disabled={!!busy} className="flex-1 py-3 rounded-xl bg-[#7A1216] text-white text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-40">
                    {busy === 'send' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}Lưu & gửi Zalo{chosen.length ? ` (chữ + PDF ${chosen.length} ảnh)` : ''}
                </button>
            </>}>
            {msg && <p className="text-sm px-3 py-2 rounded-lg bg-amber-50 text-amber-900 border border-amber-200">{msg}</p>}
            {pend > 0 && <p className="text-sm px-3 py-2 rounded-lg bg-amber-50 text-amber-900 border border-amber-200 flex gap-2"><CloudOff className="w-4 h-4 shrink-0 mt-0.5" />Còn {pend} ghi nhanh chưa gửi (mất sóng). Có sóng app tự gửi, rồi mở lại màn này.</p>}
            {existing && <p className="text-[13px] text-emerald-700 flex items-center gap-1.5"><CheckCircle2 className="w-4 h-4" />Hôm nay đã có nhật ký — lưu lần này sẽ cập nhật bản đó.</p>}
            {quick.length === 0 && <p className="text-sm text-slate-500">Hôm nay chưa có ghi nhanh nào. Vẫn gom được từ lỗi trong ngày, hoặc nói nội dung vào ô bên dưới.</p>}

            <div>
                <div className="flex items-center justify-between mb-1.5"><p className="text-[12px] font-semibold text-slate-500">Hôm nay đã làm ({quick.length} ghi nhanh)</p><VoiceButton onText={s => setSummary(t => appendSpoken(t, s))} /></div>
                <textarea value={summary} onChange={e => setSummary(e.target.value)} rows={Math.min(8, Math.max(3, summary.split('\n').length + 1))}
                    className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
            </div>

            <div className="grid grid-cols-2 gap-2">
                <label className="text-[12px] font-semibold text-slate-500">Thợ chính
                    <input inputMode="numeric" value={main} onChange={e => setMain(e.target.value.replace(/\D/g, ''))} className="mt-1 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base bg-white text-slate-900 font-normal" />
                </label>
                <label className="text-[12px] font-semibold text-slate-500">Thợ phụ
                    <input inputMode="numeric" value={sub} onChange={e => setSub(e.target.value.replace(/\D/g, ''))} className="mt-1 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base bg-white text-slate-900 font-normal" />
                </label>
            </div>

            {(newIssues.length > 0 || waiting.length > 0) && <div className="bg-white rounded-xl border border-slate-200 p-3 text-[13px] space-y-1">
                {newIssues.length > 0 && <p className="font-semibold text-rose-700">Lỗi mới hôm nay: {newIssues.map(r => defectCode(r.issue.id)).join(', ')}</p>}
                {waiting.length > 0 && <p className="font-semibold text-amber-700">Chờ kiểm: {waiting.map(r => defectCode(r.issue.id)).join(', ')}</p>}
                <p className="text-slate-500">Tự đưa vào báo cáo, không cần gõ.</p>
            </div>}

            {allPhotos.length > 0 && <div>
                <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Ảnh gửi kèm — chạm để bỏ ({chosen.length}/{allPhotos.length})</p>
                <div className="grid grid-cols-4 gap-1.5">
                    {allPhotos.map(p => {
                        const on = !off.has(p.url)
                        return <button key={p.url} type="button" onClick={() => setOff(s => { const n = new Set(s); if (n.has(p.url)) n.delete(p.url); else n.add(p.url); return n })}
                            className={`relative aspect-square rounded-lg overflow-hidden border-2 ${on ? 'border-emerald-500' : 'border-transparent opacity-35'}`}>
                            <img src={p.url} alt="" className="w-full h-full object-cover" />
                            {on && <CheckCircle2 className="absolute top-1 right-1 w-5 h-5 text-white drop-shadow" />}
                        </button>
                    })}
                </div>
            </div>}

            <div>
                <div className="flex items-center justify-between mb-1.5"><p className="text-[12px] font-semibold text-slate-500">Ngày mai</p><VoiceButton onText={s => setTomorrow(t => appendSpoken(t, s))} /></div>
                {running.length > 0 && <div className="flex flex-wrap gap-1.5 mb-1.5">
                    {running.map(n => <button key={n} type="button" onClick={() => setTomorrow(t => t.includes(n) ? t : (t.trim() ? t.trim() + '\n' : '') + `• ${n}`)}
                        className="px-2.5 py-1.5 rounded-full text-[13px] border bg-white border-slate-200 text-slate-700">+ {n}</button>)}
                </div>}
                <textarea value={tomorrow} onChange={e => setTomorrow(e.target.value)} rows={2} placeholder="Chạm hạng mục ở trên hoặc bấm Nói"
                    className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
            </div>

            {onOpenFullDiary && <button type="button" onClick={onOpenFullDiary} className="text-[13px] text-slate-500 underline">Cần thời tiết, khối lượng, checklist? Mở form nhật ký đầy đủ</button>}
        </Sheet>
    )
}
