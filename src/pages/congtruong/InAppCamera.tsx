import { useEffect, useRef, useState } from 'react'
import type React from 'react'
import { Check, Mic, X } from 'lucide-react'
import { micLog, micLogNote, useDictation } from './useVoice'
import { appendSpoken } from './voiceText'
import { prepMic, recSupported, releaseMic, startRec, transcribeBlob, type Recording } from './holdRec'
import { PhotoViewer } from './PhotoViewer'
import { groupIndex, type Shot, type TaskOpt } from './cameraSupport'

/**
 * MÁY ẢNH TRONG APP — chụp và nói ngay trên cùng 1 màn hình.
 * Lần chụp đầu bật mic và nghe liên tục tới khi bấm Xong; lời nói sau mỗi lần chụp thuộc về ảnh đó (chữ hiện ngay trên
 * khung hình). Bấm chụp tiếp = sang ảnh mới. Không phải qua màn "Sử dụng ảnh" của iPhone, không phải bấm thêm nút Nói.
 * Máy không mở được camera trong app (chưa cho phép, trình duyệt cũ) → onUnavailable để quay về cách chụp cũ.
 */


interface Props {
    title: string
    hint: string
    onDone: (shots: Shot[]) => void
    onCancel: () => void
    onUnavailable: () => void
    max?: number
    /** 'loi': mỗi ảnh có chữ = 1 lỗi (ảnh trống đi kèm lỗi bên cạnh); 'note': mỗi ảnh 1 ghi chú */
    /** 'mix': 1 nút chụp chung — mỗi ảnh gạt "Lỗi" nếu là việc đội phải sửa */
    mode?: 'loi' | 'note' | 'mix'
    /** Danh sách đội và hạng mục của công trình: có thì ở màn xem lại gán được "của ai" + hạng mục cho từng ảnh lỗi. */
    teamOpts?: string[]
    taskOpts?: TaskOpt[]
    /** Gợi ý tầng / khu vực cho ô "Vị trí?" */
    floorOpts?: string[]
    areaOpts?: string[]
    /** Đội điền sẵn cho mọi ảnh (mở từ danh sách lỗi đang lọc theo 1 đội) */
    defaultTeam?: string
}

const MAX_W = 1600

export const InAppCamera = ({ title, hint, onDone, onCancel, onUnavailable, max = 30, mode = 'note', teamOpts, taskOpts, floorOpts, areaOpts, defaultTeam }: Props) => {
    /** Chữ đã sửa tay ở bước xem lại (ưu tiên hơn chữ nghe được) */
    const [edits, setEdits] = useState<Record<string, string>>({})
    const [review, setReview] = useState(false)
    const [view, setView] = useState<number | null>(null)
    const boxes = useRef<Record<string, HTMLTextAreaElement | null>>({})
    const video = useRef<HTMLVideoElement>(null)
    const stream = useRef<MediaStream | null>(null)
    const [ready, setReady] = useState(false)
    /** start = vị trí trong lời nói lúc bấm chụp ảnh đó */
    const [shots, setShots] = useState<(Shot & { start: number; gone?: boolean })[]>([])
    const [flash, setFlash] = useState(false)
    // ZOOM: chụm 2 ngón trên khung hình chỉ phóng HÌNH CAMERA (và ảnh chụp ra), không phóng cả trang / các nút.
    const [zoom, setZoom] = useState(1)
    const zoomRef = useRef(1)
    const root = useRef<HTMLDivElement>(null)
    const applyZoom = (z: number) => { const v = Math.max(1, Math.min(5, Math.round(z * 10) / 10)); zoomRef.current = v; setZoom(v) }
    useEffect(() => {
        const el = root.current
        if (!el || review) return
        let d0 = 0, z0 = 1
        const dist = (e: TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY)
        const start = (e: TouchEvent) => { if (e.touches.length === 2) { d0 = dist(e); z0 = zoomRef.current; e.preventDefault() } }
        const move = (e: TouchEvent) => { if (e.touches.length === 2 && d0 > 0) { e.preventDefault(); applyZoom(z0 * dist(e) / d0) } }
        const end = (e: TouchEvent) => { if (e.touches.length < 2) d0 = 0 }
        const stop = (e: Event) => e.preventDefault()      // iPhone: chặn phóng cả trang
        el.addEventListener('touchstart', start, { passive: false }); el.addEventListener('touchmove', move, { passive: false }); el.addEventListener('touchend', end)
        el.addEventListener('gesturestart', stop); el.addEventListener('gesturechange', stop)
        return () => { el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move); el.removeEventListener('touchend', end); el.removeEventListener('gesturestart', stop); el.removeEventListener('gesturechange', stop) }
    }, [review])
    const [finishing, setFinishing] = useState(false)
    const shotsRef = useRef<(Shot & { start: number; gone?: boolean })[]>([])
    useEffect(() => { shotsRef.current = shots }, [shots])
    const voice = useDictation()
    /** Chụp lỗi: KHÔNG tự bật mic khi chụp (tránh ghi nhầm lời nói chuyện). Cần mô tả thì GIỮ nút mic để nói, thả ra là tắt. */
    const ptt = mode === 'loi'
    /** Chụp lỗi: giữ nút = THU ÂM gửi máy chủ chuyển chữ (ổn định hơn nhận giọng của Safari). Máy không thu được thì dùng cách cũ. */
    const rec = ptt && recSupported()
    const strip = useRef<HTMLDivElement>(null)
    useEffect(() => { strip.current?.scrollTo({ left: strip.current.scrollWidth, behavior: 'smooth' }) }, [shots.length])
    /** Chữ của từng ảnh = đoạn lời nói từ lúc chụp ảnh đó tới lúc chụp ảnh kế tiếp. */
    const textOf = (list: { start: number }[], i: number) => ptt ? '' : voice.between(list[i].start, i + 1 < list.length ? list[i + 1].start : null).trim().replace(/^[,.\s]+/, '')
    const wake = useRef(voice.wake)
    const unavailable = useRef(onUnavailable)
    useEffect(() => { unavailable.current = onUnavailable }, [onUnavailable])

    // Camera GIỮ CHẠY cả khi sang màn Xem lại: tắt rồi mở lại làm iPhone đổi đường tiếng → mic "đang nghe" mà không ra chữ, và còn hỏi lại quyền camera.
    // Chỉ tắt camera khi người dùng chạm vào ô chữ ở màn Xem lại (iPhone khoá mic bàn phím khi trang còn giữ camera).
    const opened = useRef(false)
    const [camKey, setCamKey] = useState(0)
    const camLive = () => !!stream.current && stream.current.getVideoTracks().some(t => t.readyState === 'live')
    const stopCam = () => { stream.current?.getTracks().forEach(t => t.stop()); stream.current = null; setReady(false) }
    useEffect(() => {
        if (review) return
        let dead = false
        const attach = (s: MediaStream) => { if (video.current) { video.current.srcObject = s; video.current.play().catch(() => { /* bỏ qua */ }) } setReady(true) }
        if (camLive()) { micLogNote('quay lại chụp: camera còn chạy, không mở lại'); attach(stream.current!); return }
        micLogNote('mở camera')
        navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false })
            .then(s => {
                if (dead) { s.getTracks().forEach(t => t.stop()); return }
                stream.current = s; opened.current = true
                // iPhone tự ngắt camera (đổi đường tiếng, app khác chiếm) → mở lại ngay, không để khung hình đen
                s.getVideoTracks().forEach(t => t.addEventListener('ended', () => { if (stream.current === s) { micLogNote('camera bị ngắt → mở lại'); stream.current = null; setReady(false); setCamKey(k => k + 1) } }))
                attach(s)
                // Camera vừa phải mở lại sau màn xem lại (đã có ảnh): mở mic ngay khi camera chạy xong
                if (!ptt && shotsRef.current.some(x => !x.gone)) setTimeout(() => { if (!dead) wake.current() }, 400)
            })
            .catch(() => { if (!dead && !opened.current) unavailable.current() })
        return () => { dead = true }
    }, [review, camKey])
    useEffect(() => () => { stream.current?.getTracks().forEach(t => t.stop()); stream.current = null; releaseMic() }, [])

    const shoot = () => {
        const v = video.current
        if (!v || !v.videoWidth || visible.length >= max || finishing) return
        micLogNote(`CHỤP ảnh ${shotsRef.current.length + 1}`)
        if (rec) void prepMic()   // xin mic ngay trong cú chạm chụp (lần đầu iPhone sẽ hỏi quyền)
        const start = ptt ? (rec ? Date.now() : (voice.mark(), Date.now())) : voice.mark()   // chụp lỗi: mic bật sẵn để giữ nút là nói được ngay, nhưng không lấy chữ khi chưa giữ
        // Đang zoom → cắt đúng phần giữa khung hình đang thấy
        const z = zoomRef.current, sw = v.videoWidth / z, sh = v.videoHeight / z
        const scale = Math.min(1, MAX_W / sw)
        const c = document.createElement('canvas')
        c.width = Math.round(sw * scale); c.height = Math.round(sh * scale)
        c.getContext('2d')!.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, c.width, c.height)
        const id = `s-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        setFlash(true); setTimeout(() => setFlash(false), 120)
        c.toBlob(b => {
            if (!b) return
            setShots(ss => [...ss, { id, blob: b, url: URL.createObjectURL(b), text: '', start }].sort((x, y) => x.start - y.start))
        }, 'image/jpeg', 0.82)
    }

    // Bỏ ảnh: giữ mốc để lời nói của ảnh đó không dồn sang ảnh trước
    const remove = (id: string) => setShots(ss => ss.map(s => s.id === id ? { ...s, gone: true } : s))

    // Bấm Xong → sang bước XEM LẠI: mọi ảnh kèm chữ, sửa/đọc thêm từng ảnh rồi mới dùng
    const finish = async () => {
        setFinishing(true)
        micLogNote('bấm XONG')
        if (ptt) { if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null } closeHold() } else await voice.finish()   // đợi câu cuối được chốt
        const list = shotsRef.current
        setEdits(ed => { const n = { ...ed }; list.forEach((s, i) => { if (n[s.id] === undefined) n[s.id] = textOf(list, i) }); return n })
        setFinishing(false); setReview(true)
    }
    /** Đang nói cho ảnh nào ở màn Xem lại: dùng tiếp lượt nghe đang chạy, chữ mới đổ vào ảnh đó. */
    const [talk, setTalk] = useState<{ id: string; from: number; base: string; snap?: string[] } | null>(null)
    const heard = (t: { from: number; snap?: string[] }) => (t.snap ? voice.after(t.snap) : voice.between(t.from, null)).trim()
    const shown: Record<string, string> = talk ? { ...edits, [talk.id]: appendSpoken(talk.base, heard(talk)) } : edits
    const endTalk = () => { if (talk) { setEdits(shown); setTalk(null) } }
    const toggleTalk = (id: string) => {
        if (talk?.id === id) { endTalk(); return }
        micLogNote(`xem lại: bấm Nói ảnh ${id.slice(-4)}`)
        const cur = { ...shown }
        setEdits(cur)
        setTalk({ id, from: voice.mark(), base: cur[id] || '' })   // mark() bật lại mic nếu máy đã tự tắt (đang trong cú chạm)
    }
    const allSetRef = useRef(false)
    const giRef = useRef<Record<string, number>>({})
    // GIỮ ĐỂ NÓI (màn chụp lỗi): nhấn giữ → mic bật, chữ đổ vào ảnh vừa chụp; thả ra → chờ 0,7 giây chốt chữ rồi tắt mic hẳn.
    const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    /** Ngón tay đang đè nút — đổi màu nút / băng chữ NGAY lúc nhấn và lúc thả (việc chốt mấy chữ cuối chạy ngầm phía sau) */
    const [holding, setHolding] = useState(false)
    const holdingRef = useRef(false)
    holdingRef.current = holding
    const healTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const [revive, setRevive] = useState(false)
    const talkRef = useRef(talk)
    talkRef.current = talk
    const editsRef = useRef(edits)
    editsRef.current = edits
    const closeHold = () => {
        const t = talkRef.current
        if (t) { const text = appendSpoken(t.base, heard(t)); setEdits(e => ({ ...e, [t.id]: text })); setTalk(null) }
        // KHÔNG tắt mic ở đây: trên iPhone, tắt lượt nghe khi camera đang chạy làm camera đen hình. Mic cứ nghe nền, nhưng chữ CHỈ được lấy trong lúc giữ nút.
    }
    const recRef = useRef<Recording | null>(null)
    const recId = useRef<string | null>(null)
    const [thinking, setThinking] = useState(0)
    const [recErr, setRecErr] = useState('')
    const recDown = (id: string) => {
        setHolding(true); setRecErr('')
        micLogNote(`GIỮ thu âm ảnh ${id.slice(-4)}`)
        recId.current = id
        recRef.current = startRec()
        if (!recRef.current) void prepMic().then(ok => {
            if (!ok) { setRecErr('Chưa cho phép micro — vào Cài đặt iPhone → Safari/Claude → Micro → Cho phép'); return }
            if (holdingRef.current && !recRef.current) recRef.current = startRec()
        })
    }
    const recUp = () => {
        setHolding(false)
        const r = recRef.current, id = recId.current
        recRef.current = null
        if (!r || !id) return
        micLogNote('THẢ nút thu âm')
        setTimeout(async () => {
            const blob = await r.stop()
            setThinking(n => n + 1)
            const res = await transcribeBlob(blob, Date.now() - r.t0)
            setThinking(n => n - 1)
            if (res.text) { setRecErr(''); setEdits(e => ({ ...e, [id]: appendSpoken(e[id] || '', res.text!) })) }
            else setRecErr(res.error || 'Không nghe rõ — thử lại')
        }, 350)   // chờ 0,35s để không cụt chữ cuối
    }
    const holdDown = (id: string | undefined) => {
        if (!id) return
        if (rec) { recDown(id); return }
        setHolding(true)
        if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null; if (talkRef.current?.id === id) return }   // nhấn lại ngay: nói tiếp vào cùng ảnh
        if (talkRef.current) closeHold()
        micLogNote(`GIỮ nói ảnh ${id.slice(-4)}`)
        const from = voice.mark()
        setTalk({ id, from, base: editsRef.current[id] || '', snap: voice.snap() })   // mark() chạy ngay trong cú chạm để iPhone cho bật mic
        // Đang giữ mà 1,8 giây chưa ra chữ nào (hay gặp sau "Chụp thêm") → tự mở lượt nghe mới, người dùng cứ giữ tay và nói tiếp
        if (healTimer.current) clearTimeout(healTimer.current)
        healTimer.current = setTimeout(() => {
            healTimer.current = null
            const t = talkRef.current
            if (holdingRef.current && t && t.id === id && !heard(t)) { micLogNote('giữ 1,8s chưa ra chữ → làm mới mic'); setRevive(true); voice.refresh(); setTimeout(() => setRevive(false), 2500) }
        }, 1800)
    }
    const holdUp = () => {
        if (rec) { recUp(); return }
        setHolding(false)
        if (healTimer.current) { clearTimeout(healTimer.current); healTimer.current = null }
        if (!talkRef.current || holdTimer.current) return
        micLogNote('THẢ nút nói')
        holdTimer.current = setTimeout(() => { holdTimer.current = null; closeHold() }, 500)
    }
    useEffect(() => () => { if (holdTimer.current) clearTimeout(holdTimer.current) }, [])
    const [join, setJoin] = useState<Record<string, boolean>>({})
    const [bad, setBad] = useState<Record<string, boolean>>({})
    // Gán "của ai" + hạng mục cho từng ảnh lỗi. Ảnh chưa gán thì dùng theo ảnh lỗi ngay phía trên (gán 1 lần cho cả loạt).
    type Own = { team?: string; taskId?: string; taskName?: string; floor?: string; area?: string }
    const [own, setOwn] = useState<Record<string, Own>>({})
    const [pick, setPick] = useState<{ id: string; kind: 'team' | 'task' | 'place' } | null>(null)
    const [pickQ, setPickQ] = useState('')
    const canAssign = !!(teamOpts || taskOpts)
    const nrm = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim()
    const [need, setNeed] = useState(false)
    const use = () => {
        if (mode === 'loi' && canAssign && !allSetRef.current) { setNeed(true); return }
        const list = shotsRef.current
        list.filter(s => s.gone).forEach(s => URL.revokeObjectURL(s.url))
        onDone(list.filter(s => !s.gone).map(s => ({ id: s.id, blob: s.blob, url: s.url, text: (shown[s.id] || '').trim(), isIssue: mode === 'mix' && !!bad[s.id],
            team: eff[s.id]?.team, taskId: eff[s.id]?.taskId, taskName: eff[s.id]?.taskName, floor: eff[s.id]?.floor, area: eff[s.id]?.area,
            group: mode === 'loi' ? giRef.current[s.id] : undefined })))
    }
    // Thoát khi đã có ảnh: bấm X lần 1 chỉ hỏi, lần 2 mới bỏ — khỏi mất cả loạt ảnh vì chạm nhầm
    const [sureQuit, setSureQuit] = useState(false)
    const cancel = () => {
        if (shots.some(s => !s.gone) && !sureQuit) { setSureQuit(true); setTimeout(() => setSureQuit(false), 4000); return }
        voice.cancel(); shots.forEach(s => URL.revokeObjectURL(s.url)); onCancel()
    }
    const undo = () => setShots(ss => { const k = ss.map(s => !!s.gone).lastIndexOf(true); return k < 0 ? ss : ss.map((s, i) => i === k ? { ...s, gone: false } : s) })
    const goneCount = shots.filter(s => s.gone).length

    const visible = shots.map((s, i) => ({ ...s, text: edits[s.id] ?? textOf(shots, i) })).filter(s => !s.gone)
    const isBad = (id: string) => mode === 'loi' || (mode === 'mix' && !!bad[id])
    /** Đội / hạng mục áp cho từng ảnh: của chính nó, không có thì lấy theo ảnh lỗi gần nhất phía trên. */
    const eff: Record<string, Own & { inheritedTeam?: boolean; inheritedTask?: boolean; inheritedPlace?: boolean }> = {}
    {
        let lastTeam = (defaultTeam || '').trim(), lastTask: Own = {}, lastPlace: Own = {}
        for (const v of visible) {
            if (!isBad(v.id)) continue
            const o = own[v.id] || {}
            if (o.team) lastTeam = o.team
            if (o.taskId || o.taskName) lastTask = { taskId: o.taskId, taskName: o.taskName }
            if (o.floor || o.area) lastPlace = { floor: o.floor, area: o.area }
            eff[v.id] = { team: lastTeam || undefined, ...lastTask, ...lastPlace, inheritedPlace: !(o.floor || o.area) && !!(lastPlace.floor || lastPlace.area), inheritedTeam: !o.team && !!lastTeam, inheritedTask: !(o.taskId || o.taskName) && !!(lastTask.taskId || lastTask.taskName) }
        }
    }
    const setTeamOf = (id: string, team: string) => { setOwn(o => ({ ...o, [id]: { ...o[id], team: team.trim() || undefined } })); setPick(null); setPickQ('') }
    const setTaskOf = (id: string, t: { id?: string; name: string; subcontractor?: string | null }) => {
        setOwn(o => {
            const cur = o[id] || {}
            // Hạng mục có đội phụ trách (và là đội của công trình) mà ảnh này chưa có đội → điền luôn
            const sub = (t.subcontractor || '').trim()
            const autoTeam = !cur.team && !eff[id]?.team && sub && (teamOpts || []).some(x => nrm(x) === nrm(sub)) ? sub : cur.team
            return { ...o, [id]: { ...cur, taskId: t.id, taskName: t.name.trim(), team: autoTeam } }
        })
        setPick(null); setPickQ('')
    }
    const setPlaceOf = (id: string, patch: { floor?: string; area?: string }) => setOwn(o => {
        const base = o[id]?.floor || o[id]?.area ? o[id] : { ...o[id], floor: eff[id]?.floor, area: eff[id]?.area }   // sửa vị trí đang thừa hưởng → chép về ảnh này rồi sửa
        const next = { ...base, ...patch }
        return { ...o, [id]: { ...next, floor: next.floor?.trim() ? next.floor : undefined, area: next.area?.trim() ? next.area : undefined } }
    })
    const placeOf = (id: string) => [eff[id]?.floor, eff[id]?.area].map(x => (x || '').trim()).filter(Boolean).join(' · ')
    const curShot = visible[visible.length - 1]

    // Chụp lỗi: MỖI ẢNH = 1 LỖI (mô tả không bắt buộc). Ảnh chụp thêm góc khác của cùng lỗi thì bấm "Gộp lỗi trên".
    const gi = mode === 'loi' ? (() => { let g = -1; return visible.map((v, i) => { if (i === 0 || !join[v.id]) g++; return g }) })() : groupIndex(visible.map(v => shown[v.id] || ''))
    const nLoi = visible.length ? Math.max(...gi) + 1 : 0
    const nKem = mode === 'loi' ? visible.length - nLoi : visible.length - visible.filter(v => (shown[v.id] || '').trim()).length - (visible.some(v => (shown[v.id] || '').trim()) ? 0 : 1)
    /** Lỗi nào cũng đã có mô tả + đội (+ hạng mục) → bấm 1 lần là lưu luôn, khỏi qua bước điền form. */
    const allSet = mode === 'loi' && canAssign && nLoi > 0 && Array.from({ length: nLoi }, (_, g) => visible.filter((_v, i) => gi[i] === g)).every(ps =>
        ps.some(v => eff[v.id]?.team))
    allSetRef.current = allSet
    giRef.current = Object.fromEntries(visible.map((v, i) => [v.id, gi[i]]))
    if (review) return (
        <div className="fixed inset-0 z-[90] bg-slate-50 flex flex-col">
            {view !== null && <PhotoViewer urls={visible.map(v => v.url)} start={view} title="Xem ảnh" onClose={() => setView(null)} />}
            <div className="flex items-center gap-2 px-3 pt-[max(env(safe-area-inset-top),12px)] pb-2 bg-white border-b border-slate-200">
                <button onClick={() => { endTalk(); if (!camLive()) voice.rest(); setReview(false) }} className="h-10 px-3 rounded-full bg-slate-100 text-sm font-semibold text-slate-700">‹ Chụp thêm</button>
                <div className="flex-1 text-center text-sm font-bold text-slate-900">Xem lại {visible.length} ảnh</div>
                <button onClick={cancel} className={`h-12 rounded-full flex items-center justify-center text-[13px] font-bold ${sureQuit ? 'px-3 bg-rose-600 text-white' : 'w-12 bg-slate-100'}`} aria-label="Huỷ">{sureQuit ? `Bỏ ${visible.length} ảnh?` : <X className="w-6 h-6 text-slate-700" />}</button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                {goneCount > 0 && <button type="button" onClick={undo} className="w-full py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-sm font-semibold text-amber-900">Đã bỏ {goneCount} ảnh · Hoàn tác</button>}
                {visible.some(v => !(shown[v.id] || '').trim()) && <p className="text-[13px] text-slate-600">{mode === 'loi' ? 'Mỗi ảnh là 1 lỗi. Mô tả không bắt buộc — cần thì bấm Nói hoặc gõ.' : 'Ảnh chưa có chữ: bấm Nói ở ảnh đó rồi đọc.'}</p>}
                {visible.map((s, i) => (
                    <div key={s.id} className="flex flex-wrap gap-2.5 bg-white rounded-xl border border-slate-200 p-2">
                        <button type="button" onClick={() => setView(i)} className="relative shrink-0 w-24 h-24 rounded-lg overflow-hidden bg-slate-100">
                            <img src={s.url} alt={`Ảnh ${i + 1}`} className="w-full h-full object-cover" />
                            <span className={`absolute top-1 left-1 text-[11px] font-bold text-white rounded px-1.5 ${mode === 'loi' && i > 0 && gi[i] === gi[i - 1] ? 'bg-slate-500' : mode === 'loi' ? 'bg-[#7A1216]' : 'bg-black/60'}`}>{mode === 'loi' ? (i > 0 && gi[i] === gi[i - 1] ? `Kèm lỗi ${gi[i] + 1}` : `Lỗi ${gi[i] + 1}`) : i + 1}</span>
                        </button>
                        <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                            <textarea ref={el => { boxes.current[s.id] = el }} value={shown[s.id] ?? ''} onChange={e => { const v = e.target.value; setTalk(null); setEdits({ ...shown, [s.id]: v }) }}
                                onFocus={() => { if (camLive()) { micLogNote('chạm ô chữ: tắt camera để dùng bàn phím'); stopCam() } }}
                                rows={3} placeholder="Mô tả ảnh này…" className="w-full flex-1 px-2.5 py-2 border border-slate-200 rounded-lg text-base sm:text-sm resize-none" />
                            <div className="flex gap-1.5">
                                <button type="button" onClick={() => toggleTalk(s.id)} className={`flex-1 py-3 rounded-lg text-sm font-bold flex items-center justify-center gap-1.5 ${talk?.id === s.id ? 'bg-rose-600 text-white' : 'border border-slate-300 text-slate-800 bg-white'}`}>
                                    <Mic className={`w-4 h-4 ${talk?.id === s.id && voice.on ? 'animate-pulse' : ''}`} />{talk?.id === s.id ? (voice.on ? 'Dừng' : 'Mic tắt — bấm lại') : 'Nói'}
                                </button>
                                {mode === 'mix' && <button type="button" onClick={() => setBad(b => ({ ...b, [s.id]: !b[s.id] }))} className={`min-w-[64px] px-3 rounded-lg text-[13px] font-bold border ${bad[s.id] ? 'bg-[#7A1216] border-[#7A1216] text-white' : 'border-[#7A1216]/40 text-[#7A1216] bg-white'}`}>{bad[s.id] ? '✓ Lỗi' : 'Lỗi?'}</button>}
                                {mode === 'loi' && i > 0 && <button type="button" onClick={() => setJoin(j => ({ ...j, [s.id]: !j[s.id] }))} className={`px-2.5 rounded-lg text-[12px] font-semibold border ${join[s.id] ? 'bg-slate-900 border-slate-900 text-white' : 'border-slate-200 text-slate-600 bg-white'}`}>{join[s.id] ? '✓ Gộp lỗi trên' : 'Gộp lỗi trên'}</button>}
                                <button type="button" onClick={() => remove(s.id)} className="px-3 rounded-lg border border-slate-200 text-[13px] text-rose-600">Bỏ</button>
                            </div>
                        </div>
                        {canAssign && isBad(s.id) && <div className="basis-full w-full grid grid-cols-3 gap-1.5">
                            <button type="button" aria-expanded={pick?.id === s.id && pick.kind === 'team'} onClick={() => { setPickQ(''); setPick(p => p?.id === s.id && p.kind === 'team' ? null : { id: s.id, kind: 'team' }) }}
                                className={`min-w-0 px-2.5 min-h-[40px] rounded-lg text-[13px] text-left truncate border ${eff[s.id]?.team ? (eff[s.id]?.inheritedTeam ? 'border-slate-200 text-slate-600 bg-slate-50' : 'border-slate-900 text-slate-900 font-semibold bg-white') : 'border-dashed border-rose-300 text-rose-700 bg-white'}`}>
                                {eff[s.id]?.team || 'Của ai?'}</button>
                            <button type="button" aria-expanded={pick?.id === s.id && pick.kind === 'task'} onClick={() => { setPickQ(''); setPick(p => p?.id === s.id && p.kind === 'task' ? null : { id: s.id, kind: 'task' }) }}
                                className={`min-w-0 px-2.5 min-h-[40px] rounded-lg text-[13px] text-left truncate border ${eff[s.id]?.taskName ? (eff[s.id]?.inheritedTask ? 'border-slate-200 text-slate-600 bg-slate-50' : 'border-slate-900 text-slate-900 font-semibold bg-white') : 'border-dashed border-slate-300 text-slate-600 bg-white'}`}>
                                {eff[s.id]?.taskName || 'Hạng mục (nếu có)'}</button>
                            <button type="button" aria-expanded={pick?.id === s.id && pick.kind === 'place'} onClick={() => { setPickQ(''); setPick(p => p?.id === s.id && p.kind === 'place' ? null : { id: s.id, kind: 'place' }) }}
                                className={`min-w-0 px-2.5 min-h-[40px] rounded-lg text-[13px] text-left truncate border ${placeOf(s.id) ? (eff[s.id]?.inheritedPlace ? 'border-slate-200 text-slate-600 bg-slate-50' : 'border-slate-900 text-slate-900 font-semibold bg-white') : 'border-dashed border-slate-300 text-slate-600 bg-white'}`}>
                                {placeOf(s.id) || 'Vị trí?'}</button>
                        </div>}
                        {pick?.id === s.id && <div className="basis-full w-full rounded-lg border border-slate-300 bg-slate-50 p-2 space-y-2">
                            {pick.kind === 'place' && <>
                                <div className="flex flex-wrap gap-1.5">
                                    {(floorOpts || []).map(f => <button key={f} type="button" onClick={() => setPlaceOf(s.id, { floor: eff[s.id]?.floor === f ? '' : f })}
                                        className={`px-3 min-h-[38px] rounded-full text-[13px] border ${eff[s.id]?.floor === f ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white text-slate-700 border-slate-200'}`}>{f}</button>)}
                                </div>
                                <div className="flex gap-1.5">
                                    <input value={eff[s.id]?.area || ''} onChange={e => setPlaceOf(s.id, { area: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') setPick(null) }}
                                        placeholder="Khu vực: WC master, sảnh, cầu thang…" className="flex-1 min-w-0 px-3 min-h-[44px] rounded-lg border border-slate-200 bg-white text-base text-slate-900 outline-none" />
                                    <button type="button" onClick={() => setPick(null)} className="px-4 rounded-lg bg-slate-900 text-white text-sm font-bold">Xong</button>
                                </div>
                                {(areaOpts || []).length > 0 && <div className="flex flex-wrap gap-1.5">
                                    {(areaOpts || []).slice(0, 8).map(a => <button key={a} type="button" onClick={() => setPlaceOf(s.id, { area: a })}
                                        className={`px-3 min-h-[36px] rounded-full text-[13px] border ${eff[s.id]?.area === a ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white text-slate-700 border-slate-200'}`}>{a}</button>)}
                                </div>}
                            </>}
                            {pick.kind !== 'place' && <input autoFocus value={pickQ} onChange={e => setPickQ(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter' && pickQ.trim()) { if (pick.kind === 'team') setTeamOf(s.id, pickQ); else { const hit = (taskOpts || []).find(t => nrm(t.name) === nrm(pickQ)); setTaskOf(s.id, hit || { name: pickQ }) } } }}
                                placeholder={pick.kind === 'team' ? 'Gõ tên đội / người chịu trách nhiệm' : 'Gõ tên hạng mục để tìm hoặc tạo mới'}
                                className="w-full px-3 min-h-[44px] rounded-lg border border-slate-200 bg-white text-base text-slate-900 outline-none" />}
                            {pick.kind === 'team' && <div className="flex flex-wrap gap-1.5">
                                {(teamOpts || []).filter(t => !pickQ.trim() || nrm(t).includes(nrm(pickQ))).slice(0, 12).map(t => <button key={t} type="button" onClick={() => setTeamOf(s.id, t)}
                                    className={`px-3 min-h-[38px] rounded-full text-[13px] border ${eff[s.id]?.team === t ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white text-slate-700 border-slate-200'}`}>{t}</button>)}
                                {pickQ.trim() && !(teamOpts || []).some(t => nrm(t) === nrm(pickQ)) && <button type="button" onClick={() => setTeamOf(s.id, pickQ)} className="px-3 min-h-[38px] rounded-full text-[13px] border border-dashed border-slate-400 text-slate-800 bg-white">Dùng "{pickQ.trim()}"</button>}
                            </div>}
                            {pick.kind === 'task' && <div className="bg-white rounded-lg border border-slate-200 divide-y divide-slate-100 max-h-[232px] overflow-y-auto">
                                {(() => {
                                    const q = nrm(pickQ), tm = eff[s.id]?.team ? nrm(eff[s.id]!.team!) : ''
                                    const list = (taskOpts || []).filter(t => !q || nrm(t.name).includes(q) || nrm(t.subcontractor || '').includes(q))
                                        .sort((a, b) => Number(!!tm && nrm(b.subcontractor || '') === tm) - Number(!!tm && nrm(a.subcontractor || '') === tm)).slice(0, q ? 20 : 8)
                                    return <>
                                        {list.map(t => <button key={t.id} type="button" onClick={() => setTaskOf(s.id, t)} className="w-full text-left px-3 py-2.5 flex items-center gap-2">
                                            <span className="flex-1 min-w-0 text-[14px] text-slate-800 truncate">{t.name}</span>
                                            {t.subcontractor && <span className="text-[11px] text-slate-500 truncate max-w-[38%]">{t.subcontractor}</span>}
                                        </button>)}
                                        {pickQ.trim() && !(taskOpts || []).some(t => nrm(t.name) === q) && <button type="button" onClick={() => setTaskOf(s.id, { name: pickQ })} className="w-full text-left px-3 py-2.5 text-[14px] font-semibold text-emerald-800">+ Tạo hạng mục "{pickQ.trim()}"</button>}
                                        {!list.length && !pickQ.trim() && <p className="px-3 py-2.5 text-[13px] text-slate-500">Chưa có hạng mục — gõ tên để tạo.</p>}
                                    </>
                                })()}
                            </div>}
                        </div>}
                    </div>
                ))}
            </div>
            <div className="p-3 pb-[max(env(safe-area-inset-bottom),12px)] bg-white border-t border-slate-200">
                {mode === 'loi' && canAssign && !allSet && visible.length > 0 && <p className={`text-[12px] mb-1.5 text-center ${need ? 'text-rose-700 font-semibold' : 'text-slate-500'}`}>Chỉ cần chọn Của ai là lưu được. Mô tả, hạng mục, vị trí bỏ trống cũng được.</p>}
                <button onClick={use} disabled={!visible.length} className={`w-full py-3.5 rounded-xl text-white font-bold disabled:opacity-40 ${allSet ? 'bg-[#7A1216]' : mode === 'loi' && canAssign ? 'bg-slate-400' : 'bg-slate-900'}`}>{mode === 'loi' && canAssign ? `Lưu ${nLoi} lỗi${nKem ? ` + ${nKem} ảnh kèm` : ''}` : mode === 'loi' ? `Tiếp: ${nLoi} lỗi${nKem ? ` + ${nKem} ảnh kèm` : ''}` : mode === 'mix' && visible.some(v => bad[v.id]) ? `Tiếp: ${visible.filter(v => !bad[v.id]).length} ghi nhanh + ${visible.filter(v => bad[v.id]).length} lỗi` : mode === 'mix' ? `Lưu ${visible.length} ảnh` : mode === 'note' ? `Lưu ${visible.length} ảnh` : `Tiếp: ${visible.length} ảnh`}</button>
            </div>
        </div>
    )

    return (
        <div ref={root} style={{ touchAction: 'pan-x pan-y' }} className="fixed inset-0 z-[90] bg-black text-white flex flex-col select-none">
            <div className="flex items-center gap-2 px-3 pt-[max(env(safe-area-inset-top),12px)] pb-2">
                <button onClick={cancel} className={`h-12 rounded-full flex items-center justify-center text-[13px] font-bold ${sureQuit ? 'px-3 bg-rose-600' : 'w-12 bg-white/20'}`} aria-label="Huỷ">{sureQuit ? `Bỏ ${visible.length} ảnh?` : <X className="w-6 h-6" />}</button>
                <div className="flex-1 text-center text-sm font-semibold">{title}{visible.length ? ` · ${visible.length} ảnh` : ''}</div>
                <div className="w-11" />
            </div>

            <div className="relative flex-1 overflow-hidden">
                <video ref={video} playsInline muted autoPlay className="absolute inset-0 w-full h-full object-cover" style={{ transform: `scale(${zoom})` }} />
                <div className="absolute top-3 inset-x-0 flex justify-center gap-1.5">
                    {[1, 2, 3].map(z => <button key={z} type="button" onClick={() => applyZoom(z)} className={`min-w-[44px] h-9 px-2 rounded-full text-[13px] font-bold ${Math.round(zoom) === z && Math.abs(zoom - z) < 0.05 ? 'bg-amber-400 text-black' : 'bg-black/55 text-white'}`}>{z}x</button>)}
                    {![1, 2, 3].some(z => Math.abs(zoom - z) < 0.05) && <span className="h-9 px-3 rounded-full bg-amber-400 text-black text-[13px] font-bold flex items-center">{zoom.toFixed(1)}x</span>}
                </div>
                {!ready && <div className="absolute inset-0 flex items-center justify-center text-sm text-white/70">Đang mở camera…</div>}
                {flash && <div className="absolute inset-0 bg-white/70" />}
                {/* Chữ đang nói hiện ngay trên khung hình */}
                <div className="absolute inset-x-3 bottom-3">
                    {curShot ? (
                        <div className="w-full rounded-2xl bg-black/65 backdrop-blur px-3 py-2.5">
                            <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                                <Mic className={`w-4 h-4 ${(ptt ? holding : voice.on) ? 'text-rose-400 animate-pulse' : 'text-white/60'}`} />
                                {ptt ? (rec ? (holding ? `Đang thu âm — nói mô tả ảnh ${visible.length}, thả tay là xong` : thinking > 0 ? 'Đang chuyển thành chữ…' : `Ảnh ${visible.length}: giữ nút mic để nói mô tả (không giữ thì không ghi)`) : holding ? (revive ? 'Đang mở lại mic — cứ giữ tay và nói tiếp' : `Đang nghe — nói mô tả ảnh ${visible.length}, thả tay là dừng`) : `Ảnh ${visible.length}: giữ nút mic để nói mô tả (không giữ thì không ghi)`)
                                    : voice.on ? `Đang nghe — nói mô tả ảnh ${visible.length}` : finishing ? 'Đang chốt chữ…' : 'Mic đang tắt — bấm chụp ảnh kế tiếp mic sẽ bật lại'}
                            </div>
                            <div className="mt-1 flex items-start gap-2">
                                <div className="flex-1 min-w-0 text-base leading-snug min-h-[1.5rem]">{(shown[curShot.id] ?? curShot.text) || <span className="text-white/40">{ptt ? '' : '…'}</span>}</div>
                                {ptt && !holding && (shown[curShot.id] || '').trim() && <button type="button" onClick={() => { if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null } setTalk(null); setEdits(e => ({ ...e, [curShot.id]: '' })) }}
                                    className="shrink-0 h-9 px-3 rounded-full bg-white/20 text-[13px] font-bold text-white">Xoá · nói lại</button>}
                            </div>
                        </div>
                    ) : <div className="rounded-2xl bg-black/50 px-3 py-2 text-[13px] text-white/85 text-center">{hint}</div>}
                    {recErr && <p className="mt-1.5 text-[12px] text-amber-300 text-center">{recErr}</p>}
                    {voice.hint && <p className="mt-1.5 text-[12px] text-amber-300 text-center">{voice.hint}</p>}
                    {!voice.on && voice.diag && <p className="mt-1 text-[10px] text-white/50 text-center">{voice.diag}</p>}
                    <button type="button" onClick={async () => { const text = 'Nhật ký mic Sdqh\n' + micLog().slice(-7000); try { if (navigator.share) { await navigator.share({ text }); return } } catch { /* huỷ → chép */ } try { await navigator.clipboard.writeText(text) } catch { /* bỏ qua */ } }}
                        className="mt-1 w-full text-[10px] text-white/40 underline text-center">Mic không ra chữ? Gửi nhật ký mic · bản 26.12a</button>
                </div>
            </div>

            <div className="px-3 pt-3 pb-[max(env(safe-area-inset-bottom),16px)] bg-black">
                {visible.length > 0 && <div ref={strip} className="flex gap-2 overflow-x-auto mb-3">
                    {visible.map((s, i) => (
                        <div key={s.id} className={`relative shrink-0 w-16 h-16 rounded-lg overflow-hidden border-2 ${s.id === curShot?.id ? 'border-rose-500' : 'border-white/20'}`}>
                            <img src={s.url} alt={`Ảnh ${i + 1}`} className="w-full h-full object-cover" />
                            {(shown[s.id] ?? s.text) && <span className="absolute bottom-0.5 right-0.5 w-4 h-4 rounded-full bg-emerald-500 text-[10px] font-bold flex items-center justify-center">✓</span>}
                        </div>
                    ))}
                </div>}
                <div className="grid grid-cols-3 items-center">
                    {ptt && curShot ? <button type="button" aria-label="Giữ để nói" onContextMenu={e => e.preventDefault()}
                        onPointerDown={e => { e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* bỏ qua */ } holdDown(curShot.id) }} onPointerUp={holdUp} onPointerCancel={holdUp} onLostPointerCapture={holdUp}
                        style={{ touchAction: 'none', WebkitUserSelect: 'none', userSelect: 'none', WebkitTouchCallout: 'none', WebkitTapHighlightColor: 'transparent' } as React.CSSProperties}
                        className={`justify-self-start h-14 px-3.5 rounded-2xl text-[13px] font-bold flex items-center gap-1.5 select-none ${holding ? 'bg-rose-600 text-white scale-105' : 'bg-white/15 text-white'}`}>
                        <Mic className={`w-5 h-5 ${holding ? 'animate-pulse' : ''}`} />{holding ? 'Đang nghe' : 'Giữ để nói'}
                    </button> : <div />}
                    <button onClick={shoot} disabled={!ready || visible.length >= max || finishing} aria-label="Chụp"
                        className="justify-self-center w-20 h-20 rounded-full border-4 border-white flex items-center justify-center disabled:opacity-40 active:scale-95 transition">
                        <span className="w-16 h-16 rounded-full bg-white" />
                    </button>
                    <div className="flex justify-end">
                        <button onClick={finish} disabled={!visible.length || finishing || thinking > 0} className="h-14 px-4 whitespace-nowrap rounded-2xl bg-emerald-600 disabled:bg-white/15 disabled:text-white/40 text-base font-bold flex items-center gap-1.5">
                            <Check className="w-5 h-5" />Xong{visible.length ? ` (${visible.length})` : ''}
                        </button>
                    </div>
                </div>
                {!visible.length && <p className="mt-2 text-center text-[13px] text-white/80">{ptt ? 'Chụp liên tục. Cần mô tả thì giữ nút mic để nói. Bấm Xong khi hết.' : 'Chụp → nói → chụp tiếp. Bấm Xong khi hết.'}</p>}
            </div>
        </div>
    )
}
