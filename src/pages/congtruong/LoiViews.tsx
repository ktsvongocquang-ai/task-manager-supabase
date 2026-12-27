import { useProjectTeams } from './projectTeams'
import { authFetch } from '../../services/authFetch'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Camera, Download, FileDown, ImagePlus, Link2, Loader2, MapPin, Search, X } from 'lucide-react'
import type { SupabaseTask } from '../../hooks/useSiteData'
import { compressImageToBlob } from '../../utils/imageCompress'
import { supabase } from '../../services/supabase'
import {
    CAUSES, DEFAULT_FLOORS, codeAbbr, defectCode, newDefectCode, DEFAULT_TEAMS, DUE_DAYS, NO_TEAM, allIssues, beforePhotos, computeRow, distinctValues, filterIssues, fold, isWaitingCheck,
    locationOf, teamSummary, todayLocal, GENERAL_NAME, GENERAL_TAG, isGeneralTask,
    type IssueCause, type IssueFilter, type SiteIssue,
} from './hangMucLogic'
import { buildDefectPdf, pdfFileName, shareOrDownloadPdf } from './defectPdf'
import { noticeNewDefects, saveIssue } from './issueStore'
import { VoiceButton } from './VoiceInput'
import { ThumbImg } from './Thumb'
import { InAppCamera } from './InAppCamera'
import { canUseInAppCamera, groupIndex, type Shot } from './cameraSupport'
import { appendSpoken } from './voiceText'
import { saveImagesToDevice, stampImage } from './stampPhoto'

const DEFECT_PHRASES = ['Bộp', 'Nứt', 'Lệch tim', 'Không phẳng', 'Hở ron', 'Sai kích thước', 'Trầy xước', 'Thấm', 'Bẩn – chưa vệ sinh', 'Thiếu chi tiết']

/**
 * LỖI — chụp lỗi tại công trình và lọc lỗi theo đội / hạng mục / tầng.
 * Luồng chụp: Ảnh → Tầng → Khu vực → Đội → Hạng mục → (mô tả) → Lưu.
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
    const { names: setTeams } = useProjectTeams(tasks[0]?.project_id)
    return useMemo(() => {
        const rows = allIssues(tasks)
        return {
            floors: distinctValues(rows.map(r => r.issue.floor), DEFAULT_FLOORS),
            areas: distinctValues(rows.map(r => r.issue.area)),
            // Đội hiện sẵn: chỉ các đội đã nhập ở công trình này (đã ghi lỗi, hoặc gán cho hạng mục). Không bày danh sách mặc định.
            // Công trình đã khai đội ở Thiết lập → bày đúng các đội đó trước.
            teams: setTeams.length ? distinctValues([...setTeams, ...rows.map(r => r.issue.team)]) : distinctValues([...rows.map(r => r.issue.team), ...tasks.map(t => t.subcontractor)]),
            // Gõ tên đội mới thì gợi ý từ danh bạ tổ đội + danh sách tổ quen
            teamSuggest: distinctValues([...subs], DEFAULT_TEAMS),
        }
    }, [tasks, subs, setTeams])
}

const Chips = ({ values, value, onPick, max = 10 }: { values: string[]; value: string; onPick: (v: string) => void; max?: number }) => (
    <div className="flex flex-wrap gap-1.5">
        {values.slice(0, max).map(v => (
            <button key={v} type="button" onClick={() => onPick(fold(v) === fold(value) ? '' : v)}
                className={`px-3 min-h-[44px] rounded-full text-sm border ${fold(v) === fold(value) ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white border-slate-200 text-slate-700'}`}>{v}</button>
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
    /** Chụp xong → mở mặt bằng để ghim các lỗi vừa chụp */
    onPin?: () => void
    projectName?: string
    authorName?: string
    /** Đội điền sẵn (mở từ danh sách lỗi đang lọc theo 1 đội) */
    presetTeam?: string
    /** Ảnh + lời nói đã chụp sẵn ở màn chụp chung → vào thẳng form, không mở lại máy ảnh */
    initialShots?: Shot[]
}

type LocalPhoto = { blob: Blob; url: string; text?: string; team?: string; taskId?: string; taskName?: string; floor?: string; area?: string; /** khoá lỗi do màn xem lại chia sẵn */ g?: string }
/** Máy không mở được camera trong app (đã thử) → dùng camera của máy. */
let camBroken = false
/** Lỗi đã lưu trong đợt chụp này — giữ ảnh trên máy để ra ngay 1 file PDF, khỏi chờ tải lên. */
type BatchItem = { taskName: string; issue: SiteIssue; urls: string[] }

export const CaptureIssue = ({ projectId, projectName = '', authorName, tasks, fixedTask, onSaved, onClose, onPin, initialShots, presetTeam }: CaptureProps) => {
    const today = todayLocal()
    const opts = useIssueOptions(tasks)
    const { all: allTeams } = useProjectTeams(projectId)
    const last = useMemo(() => readLast(projectId), [projectId])
    const [photos, setPhotos] = useState<LocalPhoto[]>(() => (initialShots || []).map(x => ({ blob: x.blob, url: x.url, text: x.text, team: x.team, taskId: x.taskId, taskName: x.taskName, floor: x.floor, area: x.area, g: x.group === undefined ? undefined : `0-${x.group}` })))
    const [busyPhoto, setBusyPhoto] = useState(false)
    const [floor, setFloor] = useState(last.floor || '')
    const [area, setArea] = useState(last.area || '')
    // Đã gán đội / hạng mục cho từng ảnh ở màn xem lại → form lấy sẵn theo ảnh đầu, không bắt chọn lại.
    const seed = (initialShots || []).find(x => x.team || x.taskId || x.taskName)
    const [team, setTeam] = useState(presetTeam || fixedTask?.subcontractor || seed?.team || last.team || '')
    const [taskId, setTaskId] = useState(fixedTask?.id || seed?.taskId || '')
    const [taskQ, setTaskQ] = useState('')
    const [title, setTitle] = useState('')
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
    const batch0 = useRef(0)
    const [moreOpen, setMoreOpen] = useState(false)
    const teamBox = useRef<HTMLDivElement>(null)
    // Lưu ảnh có chèn chữ về máy sau khi lưu lỗi (bật sẵn; tắt thì nhớ cho lần sau)
    const [toPhone, setToPhone] = useState(() => { try { return localStorage.getItem('dqh.loi.toPhone') !== '0' } catch { return true } })
    const flipToPhone = () => setToPhone(v => { try { localStorage.setItem('dqh.loi.toPhone', v ? '0' : '1') } catch { /* bỏ qua */ } return !v })
    const [phoneBusy, setPhoneBusy] = useState(false)
    const stamped = useRef<Set<string>>(new Set())
    /** Ảnh của các lỗi trong đợt → chèn mã, mô tả, vị trí, công trình, giờ chụp → đưa về máy. */
    const savePhotosToPhone = async (list: BatchItem[], auto: boolean) => {
        const todo = auto ? list.filter(b => !stamped.current.has(b.issue.id)) : list
        if (!todo.length) return
        setPhoneBusy(true)
        try {
            const files: File[] = []
            for (const b of todo) {
                const i = b.issue, code = defectCode(i)
                const at = new Date(i.createdAt || Date.now())
                const when = `${String(at.getDate()).padStart(2, '0')}/${String(at.getMonth() + 1).padStart(2, '0')}/${at.getFullYear()} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
                // Mã + mô tả; dòng 1: ĐỘI chịu trách nhiệm · hạng mục (mở ảnh là biết lỗi của bên nào); dòng 2: ngày giờ chụp (dd/mm/yyyy hh:mm, đặt đầu dòng để không bao giờ bị cắt) · công trình · vị trí. Không ghi hạn.
                const text = { badge: code, title: i.title || 'Cần sửa', lines: [[i.team, b.taskName === GENERAL_NAME ? '' : b.taskName].filter(Boolean).join(' · '), [when, projectName, locationOf(i)].filter(Boolean).join(' · ')] }
                for (let k = 0; k < b.urls.length; k++) {
                    const raw = await fetch(b.urls[k]).then(r => r.blob())
                    const out = await stampImage(raw, text)
                    files.push(new File([out], `Loi ${code}${b.urls.length > 1 ? '-' + (k + 1) : ''} ${safeName(projectName)}.jpg`, { type: 'image/jpeg' }))
                }
            }
            const r = await saveImagesToDevice(files)
            if (r === 'shared' || r === 'downloaded') { todo.forEach(b => stamped.current.add(b.issue.id)); setNote(r === 'downloaded' ? `Đã tải ${files.length} ảnh có chữ về máy.` : `Đã mở lưu ${files.length} ảnh có chữ — chọn "Lưu hình ảnh".`) }
            else if (r === 'blocked') setNote('Bấm nút "Lưu ảnh có chữ về máy" để lưu.')
        } catch (e) { setErr(e instanceof Error ? e.message : 'Không tạo được ảnh có chữ.') }
        finally { setPhoneBusy(false) }
    }
    // Mở là bật máy ảnh trong app (chụp + nói trên 1 màn); không được thì camera của máy
    /** Ảnh vừa từ màn xem lại về: nếu lỗi nào cũng đủ mô tả + đội + hạng mục thì lưu luôn. */
    const direct = useRef(!!initialShots?.length)
    const camBatch = useRef(0)
    const [directing, setDirecting] = useState(false)
    const [cam, setCam] = useState(() => !initialShots?.length && !camBroken && canUseInAppCamera())
    useEffect(() => { if (!initialShots?.length && (camBroken || !canUseInAppCamera())) try { camRef.current?.click() } catch { /* bỏ qua */ } }, [])
    const openCam = () => { if (!camBroken && canUseInAppCamera()) setCam(true); else try { camRef.current?.click() } catch { /* bỏ qua */ } }
    const fromCam = (shots: Shot[]) => {
        setCam(false)
        if (!shots.length) return
        const batchNo = ++camBatch.current
        setPhotos(p => [...p, ...shots.map(x => ({ blob: x.blob, url: x.url, text: x.text, team: x.team, taskId: x.taskId, taskName: x.taskName, floor: x.floor, area: x.area, g: x.group === undefined ? undefined : `${batchNo}-${x.group}` }))])
        const s0 = shots.find(x => x.team || x.taskId)
        if (s0?.team) setTeam(s0.team)
        if (s0?.taskId && !fixedTask) setTaskId(s0.taskId)
        direct.current = true      // đã gán đủ ở màn xem lại → lưu thẳng, không qua form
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
        const scored = tasks.filter(t => !isGeneralTask(t)).map(t => {
            const r = computeRow(t, [], [], today)
            const sameTeam = !!team && fold(t.subcontractor) === fold(team)
            return { t, score: (sameTeam ? 2 : 0) + (r.running ? 1 : 0) - (r.done ? 1 : 0) }
        })
        return scored.filter(x => !q || fold(x.t.name).includes(q) || fold(x.t.subcontractor).includes(q))
            .sort((a, b) => b.score - a.score).slice(0, q ? 20 : 8).map(x => x.t)
    })()
    const task = tasks.find(t => t.id === taskId) || null
    // Chọn hạng mục trước → tự điền luôn đội phụ trách hạng mục đó (nếu là 1 đội đã khai của công trình), đỡ 1 chạm. Đã chọn đội rồi thì giữ nguyên.
    const pickTask = (t: SupabaseTask) => {
        setTaskId(t.id)
        const sub = (t.subcontractor || '').trim()
        if (!team.trim() && sub && opts.teams.some(x => fold(x) === fold(sub))) setTeam(sub)
    }

    /** Ảnh chụp bằng máy ảnh trong app có lời nói riêng: mỗi ảnh có lời = 1 lỗi; ảnh không nói gì đi kèm lỗi ngay trước nó. */
    const groups = useMemo(() => {
        // Ảnh từ máy ảnh trong app đã được chia lỗi sẵn (mỗi ảnh 1 lỗi, trừ ảnh gộp); ảnh chọn từ máy thì chia theo chữ như cũ.
        const keys: string[] = []
        const legacy = groupIndex(photos.filter(p => !p.g).map(p => p.text || ''))
        let li = 0
        const idx = photos.map(p => { const k = p.g ? 'c' + p.g : 'l' + legacy[li++]; let n = keys.indexOf(k); if (n < 0) { keys.push(k); n = keys.length - 1 } return n })
        const g: { photos: LocalPhoto[]; text: string; team?: string; taskId?: string; taskName?: string; floor?: string; area?: string; placed?: boolean }[] = []
        photos.forEach((p, i) => {
            if (!g[idx[i]]) g[idx[i]] = { photos: [], text: '' }
            g[idx[i]].photos.push(p)
            // đội / hạng mục gán riêng cho lỗi này ở màn xem lại (lấy theo ảnh đầu tiên của lỗi có gán)
            if (!g[idx[i]].team && p.team) g[idx[i]].team = p.team
            if (!g[idx[i]].taskId && !g[idx[i]].taskName && (p.taskId || p.taskName)) { g[idx[i]].taskId = p.taskId; g[idx[i]].taskName = p.taskName }
            if (!g[idx[i]].placed && (p.floor || p.area)) { g[idx[i]].floor = p.floor; g[idx[i]].area = p.area; g[idx[i]].placed = true }
            if ((p.text || '').trim() && !g[idx[i]].text) g[idx[i]].text = (p.text || '').trim()
        })
        return g
    }, [photos])

    /** Mọi lỗi đã gán đủ ở màn xem lại (đội + hạng mục) → form không hỏi lại đội / hạng mục. */
    const assigned = groups.length > 0 && groups.every(g => !!g.team)
    const ready = assigned     // mô tả không bắt buộc: lỗi chưa mô tả vẫn lưu, sửa chữ sau trên thẻ lỗi
    useEffect(() => {
        if (!direct.current || !groups.length) return
        direct.current = false
        if (ready && !saving) { setDirecting(true); void save(false, true).finally(() => setDirecting(false)) }
    }, [groups]) // eslint-disable-line react-hooks/exhaustive-deps

    const save = async (keepGoing: boolean, fromReview = false) => {
        // Mỗi lỗi dùng đội / hạng mục gán riêng ở màn xem lại; lỗi nào chưa gán thì dùng lựa chọn chung của form.
        if (groups.some(g => !(g.team || team).trim())) { setErr('Chọn đội chịu trách nhiệm — lỗi không có đội thì không ai sửa.'); teamBox.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return }
        if (!photos.length) { setErr('Chụp ít nhất 1 ảnh lỗi.'); return }
        const titleOf = (g: { text: string }) => groups.length > 1 ? (g.text || title.trim()) : [title.trim(), g.text].filter(Boolean).filter((x, i, arr) => arr.indexOf(x) === i).join(', ')
        const missing = groups.findIndex(g => !titleOf(g))
        if (missing >= 0 && !fromReview) { setErr(groups.length > 1 ? `Lỗi ${missing + 1} chưa có mô tả — bấm Nói hoặc chạm chữ có sẵn (Bộp, Nứt…).` : 'Ghi mô tả lỗi: chạm 1 chữ có sẵn (Bộp, Nứt…) hoặc bấm Nói. Không có mô tả thì thợ không biết sửa gì.'); return }
        setSaving(true); setErr(''); setNote('')
        batch0.current = batch.length
        let nextBatch = [...batch]
        let status: 'sent' | 'queued' = 'sent'
        let lastTaskId = ''
        const savedTeams: string[] = []
        // Mã có nghĩa cho từng lỗi: nghề của đội (theo danh bạ, không có thì theo tên đội) - ngày tháng - thứ tự trong ngày ở công trình này
        const codes = allIssues(tasks).map(r => defectCode(r.issue))
        const made = new Map<string, { id: string; name: string }>()      // hạng mục gõ tay vừa tạo trong đợt này
        for (const g of groups) {
            let gTask: { id: string; name: string } | null = (g.taskId && tasks.find(t => t.id === g.taskId)) || null
            if (!gTask && g.taskName) {
                const k = fold(g.taskName)
                gTask = tasks.find(t => fold(t.name) === k) || made.get(k) || null
                if (!gTask) {       // hạng mục gõ tay chưa có → tạo luôn (thẻ 'app'), gán đội của lỗi
                    const row = { project_id: projectId, name: g.taskName.trim(), category: 'Phát sinh', subcontractor: (g.team || team).trim() || null, status: 'TODO', progress: 0, budget: 0, spent: 0, days: 1,
                        start_date: today, end_date: today, checklist: [], dependencies: [], issues: [], tags: ['app'], approved: false }
                    const r = await supabase.from('construction_tasks').insert(row).select('id, name').single()
                    if (r.error || !r.data) { setSaving(false); setBatch(nextBatch); setErr(`Không tạo được hạng mục "${g.taskName}": ${r.error?.message || 'mất kết nối'}. Chọn một hạng mục có sẵn rồi lưu lại.`); return }
                    gTask = { id: r.data.id as string, name: r.data.name as string }; made.set(k, gTask)
                }
            }
            if (!gTask) gTask = task
            if (!gTask) {       // không gán hạng mục → lỗi vào "túi chung" của công trình (tạo 1 lần), vẫn có đội + vị trí
                gTask = tasks.find(isGeneralTask) || made.get(GENERAL_TAG) || null
                if (!gTask) {
                    const row = { project_id: projectId, name: GENERAL_NAME, category: 'Phát sinh', subcontractor: null, status: 'TODO', progress: 0, budget: 0, spent: 0, days: 1,
                        start_date: today, end_date: today, checklist: [], dependencies: [], issues: [], tags: [GENERAL_TAG], approved: false }
                    const r = await supabase.from('construction_tasks').insert(row).select('id, name').single()
                    if (r.error || !r.data) { setSaving(false); setBatch(nextBatch); setErr(`Không lưu được lỗi chưa gán hạng mục: ${r.error?.message || 'mất kết nối'}. Chọn một hạng mục rồi lưu lại.`); return }
                    gTask = { id: r.data.id as string, name: r.data.name as string }; made.set(GENERAL_TAG, gTask)
                }
            }
            const gTeam = (g.team || team).trim()
            const trade = allTeams.find(x => fold(x.name) === fold(gTeam))?.trade || ''
            const code = newDefectCode(codes, codeAbbr(trade || gTeam), today); codes.push(code)
            const issue: SiteIssue = {
                id: `iss-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, code,
                title: titleOf(g), status: 'OPEN', severity, createdAt: new Date().toISOString(),
                dueDate: due || null, team: (g.team || team).trim(), cause: cause || null, createdBy: (authorName || '').trim() || null,
                // vị trí gán riêng cho lỗi ở màn xem lại; lưu thẳng từ màn xem lại thì không tự lấy tầng nhớ từ lần trước
                floor: (g.placed ? g.floor : fromReview ? '' : floor)?.trim() || null, area: (g.placed ? g.area : fromReview ? '' : area)?.trim() || null,
            }
            const res = await saveIssue({ projectId, taskId: gTask.id, taskName: gTask.name, issue, blobs: g.photos.map(p => p.blob) })
            lastTaskId = gTask.id
            if (res.status === 'error') { setSaving(false); setBatch(nextBatch); setErr('Không lưu được: ' + res.error); return }
            if (res.status === 'queued') status = 'queued'
            else savedTeams.push((g.team || team).trim())
            const urls = g.photos.map(p => p.url)
            nextBatch = [...nextBatch, { taskName: gTask.name, issue: { ...issue, photos: urls }, urls }]
            setBatch(nextBatch)
            // bỏ ảnh đã lưu khỏi danh sách (lỗi giữa chừng thì phần chưa lưu vẫn còn)
            setPhotos(ps => ps.filter(p => !urls.includes(p.url)))
        }
        setSaving(false)
        setBatch(nextBatch)
        noticeNewDefects(projectId, savedTeams)     // Zalo cho Admin/Quản lý: có người vừa ghi lỗi
        if (!fromReview) writeLast(projectId, { floor, area, team })
        onSaved(lastTaskId || task?.id || '', status)
        // Đã chụp hàng loạt (≥2 lỗi) mà bấm Lưu → không đóng, chờ xuất PDF cả đợt. Bật "lưu ảnh về máy" thì cũng ở lại để lưu ảnh.
        if (!keepGoing && nextBatch.length < 2 && !toPhone) { nextBatch.forEach(b => b.urls.forEach(u => URL.revokeObjectURL(u))); onClose(); return }
        // Lưu & chụp tiếp: giữ tầng, khu vực, đội, hạng mục — chỉ xoá ảnh và mô tả (ảnh giữ lại cho PDF đợt này)
        setTitle(''); setCause(''); setSavedCount(n => n + groups.length)
        setNote(keepGoing ? (status === 'queued' ? 'Đã lưu trên máy — mất sóng, sẽ tự gửi khi có sóng.' : `Đã lưu ${groups.length > 1 ? groups.length + ' lỗi' : ''}. Chụp lỗi tiếp theo.`) : `Đã lưu ${nextBatch.length} lỗi. Bấm "Xuất PDF" để gửi 1 file cho cả đợt.`)
        if (keepGoing) setTimeout(openCam, 50)
        else { setNote(''); setDoneView(true); if (toPhone) void savePhotosToPhone(nextBatch, true) }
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
                        <span className="text-[11px] font-bold text-white bg-[#7A1216] rounded px-1.5 py-0.5">{defectCode(b.issue)}</span>
                        <span className="flex-1 min-w-0 truncate text-slate-800">{b.issue.title}</span>
                        {b.urls.length > 1 && <span className="text-[11px] text-slate-500">{b.urls.length} ảnh</span>}
                    </div>)}
                </div>
                {err && <p className="text-sm text-rose-600">{err}</p>}
                {note && <p className="text-sm text-emerald-700">{note}</p>}
                <button onClick={exportBatch} disabled={pdfBusy} className="w-full py-4 rounded-xl bg-[#7A1216] text-white text-base font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                    {pdfBusy ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileDown className="w-5 h-5" />}Gửi PDF {batch.length} lỗi cho đội
                </button>
                <div className="flex gap-2">
                    <button onClick={() => savePhotosToPhone(batch, false)} disabled={phoneBusy} className="flex-1 min-h-[48px] rounded-xl border border-slate-300 text-sm font-semibold text-slate-800 flex items-center justify-center gap-1.5 disabled:opacity-50">
                        {phoneBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}Lưu ảnh về máy
                    </button>
                    {onPin && <button onClick={() => { close(); onPin() }} className="flex-1 min-h-[48px] rounded-xl border border-[#7A1216] text-sm font-semibold text-[#7A1216] flex items-center justify-center gap-1.5"><MapPin className="w-4 h-4" />Ghim lỗi</button>}
                </div>
                <div className="flex gap-2">
                    <button onClick={() => { setDoneView(false); setNote(''); openCam() }} className="flex-1 py-3 rounded-xl border border-slate-300 text-sm font-semibold text-slate-800">Chụp tiếp</button>
                    <button onClick={close} className="flex-1 py-3 rounded-xl bg-slate-900 text-white text-sm font-semibold">Xong</button>
                </div>
            </div>
        </div>}
        {cam && <InAppCamera title="Chụp lỗi" mode="loi" teamOpts={opts.teams} taskOpts={fixedTask ? undefined : tasks.filter(t => !isGeneralTask(t))} floorOpts={opts.floors} areaOpts={opts.areas} defaultTeam={presetTeam} hint="Chụp lỗi. Cần mô tả thì giữ nút mic để nói — VD: gạch bộp 2 viên sát cửa" onDone={fromCam}
            onCancel={() => setCam(false)} onUnavailable={() => { camBroken = true; setCam(false) }} />}
        {directing && <div className="fixed inset-0 z-[85] bg-white flex flex-col items-center justify-center gap-3 text-slate-700">
            <Loader2 className="w-7 h-7 animate-spin text-[#7A1216]" /><p className="text-sm font-semibold">Đang lưu {groups.length > 1 ? `${groups.length} lỗi` : 'lỗi'}…</p>
        </div>}
        <div className="fixed inset-0 z-[70] bg-black/50 flex items-end sm:items-center justify-center" onClick={photos.length ? undefined : close}>
            <div className="bg-slate-50 w-full sm:max-w-lg max-h-[94vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl" onClick={e => e.stopPropagation()}>
                <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-4 py-3 flex items-center gap-2">
                    <div className="flex-1 font-bold text-slate-900">Chụp lỗi{fixedTask ? ` · ${fixedTask.name}` : ''}{savedCount ? <span className="ml-2 text-[12px] font-semibold text-emerald-700">đã lưu {savedCount}</span> : null}</div>
                    <button onClick={close} className="w-12 h-12 flex items-center justify-center rounded-full bg-slate-100 text-slate-700 active:bg-slate-200" aria-label="Đóng"><X className="w-6 h-6" /></button>
                </div>

                <div className="p-4 space-y-4">
                    {note && <p className="text-sm px-3 py-2 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">{note}</p>}
                    {/* 1. Ảnh */}
                    {groups.length > 1 && <p className="text-[13px] font-semibold text-[#7A1216]">Sẽ lưu thành {groups.length} lỗi ({photos.length} ảnh) — ảnh không có chữ đi kèm lỗi bên cạnh.</p>}
                    {groups.some(g => g.team || g.taskName) && <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-700 space-y-0.5">
                        <p className="text-[12px] font-semibold text-slate-500">{assigned ? 'Đội / hạng mục / vị trí đã gán ở bước xem lại:' : 'Đã gán ở bước xem lại (lỗi nào chưa gán thì dùng đội / hạng mục chọn bên dưới):'}</p>
                        {groups.map((g, k) => (g.team || g.taskName) ? <p key={k} className="truncate"><b>Lỗi {k + 1}</b>: {[g.team, g.taskName || tasks.find(t => t.id === g.taskId)?.name, g.floor, g.area].filter(Boolean).join(' · ')}</p> : null)}
                    </div>}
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

                    {/* 2. Mô tả — ảnh nào cũng đã có lời (nói lúc chụp) thì ẩn, form chỉ còn chọn đội */}
                    {!(photos.length > 0 && photos.every(p => (p.text || '').trim())) && <>
                    <div>
                        <VoiceButton key={savedCount} big label="Bấm để nói mô tả lỗi" onText={s => setTitle(t => appendSpoken(t, s))} onFallback={() => titleRef.current?.focus()} />
                        <textarea ref={titleRef} value={title} onChange={e => setTitle(e.target.value)} rows={2} placeholder="VD: Gạch bộp 2 viên sát cửa"
                            className="mt-2 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white resize-none" />
                        <div className="flex flex-wrap gap-1.5 mt-1.5">
                            {DEFECT_PHRASES.map(ph => <button key={ph} type="button" onClick={() => setTitle(t => appendSpoken(t, ph.toLowerCase()))}
                                className="px-2.5 py-1.5 rounded-full text-[13px] border bg-white border-slate-200 text-slate-700">{ph}</button>)}
                        </div>
                    </div>
                    </>}

                    {/* 2. Đội (bắt buộc) — đã gán ở màn xem lại thì không hỏi lại */}
                    <div ref={teamBox} className={assigned ? 'hidden' : undefined}>
                        <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Đội chịu trách nhiệm <span className="text-rose-600">*</span></p>
                        {opts.teams.length > 0 && <Chips values={opts.teams} value={team} onPick={chooseTeam} max={6} />}
                        <input value={team} onChange={e => chooseTeam(e.target.value)} list="dqh-teams" placeholder={opts.teams.length ? 'Đội khác: gõ tên đội / NCC' : 'Gõ tên đội / NCC'}
                            className="mt-1.5 w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                        <datalist id="dqh-teams">{opts.teamSuggest.map(t => <option key={t} value={t} />)}</datalist>
                    </div>

                    {/* 4. Hạng mục (tự chọn nếu đội chỉ có 1 việc đang chạy) */}
                    {!fixedTask && !assigned && (
                        <div>
                            <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Hạng mục <span className="font-normal">(bỏ trống vẫn lưu được)</span> {task && <span className="text-slate-900">· {task.name}</span>}</p>
                            {!task ? (
                                <>
                                    <div className="relative mb-1.5">
                                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                                        <input value={taskQ} onChange={e => setTaskQ(e.target.value)} placeholder="Tìm hạng mục…"
                                            className="w-full pl-9 pr-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                                    </div>
                                    <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                                        {taskChoices.map(t => <button key={t.id} type="button" onClick={() => pickTask(t)} className="w-full text-left px-3 py-2.5 flex items-center gap-2">
                                            <span className="flex-1 min-w-0 text-sm text-slate-800 truncate">{t.name}</span>
                                            {t.subcontractor && <span className="text-[11px] text-slate-400 truncate max-w-[40%]">{t.subcontractor}</span>}
                                        </button>)}
                                        {taskChoices.length === 0 && <p className="px-3 py-2.5 text-sm text-slate-500">Không tìm thấy.</p>}
                                    </div>
                                </>
                            ) : <button type="button" onClick={() => setTaskId('')} className="text-[13px] text-[#7A1216] font-semibold">Đổi hạng mục</button>}
                        </div>
                    )}

                    {/* Chi tiết phụ gom sau 1 nút: tầng, khu vực, mức độ, hạn, nguyên nhân (đều có giá trị mặc định) */}
                    <button type="button" onClick={() => setMoreOpen(v => !v)} className="w-full flex items-center justify-between px-3 py-3 rounded-xl bg-white border border-slate-200 text-sm text-slate-700">
                        <span className="font-semibold">Thêm chi tiết</span>
                        <span className="text-[13px] text-slate-500 truncate ml-2">{[floor, area, severity === 'HIGH' ? 'Nặng' : 'Nhẹ', due ? 'hạn ' + due.slice(8, 10) + '/' + due.slice(5, 7) : ''].filter(Boolean).join(' · ')} {moreOpen ? '▲' : '▼'}</span>
                    </button>
                    {moreOpen && <>
                    {/* 3. Vị trí: tầng + khu vực (nhớ lần trước) */}
                    <div>
                        <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Tầng</p>
                        <Chips values={opts.floors} value={floor} onPick={setFloor} />
                    </div>
                    <div>
                        <p className="text-[12px] font-semibold text-slate-500 mb-1.5">Khu vực</p>
                        <input value={area} onChange={e => setArea(e.target.value)} placeholder="VD: WC master, sảnh, cầu thang bậc 3…" list="dqh-areas"
                            className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                        <datalist id="dqh-areas">{opts.areas.map(a => <option key={a} value={a} />)}</datalist>
                        {opts.areas.length > 0 && <div className="mt-1.5"><Chips values={opts.areas} value={area} onPick={setArea} max={6} /></div>}
                    </div>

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

                    </>}

                </div>

                <div className="sticky bottom-0 bg-white border-t border-slate-200 p-3 space-y-2">
                    {/* Báo lỗi nằm ngay trên nút Lưu — luôn thấy, không bị khuất khi cuộn */}
                    {err && <p role="alert" className="text-sm font-semibold px-3 py-2 rounded-lg bg-rose-50 text-rose-700 border border-rose-200">{err}</p>}
                    {batch.length > 0 && <button onClick={exportBatch} disabled={pdfBusy || saving} className="w-full py-3 rounded-xl bg-slate-900 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-40">
                        {pdfBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}Xuất 1 PDF cho {batch.length} lỗi vừa chụp
                    </button>}
                    <button type="button" role="switch" aria-checked={toPhone} onClick={flipToPhone} className="w-full flex items-center gap-2.5 px-1 py-1 text-left">
                        <span className={`shrink-0 w-11 h-6 rounded-full p-0.5 transition-colors ${toPhone ? 'bg-emerald-600' : 'bg-slate-300'}`}><span className={`block w-5 h-5 rounded-full bg-white transition-transform ${toPhone ? 'translate-x-5' : ''}`} /></span>
                        <span className="text-[13px] text-slate-700">Lưu xong tự lưu <b>ảnh có chèn chữ</b> về máy</span>
                    </button>
                    <div className="flex gap-2">
                    <button onClick={() => save(true)} disabled={saving || busyPhoto} className="flex-1 py-3 rounded-xl border border-[#7A1216] text-[#7A1216] text-sm font-bold disabled:opacity-40">
                        Lưu & chụp tiếp
                    </button>
                    <button onClick={() => save(false)} disabled={saving || busyPhoto} className="flex-1 py-3 rounded-xl bg-[#7A1216] text-white text-sm font-bold disabled:opacity-40">
                        {saving ? (groups.length > 1 ? `Đang lưu ${Math.min(batch.length - batch0.current + 1, groups.length)}/${groups.length}…` : 'Đang lưu…') : 'Lưu'}
                    </button>
                    </div>
                </div>
            </div>
        </div>
        </>
    )
}

const safeName = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\w\s-]/g, '').replace(/\s+/g, ' ').trim()

interface ListProps {
    projectId?: string
    tasks: SupabaseTask[]
    projectName: string
    authorName?: string
    onOpenTask: (taskId: string) => void
    initialFilter?: IssueFilter
    /** Đang lọc theo 1 đội → nút thêm lỗi nhanh cho đúng đội đó */
    onAddForTeam?: (team: string) => void
}

/** Danh sách lỗi có bộ lọc đội / hạng mục / tầng / trạng thái; xuất PDF đúng bộ lọc đang chọn. */
export const IssueListView = ({ tasks, projectId, projectName, authorName, onOpenTask, initialFilter, onAddForTeam }: ListProps) => {
    const today = todayLocal()
    const [f, setF] = useState<IssueFilter>({ status: 'open', ...initialFilter, today })
    const [showTeams, setShowTeams] = useState(false)
    const [more, setMore] = useState(false)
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

    /** Link trang web cho đội thầu: luôn là danh sách lỗi mới nhất, không cần đăng nhập. Điện thoại mở bảng chia sẻ (Zalo), máy tính thì chép link. */
    const [linkBusy, setLinkBusy] = useState(false)
    const shareLink = async () => {
        if (!projectId) { setMsg('Chưa chọn công trình.'); return }
        setLinkBusy(true); setMsg('')
        try {
            const { data } = await supabase.auth.getSession()
            const res = await authFetch(`/api/v1/loi/link?project=${projectId}${f.team ? '&team=' + encodeURIComponent(f.team) : ''}`, { headers: { Authorization: `Bearer ${data.session?.access_token || ''}` } })
            const j = await res.json().catch(() => ({}))
            if (!res.ok || !j.url) throw new Error(j.error || 'Không tạo được link')
            const text = `${projectName} — lỗi cần sửa${f.team ? ' (' + f.team + ')' : ''}. Xem ảnh và tình trạng mới nhất:`
            if (navigator.share) { try { await navigator.share({ title: 'Lỗi cần sửa', text, url: j.url }); return } catch { /* người dùng huỷ → chép link */ } }
            await navigator.clipboard.writeText(`${text} ${j.url}`)
            setMsg('Đã chép link — dán vào nhóm Zalo của đội.')
        } catch (e) {
            setMsg(e instanceof Error ? e.message : 'Không tạo được link.')
        } finally { setLinkBusy(false) }
    }

    const sel = 'px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white text-slate-800 min-w-0'
    return (
        <div className="space-y-3">
            {/* Tổng hợp theo đội — xem trước khi duyệt thanh toán khoán */}
            {more && summary.length > 0 && (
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
            {/* Bộ lọc phụ gọn sau 1 nút — màn chính chỉ còn chọn đội, gửi PDF, danh sách lỗi */}
            <button type="button" onClick={() => setMore(v => !v)} className="text-[13px] font-semibold text-slate-600 underline underline-offset-2">
                {more ? 'Ẩn bộ lọc' : `Lọc theo hạng mục, tầng, trạng thái${f.taskId || f.floor || (f.status && f.status !== 'open') ? ' (đang lọc)' : ''}`}
            </button>
            {(more || !!f.taskId || !!f.floor || (!!f.status && f.status !== 'open')) && <div className="grid grid-cols-3 gap-2">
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
            </div>}

            <button onClick={exportPdf} disabled={busy || !shown.length}
                className="w-full py-3 rounded-xl bg-white border border-slate-300 text-slate-900 text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-40">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
                {busy ? 'Đang tạo PDF…' : `Gửi PDF ${shown.length} lỗi${f.team ? ` cho ${f.team}` : ''}`}
            </button>
            {onAddForTeam && f.team && f.team !== NO_TEAM && <button onClick={() => onAddForTeam(f.team!)}
                className="w-full py-3 rounded-xl bg-[#7A1216] text-white text-sm font-bold flex items-center justify-center gap-2">
                <Camera className="w-4 h-4" />Thêm lỗi cho {f.team}
            </button>}
            <button onClick={shareLink} disabled={linkBusy}
                className="w-full py-3 rounded-xl bg-slate-900 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-40">
                {linkBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
                Gửi link xem lỗi {f.team ? `cho ${f.team}` : 'cả công trình'}
            </button>
            {msg && <p className="text-sm text-slate-600">{msg}</p>}

            {shown.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-sm text-slate-500">
                    {rows.length ? 'Không có lỗi khớp bộ lọc.' : 'Chưa có lỗi nào. Bấm Chụp, ảnh nào là lỗi thì bấm "Lỗi?".'}
                </div>
            ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {shown.map(({ task, issue, team }) => {
                        const photo = beforePhotos(issue)[0]
                        const overdue = issue.status !== 'RESOLVED' && issue.dueDate && issue.dueDate < today
                        return (
                            <button key={issue.id} onClick={() => onOpenTask(task.id)} className="text-left bg-white rounded-xl border border-slate-200 overflow-hidden">
                                <div className="relative aspect-[4/3] bg-slate-100">
                                    {photo && <ThumbImg src={photo} w={600} className="w-full h-full object-cover" />}
                                    <span className={`absolute top-1.5 left-1.5 text-[11px] font-bold px-2 py-0.5 rounded-full text-white ${issue.status === 'RESOLVED' ? 'bg-emerald-600' : issue.status === 'FIXING' ? 'bg-amber-500' : 'bg-rose-600'}`}>
                                        {issue.status === 'RESOLVED' ? 'Đã sửa' : isWaitingCheck(issue) ? 'Chờ kiểm' : issue.status === 'FIXING' ? 'Đang sửa' : 'Chưa sửa'}
                                    </span>
                                    {beforePhotos(issue).length > 1 && <span className="absolute bottom-1.5 right-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded bg-black/70 text-white">{beforePhotos(issue).length} ảnh</span>}
                                    {overdue && <span className="absolute top-1.5 right-1.5 text-[11px] font-bold px-2 py-0.5 rounded-full bg-black/70 text-white">Quá hạn</span>}
                                </div>
                                <div className="p-2">
                                    <div className="text-[13px] font-semibold text-slate-900 line-clamp-2"><span className="mr-1 text-[10px] font-bold text-white bg-[#7A1216] rounded px-1 py-0.5 align-middle">{defectCode(issue)}</span>{issue.title || task.name}</div>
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
