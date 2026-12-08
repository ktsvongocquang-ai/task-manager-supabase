import { useEffect, useMemo, useRef, useState } from 'react'
import { Camera, FileDown, ImagePlus, Loader2, Search, X } from 'lucide-react'
import type { SupabaseTask } from '../../hooks/useSiteData'
import { compressImageToBlob } from '../../utils/imageCompress'
import { supabase } from '../../services/supabase'
import {
    CAUSES, DEFAULT_AREAS, DEFAULT_FLOORS, DEFAULT_TEAMS, DEFECT_KINDS, DEFECT_PARTS, DUE_DAYS, NO_TEAM, allIssues, beforePhotos, composeTitle, computeRow,
    detectKindPart, distinctValues, filterIssues, fold, isVagueDetail, isWaitingCheck, issueTag, locationOf, nextIssueNo, teamSummary, todayLocal,
    type IssueCause, type IssueFilter, type SiteIssue,
} from './hangMucLogic'
import { buildDefectPdf, pdfFileName, shareOrDownloadPdf } from './defectPdf'
import { saveIssue } from './issueStore'
import { VoiceButton } from './VoiceInput'
import { InAppCamera } from './InAppCamera'
import { canUseInAppCamera, groupIndex, type Shot } from './cameraSupport'
import { appendSpoken } from './voiceText'


/**
 * LỖI — chụp lỗi tại công trình và lọc lỗi theo đội / hạng mục / tầng.
 * Luồng chụp: Ảnh + nói → Loại lỗi + Cấu kiện (app tự nhận từ lời nói) → Tầng → Khu vực → Đội → Hạng mục → Lưu.
 * Tên lỗi app tự ghép: "#Số · Tầng · Khu vực — Loại lỗi + Cấu kiện, chi tiết" (VD "#12 · Lầu 2 · WC master — Bộp gạch nền, 2 viên sát cửa").
 * App nhớ tầng/khu vực/đội lần trước, nên đi tiếp trong cùng khu chỉ cần chụp + Lưu.
 */

const MAX_PHOTOS = 30

const lastKey = (projectId: string) => `dqh.loi.last.${projectId}`
type Last = { floor?: string; area?: string; team?: string }
const readLast = (projectId: string): Last => { try { return JSON.parse(localStorage.getItem(lastKey(projectId)) || '{}') } catch { return {} } }
const writeLast = (projectId: string, v: Last) => { try { localStorage.setItem(lastKey(projectId), JSON.stringify(v)) } catch { /* bỏ qua */ } }

const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return todayLocal(d) }

/** Tên tổ đội / thầu phụ đã khai báo trong hệ thống (bảng construction_subcontractors) — tải 1 lần. */
let subNamesCache: string[] | null = null
const useSubcontractorNames = () => {
    const [names, setNames] = useState<string[]>(subNamesCache || [])
    useEffect(() => {
        if (subNamesCache) return
        let alive = true
        ;(async () => {
            const { data } = await supabase.from('construction_subcontractors').select('name')
            subNamesCache = (data || []).map((r: { name?: string | null }) => String(r.name || '').trim()).filter(Boolean)
            if (alive) setNames(subNamesCache)
        })()
        return () => { alive = false }
    }, [])
    return names
}

const useIssueOptions = (tasks: SupabaseTask[]) => {
    const subs = useSubcontractorNames()
    return useMemo(() => {
        const rows = allIssues(tasks)
        return {
            floors: distinctValues(rows.map(r => r.issue.floor), DEFAULT_FLOORS),
            areas: distinctValues(rows.map(r => r.issue.area), DEFAULT_AREAS),
            // Đội hiện sẵn: chỉ các đội đã nhập ở công trình này (đã ghi lỗi, hoặc gán cho hạng mục). Không bày danh sách mặc định.
            teams: distinctValues([...rows.map(r => r.issue.team), ...tasks.map(t => t.subcontractor)]),
            // Gõ tên đội mới thì gợi ý từ danh bạ tổ đội + danh sách tổ quen
            teamSuggest: distinctValues([...subs], DEFAULT_TEAMS),
        }
    }, [tasks, subs])
}

const Chips = ({ values, value, onPick, max = 10 }: { values: string[]; value: string; onPick: (v: string) => void; max?: number }) => (
    <div className="flex flex-wrap gap-1.5">
        {values.slice(0, max).map(v => (
            <button key={v} type="button" onClick={() => onPick(fold(v) === fold(value) ? '' : v)}
                className={`px-3 py-2 rounded-full text-sm border ${fold(v) === fold(value) ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-200 text-slate-700'}`}>{v}</button>
        ))}
    </div>
)

interface CaptureProps {
    projectId: string
    tasks: SupabaseTask[]
    /** Mở từ chi tiết 1 hạng mục → hạng mục đã biết, không hỏi lại. */
    fixedTask?: SupabaseTask | null
    /** Gọi sau mỗi lần lưu: 'sent' = đã lên hệ thống, 'queued' = mất sóng, đang chờ gửi. */
    onSaved: (taskId: string, status: 'sent' | 'queued') => void
    onClose: () => void
    projectName?: string
    authorName?: string
}

type LocalPhoto = { blob: Blob; url: string; text?: string }
/** Máy không mở được camera trong app (đã thử) → dùng camera của máy. */
let camBroken = false
/** Lỗi đã lưu trong đợt chụp này — giữ ảnh trên máy để ra ngay 1 file PDF, khỏi chờ tải lên. */
type BatchItem = { taskName: string; issue: SiteIssue; urls: string[] }

export const CaptureIssue = ({ projectId, projectName = '', authorName, tasks, fixedTask, onSaved, onClose }: CaptureProps) => {
    const today = todayLocal()
    const opts = useIssueOptions(tasks)
    const last = useMemo(() => readLast(projectId), [projectId])
    const [photos, setPhotos] = useState<LocalPhoto[]>([])
    const [busyPhoto, setBusyPhoto] = useState(false)
    const [floor, setFloor] = useState(last.floor || '')
    const [area, setArea] = useState(last.area || '')
    const [team, setTeam] = useState(fixedTask?.subcontractor || last.team || '')
    const [taskId, setTaskId] = useState(fixedTask?.id || '')
    const [taskQ, setTaskQ] = useState('')
    const [title, setTitle] = useState('')
    const [kindPick, setKindPick] = useState('')
    const [partPick, setPartPick] = useState('')
    const [severity, setSeverity] = useState<'LOW' | 'HIGH'>('LOW')
    const [due, setDue] = useState(addDays(today, DUE_DAYS.LOW))
    const [dueTouched, setDueTouched] = useState(false)
    const [cause, setCause] = useState<IssueCause | ''>('')
    const [saving, setSaving] = useState(false)
    const [err, setErr] = useState('')
    const [savedCount, setSavedCount] = useState(0)
    const [note, setNote] = useState('')
    const [batch, setBatch] = useState<BatchItem[]>([])
    const [pdfBusy, setPdfBusy] = useState(false)
    const [doneView, setDoneView] = useState(false)
    const camRef = useRef<HTMLInputElement>(null)
    const titleRef = useRef<HTMLTextAreaElement>(null)
    // Mở là bật máy ảnh trong app (chụp + nói trên 1 màn); không được thì camera của máy
    const [cam, setCam] = useState(() => !camBroken && canUseInAppCamera())
    useEffect(() => { if (camBroken || !canUseInAppCamera()) try { camRef.current?.click() } catch { /* bỏ qua */ } }, [])
    const openCam = () => { if (!camBroken && canUseInAppCamera()) setCam(true); else try { camRef.current?.click() } catch { /* bỏ qua */ } }
    const fromCam = (shots: Shot[]) => {
        setCam(false)
        if (shots.length) setPhotos(p => [...p, ...shots.map(x => ({ blob: x.blob, url: x.url, text: x.text }))])
    }

    // Ảnh chỉ nén và giữ trên máy — tải lên lúc Lưu (mất sóng thì vào hàng chờ), không bắt chờ mạng lúc chụp.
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
    const removePhoto = (url: string) => { URL.revokeObjectURL(url); setPhotos(p => p.filter(x => x.url !== url)) }

    const runningOfTeam = (t: string) => tasks.filter(x => !!t && fold(x.subcontractor) === fold(t) && computeRow(x, [], [], today).running)
    const chooseTeam = (t: string) => {
        setTeam(t)
        if (fixedTask) return
        const mine = runningOfTeam(t)
        // Đội chỉ có đúng 1 việc đang chạy → tự chọn hạng mục, đỡ 1 chạm
        if (mine.length === 1) setTaskId(mine[0].id)
        else if (taskId && !tasks.some(x => x.id === taskId && fold(x.subcontractor) === fold(t))) setTaskId('')
    }
    const chooseSeverity = (v: 'LOW' | 'HIGH') => { setSeverity(v); if (!dueTouched) setDue(addDays(today, DUE_DAYS[v])) }

    // Hạng mục gợi ý: của đội vừa chọn trước, rồi các hạng mục đang làm
    const taskChoices = (() => {
        const q = fold(taskQ)
        const scored = tasks.map(t => {
            const r = computeRow(t, [], [], today)
            const sameTeam = !!team && fold(t.subcontractor) === fold(team)
            return { t, score: (sameTeam ? 2 : 0) + (r.running ? 1 : 0) - (r.done ? 1 : 0) }
        })
        return scored.filter(x => !q || fold(x.t.name).includes(q) || fold(x.t.subcontractor).includes(q))
            .sort((a, b) => b.score - a.score).slice(0, q ? 20 : 8).map(x => x.t)
    })()
    const task = tasks.find(t => t.id === taskId) || null

    /** Ảnh chụp bằng máy ảnh trong app có lời nói riêng: mỗi ảnh có lời = 1 lỗi; ảnh không nói gì đi kèm lỗi ngay trước nó. */
    const groups = useMemo(() => {
        const idx = groupIndex(photos.map(p => p.text || ''))
        const g: { photos: LocalPhoto[]; text: string }[] = []
        photos.forEach((p, i) => {
            if (!g[idx[i]]) g[idx[i]] = { photos: [], text: '' }
            g[idx[i]].photos.push(p)
            if ((p.text || '').trim() && !g[idx[i]].text) g[idx[i]].text = (p.text || '').trim()
        })
        return g
    }, [photos])

    const autoKP = useMemo(() => detectKindPart([title, ...photos.map(p => p.text || '')].join(' ')), [title, photos])

    const save = async (keepGoing: boolean) => {
        if (!team.trim()) { setErr('Chọn đội chịu trách nhiệm — lỗi không có đội thì không ai sửa.'); return }
        if (!task) { setErr('Chọn hạng mục của lỗi.'); return }
        if (!photos.length) { setErr('Chụp ít nhất 1 ảnh lỗi.'); return }
        if (!floor.trim()) { setErr('Chọn tầng — thợ cần biết lỗi ở tầng nào.'); return }
        if (!area.trim()) { setErr('Chọn hoặc gõ khu vực (VD WC master, sảnh) — thợ cần tìm ra đúng chỗ.'); return }
        // Mỗi lỗi: loại + cấu kiện lấy từ nút đã chạm, không chạm thì app đoán từ lời nói của ảnh đó.
        const named = groups.map(g => {
            const own = groups.length > 1 ? (g.text || '') : [title.trim(), g.text].filter(Boolean).filter((x, i, arr) => arr.indexOf(x) === i).join(', ')
            const det = detectKindPart(own)
            const kind = groups.length > 1 ? (det.kind || kindPick) : (kindPick || det.kind || '')
            const part = groups.length > 1 ? (det.part || partPick) : (partPick || det.part || '')
            const detail = isVagueDetail(own) ? '' : own   // "sửa lại nha" không giúp thợ → bỏ, tên vẫn đủ nhờ loại + cấu kiện
            return { kind, part, detail }
        })
        const miss = named.findIndex(n => !n.kind || !n.part)
        if (miss >= 0) { setErr((groups.length > 1 ? `Lỗi ${miss + 1}: ` : '') + (!named[miss].kind ? 'chọn Loại lỗi (Bộp, Nứt…)' : 'chọn Cấu kiện (Tường, Gạch nền…)') + ' — hoặc nói rõ, VD "gạch nền bộp 2 viên".'); return }
        let no = nextIssueNo([...allIssues(tasks).map(r => r.issue), ...batch.map(b => b.issue)])
        setSaving(true); setErr(''); setNote('')
        let nextBatch = [...batch]
        let status: 'sent' | 'queued' = 'sent'
        for (const [gi, g] of groups.entries()) {
            const n = named[gi]
            const issue: SiteIssue = {
                id: `iss-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                title: composeTitle(n.kind, n.part, n.detail), kind: n.kind, part: n.part, detail: n.detail || null, no: no++, status: 'OPEN', severity, createdAt: new Date().toISOString(),
                dueDate: due || null, team: team.trim(), cause: cause || null,
                floor: floor.trim() || null, area: area.trim() || null,
            }
            const res = await saveIssue({ projectId, taskId: task.id, taskName: task.name, issue, blobs: g.photos.map(p => p.blob) })
            if (res.status === 'error') { setSaving(false); setBatch(nextBatch); setErr('Không lưu được: ' + res.error); return }
            if (res.status === 'queued') status = 'queued'
            const urls = g.photos.map(p => p.url)
            nextBatch = [...nextBatch, { taskName: task.name, issue: { ...issue, photos: urls }, urls }]
            // bỏ ảnh đã lưu khỏi danh sách (lỗi giữa chừng thì phần chưa lưu vẫn còn)
            setPhotos(ps => ps.filter(p => !urls.includes(p.url)))
        }
        setSaving(false)
        setBatch(nextBatch)
        writeLast(projectId, { floor, area, team })
        onSaved(task.id, status)
        // Đã chụp hàng loạt (≥2 lỗi) mà bấm Lưu → không đóng, chờ xuất PDF cả đợt.
        if (!keepGoing && nextBatch.length < 2) { nextBatch.forEach(b => b.urls.forEach(u => URL.revokeObjectURL(u))); onClose(); return }
        // Lưu & chụp tiếp: giữ tầng, khu vực, đội, hạng mục — chỉ xoá ảnh và mô tả (ảnh giữ lại cho PDF đợt này)
        setTitle(''); setKindPick(''); setPartPick(''); setCause(''); setSavedCount(n => n + groups.length)
        setNote(keepGoing ? (status === 'queued' ? 'Đã lưu trên máy — mất sóng, sẽ tự gửi khi có sóng.' : `Đã lưu ${groups.length > 1 ? groups.length + ' lỗi' : ''}. Chụp lỗi tiếp theo.`) : `Đã lưu ${nextBatch.length} lỗi. Bấm "Xuất PDF" để gửi 1 file cho cả đợt.`)
        if (keepGoing) setTimeout(openCam, 50)
        else { setNote(''); setDoneView(true) }
    }

    const close = () => { photos.forEach(p => URL.revokeObjectURL(p.url)); batch.forEach(b => b.urls.forEach(u => URL.revokeObjectURL(u))); onClose() }

    /** 1 file PDF cho cả đợt chụp lỗi (mỗi lỗi có mã, ảnh, vị trí, đội). */
    const exportBatch = async () => {
        if (!batch.length) return
        setPdfBusy(true); setErr('')
        try {
            const teams = [...new Set(batch.map(b => b.issue.team || ''))]
            const label = teams.length === 1 && teams[0] ? teams[0] : 'Đợt kiểm ' + new Date().toTimeString().slice(0, 5)
            const blob = await buildDefectPdf({
                projectName, team: label, today, author: authorName,
                items: batch.map((b, i) => ({ no: i + 1, taskName: b.taskName, issue: b.issue, team: teams.length > 1 ? (b.issue.team || undefined) : undefined })),
            })
            const r = await shareOrDownloadPdf(blob, pdfFileName(projectName, label, today))
            setNote(r === 'downloaded' ? 'Đã tải PDF về máy.' : `Đã tạo PDF ${batch.length} lỗi.`)
        } catch (e) { setErr(e instanceof Error ? e.message : 'Không tạo được PDF.') }
        finally { setPdfBusy(false) }
    }

    return (
        <>
        {doneView && <div className="fixed inset-0 z-[75] bg-black/50 flex items-end sm:items-center justify-center">
            <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl p-4 pb-[max(env(safe-area-inset-bottom),16px)] space-y-3">
                <div className="text-lg font-bold text-slate-900">Đã lưu {batch.length} lỗi{team ? ` – ${team}` : ''}</div>
                <div className="max-h-[40vh] overflow-y-auto space-y-1.5">
                    {batch.map(b => <div key={b.issue.id} className="flex items-center gap-2 text-sm">
                        {b.urls[0] && <img src={b.urls[0]} alt="" className="w-10 h-10 rounded object-cover shrink-0" />}
                        <span className="text-[11px] font-bold text-white bg-[#7A1216] rounded px-1.5 py-0.5">{issueTag(b.issue)}</span>
                        <span className="flex-1 min-w-0 truncate text-slate-800">{locationOf(b.issue)} — {b.issue.title}</span>
                        {b.urls.length > 1 && <span className="text-[11px] text-slate-500">{b.urls.length} ảnh</span>}
                    </div>)}
                </div>
                {err && <p className="text-sm text-rose-600">{err}</p>}
                {note && <p className="text-sm text-emerald-700">{note}</p>}
                <button onClick={exportBatch} disabled={pdfBusy} className="w-full py-4 rounded-xl bg-[#7A1216] text-white text-base font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                    {pdfBusy ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileDown className="w-5 h-5" />}Gửi PDF {batch.length} lỗi cho đội
                </button>
                <div className="flex gap-2">
                    <button onClick={() => { setDoneView(false); setNote(''); openCam() }} className="flex-1 py-3 rounded-xl border border-slate-300 text-sm font-semibold text-slate-800">Chụp tiếp</button>
                    <button onClick={close} className="flex-1 py-3 rounded-xl bg-slate-900 text-white text-sm font-semibold">Xong</button>
                </div>
            </div>
        </div>}
        {cam && <InAppCamera title="Chụp lỗi" mode="loi" hint="Bấm chụp rồi nói lỗi luôn — VD: gạch bộp 2 viên sát cửa" onDone={fromCam}
            onCancel={() => setCam(false)} onUnavailable={() => { camBroken = true; setCam(false) }} />}
        <div className="fixed inset-0 z-[70] bg-black/50 flex items-end sm:items-center justify-center" onClick={close}>
            <div className="bg-slate-50 w-full sm:max-w-lg max-h-[94vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl" onClick={e => e.stopPropagation()}>
                <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-4 py-3 flex items-center gap-2">
                    <div className="flex-1 font-bold text-slate-900">Chụp lỗi{fixedTask ? ` · ${fixedTask.name}` : ''}{savedCount ? <span className="ml-2 text-[12px] font-semibold text-emerald-700">đã lưu {savedCount}</span> : null}</div>
                    <button onClick={close} className="w-10 h-10 flex items-center justify-center rounded-lg text-slate-500" aria-label="Đóng"><X className="w-5 h-5" /></button>
                </div>

                <div className="p-4 space-y-4">
                    {note && <p className="text-sm px-3 py-2 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">{note}</p>}
                    {/* 1. Ảnh */}
                    {groups.length > 1 && <p className="text-[13px] font-semibold text-[#7A1216]">Sẽ lưu thành {groups.length} lỗi ({photos.length} ảnh) — ảnh không có chữ đi kèm lỗi bên cạnh.</p>}
                    <div className="flex gap-2 flex-wrap">
                        {photos.map((p, i) => (
                            <div key={p.url} className="relative w-24 h-24 rounded-xl overflow-hidden border border-slate-200">
                                <img src={p.url} alt={`Ảnh lỗi ${i + 1}`} className="w-full h-full object-cover" />
                                {p.text && <span className="absolute inset-x-0 bottom-0 bg-black/65 text-white text-[10px] leading-tight px-1 py-0.5 line-clamp-2">{p.text}</span>}
                                <button onClick={() => removePhoto(p.url)} className="absolute top-1 right-1 w-7 h-7 rounded-full bg-black/60 text-white flex items-center justify-center" aria-label="Bỏ ảnh"><X className="w-4 h-4" /></button>
                            </div>
                        ))}
                        {photos.length < MAX_PHOTOS && <>
                            <label onClick={e => { if (!camBroken && canUseInAppCamera()) { e.preventDefault(); setCam(true) } }} className="w-24 h-24 rounded-xl border-2 border-dashed border-[#7A1216]/40 bg-white flex flex-col items-center justify-center text-[12px] text-[#7A1216] font-semibold cursor-pointer">
                                {busyPhoto ? <Loader2 className="w-6 h-6 animate-spin" /> : <><Camera className="w-6 h-6 mb-1" />Chụp</>}
                                <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={e => { pick(e.target.files); e.target.value = '' }} />
                            </label>
                            {photos.length === 0 && <label className="w-24 h-24 rounded-xl border border-dashed border-slate-300 bg-white flex flex-col items-center justify-center text-[12px] text-slate-500 cursor-pointer">
                                <ImagePlus className="w-6 h-6 mb-1" />Thư viện
                                <input type="file" accept="image/*" multiple hidden onChange={e => { pick(e.target.files); e.target.value = '' }} />
                            </label>}
                        </>}
                    </div>

                    {/* 2. Nói mô tả ngay sau khi chụp — nút to, như Ghi nhanh */}
                    <div>
                        <VoiceButton key={savedCount} big label="Bấm để nói lỗi — VD: gạch nền bộp 2 viên sát cửa" onText={s => setTitle(t => appendSpoken(t, s))} onFallback={() => titleRef.current?.focus()} />
                        <textarea ref={titleRef} value={title} onChange={e => setTitle(e.target.value)} rows={2} placeholder="Chi tiết: số lượng, chỗ cụ thể — VD: 2 viên sát cửa"
                            className="mt-2 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white resize-none" />
                        {isVagueDetail(title) && <p className="mt-1 text-[12px] text-amber-700">Câu này chưa nói lỗi gì — app sẽ đặt tên theo Loại lỗi + Cấu kiện bên dưới. Nói thêm số lượng, chỗ cụ thể càng tốt.</p>}
                    </div>

                    {/* Tên lỗi = Loại + Cấu kiện (bắt buộc). Nói "gạch nền bộp" là app tự chọn sẵn. */}
                    <div>
                        <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Loại lỗi <span className="text-rose-600">*</span>{!kindPick && autoKP.kind && <span className="ml-1 font-normal text-emerald-700">· app nhận: {autoKP.kind}</span>}</p>
                        <Chips values={DEFECT_KINDS} value={kindPick || autoKP.kind || ''} onPick={setKindPick} max={20} />
                    </div>
                    <div>
                        <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Cấu kiện <span className="text-rose-600">*</span>{!partPick && autoKP.part && <span className="ml-1 font-normal text-emerald-700">· app nhận: {autoKP.part}</span>}</p>
                        <Chips values={DEFECT_PARTS} value={partPick || autoKP.part || ''} onPick={setPartPick} max={20} />
                    </div>
                    {groups.length <= 1 && (kindPick || autoKP.kind) && (partPick || autoKP.part) && <p className="text-[13px] px-3 py-2 rounded-lg bg-white border border-slate-200 text-slate-800">
                        Tên lỗi: <b>{[floor, area].filter(Boolean).join(' · ') || '…'} — {composeTitle(kindPick || autoKP.kind, partPick || autoKP.part, isVagueDetail(title) ? '' : title)}</b></p>}

                    {/* 2. Đội (bắt buộc) */}
                    <div>
                        <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Đội chịu trách nhiệm <span className="text-rose-600">*</span></p>
                        {opts.teams.length > 0 && <Chips values={opts.teams} value={team} onPick={chooseTeam} max={6} />}
                        <input value={team} onChange={e => chooseTeam(e.target.value)} list="dqh-teams" placeholder={opts.teams.length ? 'Đội khác: gõ tên đội / NCC' : 'Gõ tên đội / NCC'}
                            className="mt-1.5 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                        <datalist id="dqh-teams">{opts.teamSuggest.map(t => <option key={t} value={t} />)}</datalist>
                    </div>

                    {/* 3. Vị trí: tầng + khu vực (nhớ lần trước) */}
                    <div>
                        <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Tầng <span className="text-rose-600">*</span></p>
                        <Chips values={opts.floors} value={floor} onPick={setFloor} />
                    </div>
                    <div>
                        <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Khu vực <span className="text-rose-600">*</span></p>
                        <input value={area} onChange={e => setArea(e.target.value)} placeholder="VD: WC master, sảnh, cầu thang bậc 3…" list="dqh-areas"
                            className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                        <datalist id="dqh-areas">{opts.areas.map(a => <option key={a} value={a} />)}</datalist>
                        <div className="mt-1.5"><Chips values={opts.areas} value={area} onPick={setArea} max={10} /></div>
                    </div>

                    {/* 4. Hạng mục (tự chọn nếu đội chỉ có 1 việc đang chạy) */}
                    {!fixedTask && (
                        <div>
                            <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Hạng mục <span className="text-rose-600">*</span> {task && <span className="text-slate-900">· {task.name}</span>}</p>
                            {!task ? (
                                <>
                                    <div className="relative mb-1.5">
                                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                                        <input value={taskQ} onChange={e => setTaskQ(e.target.value)} placeholder="Tìm hạng mục…"
                                            className="w-full pl-9 pr-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                                    </div>
                                    <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                                        {taskChoices.map(t => <button key={t.id} type="button" onClick={() => setTaskId(t.id)} className="w-full text-left px-3 py-2.5 flex items-center gap-2">
                                            <span className="flex-1 min-w-0 text-sm text-slate-800 truncate">{t.name}</span>
                                            {t.subcontractor && <span className="text-[11px] text-slate-400 truncate max-w-[40%]">{t.subcontractor}</span>}
                                        </button>)}
                                        {taskChoices.length === 0 && <p className="px-3 py-2.5 text-sm text-slate-500">Không tìm thấy.</p>}
                                    </div>
                                </>
                            ) : <button type="button" onClick={() => setTaskId('')} className="text-[13px] text-[#7A1216] font-semibold">Đổi hạng mục</button>}
                            {task && team && task.subcontractor && fold(task.subcontractor) !== fold(team) && <p className="mt-1 text-[12px] text-amber-700">Hạng mục này của <b>{task.subcontractor}</b>, không phải {team}. Kiểm tra lại đội hoặc hạng mục.</p>}
                        </div>
                    )}

                    {/* 5. Mức độ → hạn sửa */}
                    <div>
                        <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Mức độ</p>
                        <div className="grid grid-cols-2 gap-2">
                            {([['LOW', `Nhẹ · sửa trong ${DUE_DAYS.LOW} ngày`], ['HIGH', `Nặng · làm lại, ${DUE_DAYS.HIGH} ngày`]] as const).map(([v, label]) => (
                                <button key={v} type="button" onClick={() => chooseSeverity(v)}
                                    className={`py-2.5 rounded-xl text-sm font-semibold border ${severity === v ? (v === 'HIGH' ? 'bg-rose-600 border-rose-600 text-white' : 'bg-slate-900 border-slate-900 text-white') : 'bg-white border-slate-200 text-slate-600'}`}>{label}</button>
                            ))}
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                        <label className="text-[12px] font-semibold text-slate-500">Hạn sửa
                            <input type="date" value={due} onChange={e => { setDue(e.target.value); setDueTouched(true) }} className="mt-1 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white text-slate-900 font-normal" />
                        </label>
                        <label className="text-[12px] font-semibold text-slate-500">Nguyên nhân
                            <select value={cause} onChange={e => setCause(e.target.value as IssueCause | '')} className="mt-1 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white text-slate-900 font-normal">
                                <option value="">Chưa rõ</option>
                                {CAUSES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                            </select>
                        </label>
                    </div>

                    {err && <p className="text-sm text-rose-600">{err}</p>}
                </div>

                <div className="sticky bottom-0 bg-white border-t border-slate-200 p-3 space-y-2">
                    {batch.length > 0 && <button onClick={exportBatch} disabled={pdfBusy || saving} className="w-full py-3 rounded-xl bg-slate-900 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-40">
                        {pdfBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}Xuất 1 PDF cho {batch.length} lỗi vừa chụp
                    </button>}
                    <div className="flex gap-2">
                    <button onClick={() => save(true)} disabled={saving || busyPhoto} className="flex-1 py-3 rounded-xl border border-[#7A1216] text-[#7A1216] text-sm font-bold disabled:opacity-40">
                        Lưu & chụp tiếp
                    </button>
                    <button onClick={() => save(false)} disabled={saving || busyPhoto} className="flex-1 py-3 rounded-xl bg-[#7A1216] text-white text-sm font-bold disabled:opacity-40">
                        {saving ? 'Đang lưu…' : 'Lưu'}
                    </button>
                    </div>
                </div>
            </div>
        </div>
        </>
    )
}

interface ListProps {
    tasks: SupabaseTask[]
    projectName: string
    authorName?: string
    onOpenTask: (taskId: string) => void
    initialFilter?: IssueFilter
}

/** Danh sách lỗi có bộ lọc đội / hạng mục / tầng / trạng thái; xuất PDF đúng bộ lọc đang chọn. */
export const IssueListView = ({ tasks, projectName, authorName, onOpenTask, initialFilter }: ListProps) => {
    const today = todayLocal()
    const [f, setF] = useState<IssueFilter>({ status: 'open', ...initialFilter, today })
    const [showTeams, setShowTeams] = useState(false)
    const [busy, setBusy] = useState(false)
    const [msg, setMsg] = useState('')
    const opts = useIssueOptions(tasks)
    const rows = useMemo(() => allIssues(tasks), [tasks])
    const shown = useMemo(() => filterIssues(rows, f), [rows, f])
    const teamCounts = useMemo(() => {
        const m = new Map<string, number>()
        filterIssues(rows, { ...f, team: undefined }).forEach(r => m.set(r.team, (m.get(r.team) || 0) + 1))
        return [...m.entries()].sort((a, b) => b[1] - a[1])
    }, [rows, f])
    const taskOpts = useMemo(() => tasks.filter(t => rows.some(r => r.task.id === t.id)), [tasks, rows])
    const floorsUsed = opts.floors.filter(fl => rows.some(r => fold(r.issue.floor) === fold(fl)))
    // Đếm theo loại lỗi trong bộ lọc hiện tại (bỏ chính bộ lọc loại) → hàng nút "Bộp 3 · Nứt 1"
    const kindCounts = useMemo(() => {
        const m = new Map<string, number>()
        filterIssues(rows, { ...f, kind: undefined }).forEach(r => { const k = r.issue.kind || detectKindPart(r.issue.title).kind || 'Chưa phân loại'; m.set(k, (m.get(k) || 0) + 1) })
        return [...m.entries()].sort((a, b) => b[1] - a[1])
    }, [rows, f])
    const summary = useMemo(() => teamSummary(rows, today), [rows, today])

    const exportPdf = async () => {
        if (!shown.length) return
        setBusy(true); setMsg('')
        try {
            const label = f.team || (f.taskId ? tasks.find(t => t.id === f.taskId)?.name : '') || 'Tất cả các đội'
            const blob = await buildDefectPdf({
                projectName, team: label, today, author: authorName,
                items: shown.map((r, i) => ({ no: i + 1, taskName: r.task.name, issue: r.issue, team: f.team ? undefined : r.team })),
            })
            const res = await shareOrDownloadPdf(blob, pdfFileName(projectName, label, today))
            setMsg(res === 'downloaded' ? 'Đã tải PDF về máy.' : '')
        } catch (e) {
            setMsg(e instanceof Error ? e.message : 'Không tạo được PDF.')
        } finally { setBusy(false) }
    }

    const sel = 'px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white text-slate-800 min-w-0'
    return (
        <div className="space-y-3">
            {/* Tổng hợp theo đội — xem trước khi duyệt thanh toán khoán */}
            {summary.length > 0 && (
                <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                    <button onClick={() => setShowTeams(v => !v)} className="w-full flex items-center justify-between px-3 py-2.5 text-sm font-bold text-slate-800">
                        Tổng hợp theo đội <span className="text-[12px] font-normal text-slate-500">{showTeams ? 'Thu gọn' : `${summary.length} đội · xem`}</span>
                    </button>
                    {showTeams && (
                        <table className="w-full text-[13px] tabular-nums">
                            <thead><tr className="text-slate-500 text-[11px] border-t border-slate-100">
                                <th className="text-left font-semibold px-3 py-1.5">Đội</th><th className="text-right font-semibold px-2">Mở</th>
                                <th className="text-right font-semibold px-2">Quá hạn</th><th className="text-right font-semibold px-2">Chờ kiểm</th><th className="text-right font-semibold px-3">Đã sửa</th>
                            </tr></thead>
                            <tbody>{summary.map(t => (
                                <tr key={t.team} onClick={() => setF({ ...f, team: t.team, status: 'open' })} className="border-t border-slate-100 cursor-pointer active:bg-slate-50">
                                    <td className="px-3 py-2 text-slate-800 font-medium">{t.team}</td>
                                    <td className="text-right px-2">{t.open}</td>
                                    <td className={`text-right px-2 ${t.overdue ? 'text-rose-600 font-bold' : 'text-slate-400'}`}>{t.overdue}</td>
                                    <td className={`text-right px-2 ${t.waiting ? 'text-amber-600 font-semibold' : 'text-slate-400'}`}>{t.waiting}</td>
                                    <td className="text-right px-3 text-slate-500">{t.resolved}</td>
                                </tr>
                            ))}</tbody>
                        </table>
                    )}
                </div>
            )}

            {/* Lọc theo đội: bấm 1 đội là thấy đúng lỗi của đội đó */}
            <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
                <button onClick={() => setF({ ...f, team: undefined })}
                    className={`shrink-0 px-3 py-2 rounded-full text-sm border ${!f.team ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-200 text-slate-700'}`}>
                    Tất cả đội <span className="opacity-60">{teamCounts.reduce((s, x) => s + x[1], 0)}</span>
                </button>
                {teamCounts.map(([t, n]) => (
                    <button key={t} onClick={() => setF({ ...f, team: f.team === t ? undefined : t })}
                        className={`shrink-0 px-3 py-2 rounded-full text-sm border ${f.team === t ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-200 text-slate-700'} ${t === NO_TEAM ? 'italic' : ''}`}>
                        {t} <span className="opacity-60">{n}</span>
                    </button>
                ))}
            </div>
            <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input value={f.q || ''} onChange={e => setF({ ...f, q: e.target.value || undefined })} placeholder="Tìm: số lỗi (12), bộp, WC master, tên đội… (không cần dấu)"
                    className="w-full pl-9 pr-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
            </div>
            {kindCounts.length > 1 && <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                {kindCounts.map(([k, n]) => (
                    <button key={k} onClick={() => setF({ ...f, kind: f.kind === k ? undefined : (k === 'Chưa phân loại' ? undefined : k) })}
                        className={`shrink-0 px-3 py-1.5 rounded-full text-[13px] border ${f.kind === k ? 'bg-[#7A1216] text-white border-[#7A1216] font-semibold' : 'bg-white border-slate-200 text-slate-700'}`}>
                        {k} <span className="opacity-60">{n}</span>
                    </button>
                ))}
            </div>}
            <div className="grid grid-cols-3 gap-2">
                <select value={f.taskId || ''} onChange={e => setF({ ...f, taskId: e.target.value || undefined })} className={sel}>
                    <option value="">Mọi hạng mục</option>
                    {taskOpts.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <select value={f.floor || ''} onChange={e => setF({ ...f, floor: e.target.value || undefined })} className={sel}>
                    <option value="">Mọi tầng</option>
                    {floorsUsed.map(fl => <option key={fl} value={fl}>{fl}</option>)}
                </select>
                <select value={f.status || 'open'} onChange={e => setF({ ...f, status: e.target.value as IssueFilter['status'] })} className={sel}>
                    <option value="open">Chưa sửa xong</option>
                    <option value="overdue">Quá hạn</option>
                    <option value="waiting">Chờ kiểm</option>
                    <option value="resolved">Đã sửa</option>
                    <option value="all">Tất cả</option>
                </select>
            </div>

            <button onClick={exportPdf} disabled={busy || !shown.length}
                className="w-full py-3 rounded-xl bg-white border border-slate-300 text-slate-900 text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-40">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
                {busy ? 'Đang tạo PDF…' : `Gửi PDF ${shown.length} lỗi${f.team ? ` cho ${f.team}` : ''}`}
            </button>
            {msg && <p className="text-sm text-slate-600">{msg}</p>}

            {shown.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-sm text-slate-500">
                    {rows.length ? 'Không có lỗi khớp bộ lọc.' : 'Chưa có lỗi nào. Bấm "Chụp lỗi" để ghi lỗi đầu tiên.'}
                </div>
            ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {shown.map(({ task, issue, team }) => {
                        const photo = beforePhotos(issue)[0]
                        const overdue = issue.status !== 'RESOLVED' && issue.dueDate && issue.dueDate < today
                        return (
                            <button key={issue.id} onClick={() => onOpenTask(task.id)} className="text-left bg-white rounded-xl border border-slate-200 overflow-hidden">
                                <div className="relative aspect-[4/3] bg-slate-100">
                                    {photo && <img src={photo} alt="" loading="lazy" className="w-full h-full object-cover" />}
                                    <span className={`absolute top-1.5 left-1.5 text-[11px] font-bold px-2 py-0.5 rounded-full text-white ${issue.status === 'RESOLVED' ? 'bg-emerald-600' : issue.status === 'FIXING' ? 'bg-amber-500' : 'bg-rose-600'}`}>
                                        {issue.status === 'RESOLVED' ? 'Đã sửa' : isWaitingCheck(issue) ? 'Chờ kiểm' : issue.status === 'FIXING' ? 'Đang sửa' : 'Chưa sửa'}
                                    </span>
                                    {beforePhotos(issue).length > 1 && <span className="absolute bottom-1.5 right-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded bg-black/70 text-white">{beforePhotos(issue).length} ảnh</span>}
                                    {overdue && <span className="absolute top-1.5 right-1.5 text-[11px] font-bold px-2 py-0.5 rounded-full bg-black/70 text-white">Quá hạn</span>}
                                </div>
                                <div className="p-2">
                                    <div className="text-[13px] font-semibold text-slate-900 line-clamp-2"><span className="mr-1 text-[11px] font-bold text-white bg-[#7A1216] rounded px-1 py-0.5 align-middle">{issueTag(issue)}</span>{issue.title || <span className="text-rose-600">Chưa đặt tên — mở để sửa</span>}</div>
                                    {locationOf(issue) && <div className="text-[12px] text-[#7A1216] font-medium truncate">{locationOf(issue)}</div>}
                                    <div className="text-[11px] text-slate-500 truncate">{team} · {task.name}</div>
                                </div>
                            </button>
                        )
                    })}
                </div>
            )}
        </div>
    )
}
