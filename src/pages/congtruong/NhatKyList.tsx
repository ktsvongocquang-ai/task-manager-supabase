import { useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, FileDown, Loader2, Pencil, Trash2 } from 'lucide-react'
import { supabase } from '../../services/supabase'
import { appendIssue } from './issueStore'
import { DEFAULT_FLOORS, DUE_DAYS, allIssues, distinctValues, type SiteIssue } from './hangMucLogic'
import { NOTE_TAGS, noteText } from './reportText'
import { VoiceButton } from './VoiceInput'
import { appendSpoken } from './voiceText'
import { PhotoViewer } from './PhotoViewer'
import { HienTruongView } from './HienTruongView'
import { buildDiaryPdf } from './diaryPdf'
import { shareOrDownloadPdf } from './defectPdf'
import { floorOfNote, parseNoteText, photosByFloor, safeFileName, workLines } from './reportText'

/**
 * NHẬT KÝ THI CÔNG — bản gọn: mỗi ngày 1 dòng (đã báo cáo chưa, bao nhiêu ảnh, có lỗi mới không),
 * chạm để xem nội dung + ảnh, nút PDF xuất nhật ký đúng ngày đó (gửi lại công ty/chủ nhà khi cần).
 * Viết báo cáo mới thì dùng nút "Báo cáo" ở tab Lỗi & báo cáo — ở đây chỉ để xem lại.
 */

export interface DiaryLogRow {
    id: string; date: string; entry_mode?: string | null; created_at?: string | null
    notes?: string | null; work_item?: string | null; photo_urls?: string[] | null
    today_summary?: string | null; tomorrow_plan?: string | null
    main_workers?: number | null; sub_workers?: number | null; is_issue?: boolean | null
}

const WD = ['CN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7']
const dayLabel = (d: string) => { const x = new Date(d + 'T00:00:00'); return `${WD[x.getDay()]}, ${d.slice(8, 10)}/${d.slice(5, 7)}` }
const hhmm = (iso?: string | null) => { if (!iso) return ''; const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const isFull = (l: DiaryLogRow) => !l.entry_mode || l.entry_mode === 'full'

type TaskLite = { id: string; name: string; subcontractor?: string | null; issues?: unknown }
interface Props { projectId?: string; projectName: string; author?: string; logs: DiaryLogRow[]; tasks?: TaskLite[]; canWrite?: boolean; onChanged?: () => void; onRefreshTask?: (id: string) => void }

const Chip = ({ on, children, onClick }: { on: boolean; children: React.ReactNode; onClick: () => void }) =>
    <button type="button" onClick={onClick} className={`shrink-0 whitespace-nowrap px-2.5 py-1.5 rounded-full text-[13px] border ${on ? "bg-slate-900 border-slate-900 text-white" : "bg-white border-slate-200 text-slate-700"}`}>{children}</button>

/** 1 ghi nhanh: ảnh + chữ + nhãn. Chạm bút để sửa chữ/nhãn/tầng, xoá, hoặc chuyển thành lỗi giao cho đội. */
const NoteCard = ({ q, tasks, canWrite, onChanged, onRefreshTask, onView }: { q: DiaryLogRow; tasks: TaskLite[]; canWrite: boolean; onChanged?: () => void; onRefreshTask?: (id: string) => void; onView: (urls: string[], caption: string) => void }) => {
    const parsed = parseNoteText(q.notes)
    const floor0 = floorOfNote(q.notes)
    const tag0 = parsed.tags.find(t => NOTE_TAGS.includes(t)) || ''
    const [mode, setMode] = useState<'view' | 'edit' | 'loi'>('view')
    const [text, setText] = useState(parsed.text)
    const [tag, setTag] = useState(tag0)
    const [floor, setFloor] = useState(floor0)
    const [team, setTeam] = useState('')
    const [taskId, setTaskId] = useState(() => tasks.find(t => t.name === q.work_item)?.id || '')
    const [item, setItem] = useState(q.work_item || '')
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState('')
    const [sure, setSure] = useState(false)
    const teams = useMemo(() => distinctValues([...allIssues(tasks as never).map(r => r.issue.team), ...tasks.map(t => t.subcontractor)]).slice(0, 8), [tasks])
    const urls = q.photo_urls || []

    const save = async () => {
        setBusy(true); setErr('')
        const { error } = await supabase.from('daily_logs').update({ notes: noteText({ text, floor: floor || null, tag: tag || null }) || null, work_item: item || null }).eq('id', q.id)
        setBusy(false)
        if (error) { setErr('Không lưu được: ' + error.message); return }
        setMode('view'); onChanged?.()
    }
    const del = async () => {
        if (!sure) { setSure(true); return }
        setBusy(true)
        const { error } = await supabase.from('daily_logs').delete().eq('id', q.id)
        setBusy(false)
        if (error) { setErr('Không xoá được: ' + error.message); return }
        onChanged?.()
    }
    const toIssue = async () => {
        if (!team.trim()) { setErr('Chọn đội chịu trách nhiệm.'); return }
        if (!taskId) { setErr('Chọn hạng mục.'); return }
        if (!text.trim()) { setErr('Ghi mô tả lỗi.'); return }
        setBusy(true); setErr('')
        const due = new Date(); due.setDate(due.getDate() + DUE_DAYS.MEDIUM)
        const issue: SiteIssue = {
            id: `iss-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, title: text.trim(), status: 'OPEN', severity: 'MEDIUM',
            createdAt: new Date().toISOString(), dueDate: due.toISOString().slice(0, 10), team: team.trim(), cause: null,
            floor: floor || null, area: null, photos: urls, photoBefore: urls[0],
        }
        const e1 = await appendIssue(taskId, issue)
        if (e1) { setBusy(false); setErr('Không tạo được lỗi: ' + e1); return }
        // Đã thành lỗi → bỏ khỏi nhật ký để không báo trùng
        await supabase.from('daily_logs').delete().eq('id', q.id)
        setBusy(false)
        onRefreshTask?.(taskId); onChanged?.()
    }

    return (
        <div className="rounded-xl border border-slate-200 p-2">
            <div className="flex gap-2.5">
                {urls[0]
                    ? <button type="button" onClick={() => onView(urls, [parsed.text, floor0, q.work_item].filter(Boolean).join(' · '))} className="relative shrink-0 w-20 h-20 rounded-lg overflow-hidden bg-slate-100">
                        <img src={urls[0]} alt="" loading="lazy" className="w-full h-full object-cover" />
                        {urls.length > 1 && <span className="absolute bottom-0.5 right-0.5 text-[10px] font-bold text-white bg-black/70 rounded px-1">+{urls.length - 1}</span>}
                    </button>
                    : <div className="shrink-0 w-20 h-20 rounded-lg bg-slate-50 border border-dashed border-slate-200 text-[11px] text-slate-400 flex items-center justify-center">Không ảnh</div>}
                <div className="flex-1 min-w-0">
                    <div className={`text-sm ${parsed.text ? 'text-slate-900 font-medium' : 'text-slate-400 italic'}`}>{parsed.text || 'Chưa có mô tả'}</div>
                    <div className="mt-1 flex flex-wrap gap-1 text-[11px]">
                        {floor0 && <span className="px-1.5 py-0.5 rounded bg-[#7A1216]/10 text-[#7A1216] font-semibold">{floor0}</span>}
                        {tag0 && <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">{tag0}</span>}
                        {q.work_item && <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">{q.work_item}</span>}
                        <span className="px-1 py-0.5 text-slate-400">{hhmm(q.created_at)}</span>
                    </div>
                </div>
                {canWrite && mode === 'view' && <button type="button" onClick={() => setMode('edit')} className="shrink-0 w-10 h-10 rounded-lg border border-slate-200 flex items-center justify-center text-slate-600" aria-label="Sửa"><Pencil className="w-4 h-4" /></button>}
            </div>
            {mode !== 'view' && <div className="mt-2 space-y-2">
                <VoiceButton label="Nói" onText={t => setText(x => appendSpoken(x, t))} />
                <textarea value={text} onChange={e => setText(e.target.value)} rows={2} placeholder="Mô tả…" className="w-full px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm resize-none" />
                <div className="flex flex-wrap gap-1.5">{DEFAULT_FLOORS.map(f => <Chip key={f} on={floor === f} onClick={() => setFloor(floor === f ? '' : f)}>{f}</Chip>)}</div>
                {mode === 'edit' && <select value={item} onChange={e => setItem(e.target.value)} className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-base sm:text-sm bg-white">
                    <option value="">Hạng mục: chưa chọn</option>
                    {item && !tasks.some(t => t.name === item) && <option value={item}>{item}</option>}
                    {tasks.map(t => <option key={t.id} value={t.name}>{t.name}</option>)}
                </select>}
                {mode === 'edit' && <div className="flex flex-wrap gap-1.5">{NOTE_TAGS.map(t => <Chip key={t} on={tag === t} onClick={() => setTag(tag === t ? '' : t)}>{t}</Chip>)}</div>}
                {mode === 'loi' && <>
                    <div className="text-[12px] font-semibold text-slate-500">Đội chịu trách nhiệm</div>
                    <div className="flex flex-wrap gap-1.5">{teams.map(t => <Chip key={t} on={team === t} onClick={() => setTeam(t)}>{t}</Chip>)}</div>
                    <input value={team} onChange={e => setTeam(e.target.value)} placeholder="Hoặc gõ tên đội" className="w-full px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm" />
                    <select value={taskId} onChange={e => setTaskId(e.target.value)} className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-base sm:text-sm bg-white">
                        <option value="">Chọn hạng mục…</option>
                        {tasks.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                </>}
                {err && <p className="text-sm text-rose-600">{err}</p>}
                {mode === 'edit' ? <div className="flex gap-1.5">
                    <button onClick={save} disabled={busy} className="flex-1 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-bold disabled:opacity-50">{busy ? 'Đang lưu…' : 'Lưu'}</button>
                    <button onClick={() => { setMode('loi'); setErr('') }} disabled={busy} className="px-3 py-2.5 rounded-lg bg-[#7A1216] text-white text-sm font-bold flex items-center gap-1"><AlertTriangle className="w-4 h-4" />Thành lỗi</button>
                    <button onClick={del} disabled={busy} className={`px-3 py-2.5 rounded-lg border text-sm font-semibold flex items-center gap-1 ${sure ? 'bg-rose-600 border-rose-600 text-white' : 'border-rose-200 text-rose-600'}`}><Trash2 className="w-4 h-4" />{sure ? 'Bấm lần nữa' : 'Xoá'}</button>
                    <button onClick={() => { setMode('view'); setSure(false); setText(parsed.text); setTag(tag0); setFloor(floor0) }} className="px-3 py-2.5 rounded-lg border border-slate-200 text-sm">Huỷ</button>
                </div> : <div className="flex gap-1.5">
                    <button onClick={toIssue} disabled={busy} className="flex-1 py-2.5 rounded-lg bg-[#7A1216] text-white text-sm font-bold disabled:opacity-50">{busy ? 'Đang chuyển…' : 'Chuyển thành lỗi giao đội'}</button>
                    <button onClick={() => setMode('edit')} className="px-3 py-2.5 rounded-lg border border-slate-200 text-sm">Quay lại</button>
                </div>}
            </div>}
        </div>
    )
}

export const NhatKyList = (props: Props) => {
    const [view, setView] = useState<'ngay' | 'hientruong'>('ngay')
    return (
        <div className="space-y-2">
            <div className="flex p-1 bg-slate-100 rounded-full">
                <button onClick={() => setView('ngay')} className={`flex-1 py-1.5 rounded-full text-sm font-semibold ${view === 'ngay' ? 'bg-white shadow text-slate-900' : 'text-slate-500'}`}>Theo ngày</button>
                <button onClick={() => setView('hientruong')} className={`flex-1 py-1.5 rounded-full text-sm font-semibold ${view === 'hientruong' ? 'bg-white shadow text-slate-900' : 'text-slate-500'}`}>Hiện trường theo buổi</button>
            </div>
            {view === 'ngay' ? <NhatKyTheoNgay {...props} /> : <HienTruongView projectId={props.projectId} projectName={props.projectName} logs={props.logs} canWrite={props.canWrite} />}
        </div>
    )
}

const NhatKyTheoNgay = ({ projectName, author, logs, tasks = [], canWrite = false, onChanged, onRefreshTask }: Props) => {
    const [flt, setFlt] = useState('')
    const [find, setFind] = useState('')
    const [viewer, setViewer] = useState<{ urls: string[]; caption: string; note?: DiaryLogRow } | null>(null)
    const days = useMemo(() => {
        const m = new Map<string, { full?: DiaryLogRow; quick: DiaryLogRow[] }>()
        for (const l of logs) {
            const d = String(l.date || '').slice(0, 10)
            if (!d) continue
            if (!m.has(d)) m.set(d, { quick: [] })
            const x = m.get(d)!
            if (isFull(l)) { if (!x.full) x.full = l } else x.quick.push(l)
        }
        return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 60)
            .map(([date, x]) => ({ date, ...x, quick: x.quick.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))) }))
    }, [logs])
    const [open, setOpen] = useState<string | null>(days[0]?.date || null)
    const [busy, setBusy] = useState('')
    const [msg, setMsg] = useState('')

    const pdf = async (d: typeof days[number]) => {
        setBusy(d.date); setMsg('')
        try {
            const f = d.full
            const photos = [
                ...photosByFloor(d.quick.flatMap(q => (q.photo_urls || []).map(url => {
                    const { tags, text } = parseNoteText(q.notes)
                    const floor = floorOfNote(q.notes)
                    return { url, floor, at: q.created_at || '', caption: [q.work_item, text || tags.filter(t => t !== floor).join(', ')].filter(Boolean).join(' · ') + (q.created_at ? ` (${hhmm(q.created_at)})` : '') }
                }))),
                ...(!d.quick.length && f?.photo_urls ? f.photo_urls.map(url => ({ url, caption: '' })) : []),
            ]
            const blob = await buildDiaryPdf({
                projectName, dateLabel: `${d.date.slice(8, 10)}/${d.date.slice(5, 7)}/${d.date.slice(0, 4)}`, author,
                sections: [
                    { title: 'Nhân công', body: f && (f.main_workers || f.sub_workers) ? `Thợ chính ${f.main_workers || 0} · thợ phụ ${f.sub_workers || 0}` : '' },
                    { title: 'Việc đã làm', body: f?.today_summary || workLines(d.quick, { showTags: true }) },
                    { title: 'Ghi chú, sự kiện, lỗi', body: f?.notes || '' },
                    { title: 'Ngày mai', body: f?.tomorrow_plan || '' },
                ].filter(s => s.body.trim()),
                photos,
            })
            const r = await shareOrDownloadPdf(blob, `Nhat ky ${safeFileName(projectName)} ${d.date}.pdf`)
            if (r === 'downloaded') setMsg('Đã tải PDF về máy.')
        } catch (e) { setMsg('Không tạo được PDF: ' + (e instanceof Error ? e.message : '')) }
        setBusy('')
    }

    if (!days.length) return <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-sm text-slate-500">Chưa có nhật ký nào. Trong ngày bấm <b>Ghi nhanh</b>, cuối ngày bấm <b>Báo cáo → Công ty</b>.</div>

    return (
        <div className="space-y-2">
            {viewer && <PhotoViewer urls={viewer.urls} title="Nhật ký" caption={viewer.caption} onClose={() => setViewer(null)}
                {...(canWrite && viewer.note ? (q => ({
                    text: parseNoteText(q.notes).text,
                    onSaveText: async (t: string) => {
                        const p = parseNoteText(q.notes)
                        const { error } = await supabase.from('daily_logs').update({ notes: noteText({ text: t, floor: floorOfNote(q.notes) || null, tag: p.tags.find(x => NOTE_TAGS.includes(x)) || null }) || null }).eq('id', q.id)
                        if (!error) onChanged?.()
                        return error ? error.message : null
                    },
                    onDelete: async (url: string) => {
                        const left = (q.photo_urls || []).filter(u => u !== url)
                        // Ghi nhanh chỉ có 1 ảnh → xoá ảnh là xoá cả ghi nhanh đó
                        const { error } = left.length ? await supabase.from('daily_logs').update({ photo_urls: left }).eq('id', q.id) : await supabase.from('daily_logs').delete().eq('id', q.id)
                        if (!error) onChanged?.()
                        return error ? 'Không xoá được: ' + error.message : null
                    },
                }))(viewer.note) : {})} />}
            <p className="text-[12px] text-slate-500 px-1">Mỗi ghi nhanh: bấm ảnh để xem to, bấm bút để sửa, xoá hoặc chuyển thành lỗi giao đội.</p>
            {msg && <p className="text-sm px-3 py-2 rounded-lg bg-amber-50 text-amber-900 border border-amber-200">{msg}</p>}
            {days.map(d => {
                const nPhotos = d.quick.reduce((n, q) => n + (q.photo_urls?.length || 0), 0) || d.full?.photo_urls?.length || 0
                const isOpen = open === d.date
                return (
                    <div key={d.date} className="bg-white rounded-xl border border-slate-200">
                        <button onClick={() => setOpen(isOpen ? null : d.date)} className="w-full flex items-center gap-2 px-3 py-3 text-left">
                            <div className="flex-1 min-w-0">
                                <div className="text-sm font-bold text-slate-900">{dayLabel(d.date)}</div>
                                <div className="text-[12px] text-slate-500">{d.quick.length} ghi nhanh · {nPhotos} ảnh{d.full?.is_issue ? ' · có lỗi mới' : ''}</div>
                            </div>
                            {d.full
                                ? <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 rounded-full px-2 py-1 flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" />Đã báo cáo</span>
                                : <span className="text-[11px] font-bold text-rose-700 bg-rose-50 rounded-full px-2 py-1">Chưa báo cáo</span>}
                            <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                        </button>
                        {isOpen && <div className="px-3 pb-3 space-y-2 border-t border-slate-100 pt-2">
                            {d.full?.today_summary && <p className="text-[13px] text-slate-700 whitespace-pre-line">{d.full.today_summary}</p>}
                            {d.full?.tomorrow_plan && <p className="text-[13px] text-slate-500 whitespace-pre-line"><b>Ngày mai:</b> {d.full.tomorrow_plan}</p>}
                            {d.quick.length > 0 && (() => {
                                const opts = [...new Set(d.quick.flatMap(q => [floorOfNote(q.notes), ...parseNoteText(q.notes).tags.filter(t => NOTE_TAGS.includes(t)), q.work_item || '']).filter(Boolean))]
                                const kw = find.trim().toLowerCase()
                                const shown = d.quick.filter(q => !kw || `${q.notes || ''} ${q.work_item || ''}`.toLowerCase().includes(kw)).filter(q => !flt || floorOfNote(q.notes) === flt || parseNoteText(q.notes).tags.includes(flt) || q.work_item === flt)
                                return <>
                                    {d.quick.length > 5 && <input value={find} onChange={e => setFind(e.target.value)} placeholder="Tìm trong ghi nhanh…" className="w-full px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm" />}
                                    {opts.length > 1 && <div className="flex gap-1.5 overflow-x-auto pb-1">
                                        <Chip on={!flt} onClick={() => setFlt('')}>Tất cả {d.quick.length}</Chip>
                                        {opts.map(o => <span key={o} className="shrink-0"><Chip on={flt === o} onClick={() => setFlt(flt === o ? '' : o)}>{o}</Chip></span>)}
                                    </div>}
                                    <div className="space-y-1.5">
                                        {shown.map(q => <NoteCard key={q.id + (q.notes || '') + (q.work_item || '')} q={q} tasks={tasks} canWrite={canWrite} onChanged={onChanged} onRefreshTask={onRefreshTask} onView={(urls, caption) => setViewer({ urls, caption, note: q })} />)}
                                    </div>
                                </>
                            })()}
                            {!d.quick.length && nPhotos > 0 && <div className="grid grid-cols-4 gap-1">
                                {(d.full?.photo_urls || []).slice(0, 8).map((u, k, arr) =>
                                    <button key={u} type="button" onClick={() => setViewer({ urls: arr, caption: '' })} className="aspect-square rounded-md overflow-hidden bg-slate-100"><img src={u} alt="" loading="lazy" className="w-full h-full object-cover" /></button>)}
                            </div>}
                            <button onClick={() => pdf(d)} disabled={!!busy} className="w-full py-2.5 rounded-lg bg-slate-900 text-white text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-50">
                                {busy === d.date ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}PDF nhật ký ngày này
                            </button>
                        </div>}
                    </div>
                )
            })}
        </div>
    )
}
