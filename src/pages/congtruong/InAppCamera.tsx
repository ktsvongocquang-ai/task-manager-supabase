import { useEffect, useRef, useState } from 'react'
import { Check, Mic, X } from 'lucide-react'
import { isIos, useDictation } from './useVoice'
import { appendSpoken } from './voiceText'
import { VoiceButton } from './VoiceInput'
import { PhotoViewer } from './PhotoViewer'
import type { Shot } from './cameraSupport'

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
    /** Dòng gợi ý ở bước xem lại (VD: mỗi ảnh có chữ = 1 lỗi) */
    reviewNote?: string
}

const MAX_W = 1600

export const InAppCamera = ({ title, hint, onDone, onCancel, onUnavailable, max = 30, reviewNote }: Props) => {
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
    const [finishing, setFinishing] = useState(false)
    const shotsRef = useRef<(Shot & { start: number; gone?: boolean })[]>([])
    useEffect(() => { shotsRef.current = shots }, [shots])
    const voice = useDictation()
    /** Chữ của từng ảnh = đoạn lời nói từ lúc chụp ảnh đó tới lúc chụp ảnh kế tiếp. */
    const textOf = (all: string, list: { start: number }[], i: number) => all.slice(list[i].start, i + 1 < list.length ? list[i + 1].start : all.length).trim().replace(/^[,.\s]+/, '')
    const unavailable = useRef(onUnavailable)
    useEffect(() => { unavailable.current = onUnavailable }, [onUnavailable])

    useEffect(() => {
        let dead = false
        navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false })
            .then(s => {
                if (dead) { s.getTracks().forEach(t => t.stop()); return }
                stream.current = s
                if (video.current) { video.current.srcObject = s; video.current.play().catch(() => { /* bỏ qua */ }) }
                setReady(true)
            })
            .catch(() => { if (!dead) unavailable.current() })
        return () => { dead = true; stream.current?.getTracks().forEach(t => t.stop()); stream.current = null }
    }, [])

    const shoot = () => {
        const v = video.current
        if (!v || !v.videoWidth || visible.length >= max || finishing) return
        const start = voice.mark()
        const scale = Math.min(1, MAX_W / v.videoWidth)
        const c = document.createElement('canvas')
        c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale)
        c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height)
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
        const all = await voice.finish()   // đợi câu cuối được chốt
        const list = shotsRef.current
        setEdits(ed => { const n = { ...ed }; list.forEach((s, i) => { if (n[s.id] === undefined) n[s.id] = textOf(all, list, i) }); return n })
        setFinishing(false); setReview(true)
    }
    const use = () => {
        const list = shotsRef.current
        list.filter(s => s.gone).forEach(s => URL.revokeObjectURL(s.url))
        onDone(list.filter(s => !s.gone).map(s => ({ id: s.id, blob: s.blob, url: s.url, text: (edits[s.id] || '').trim() })))
    }
    const cancel = () => { voice.cancel(); shots.forEach(s => URL.revokeObjectURL(s.url)); onCancel() }

    const visible = shots.map((s, i) => ({ ...s, text: edits[s.id] ?? textOf(voice.text, shots, i) })).filter(s => !s.gone)
    const curShot = visible[visible.length - 1]

    if (review) return (
        <div className="fixed inset-0 z-[90] bg-slate-50 flex flex-col">
            {view !== null && <PhotoViewer urls={visible.map(v => v.url)} start={view} title="Xem ảnh" onClose={() => setView(null)} />}
            <div className="flex items-center gap-2 px-3 pt-[max(env(safe-area-inset-top),12px)] pb-2 bg-white border-b border-slate-200">
                <button onClick={() => setReview(false)} className="h-10 px-3 rounded-full bg-slate-100 text-sm font-semibold text-slate-700">‹ Chụp thêm</button>
                <div className="flex-1 text-center text-sm font-bold text-slate-900">Xem lại {visible.length} ảnh</div>
                <button onClick={cancel} className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center" aria-label="Huỷ"><X className="w-5 h-5 text-slate-600" /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                {reviewNote && <p className="text-[13px] font-semibold text-[#7A1216]">{reviewNote}</p>}
                {isIos() && <p className="text-[12px] text-slate-500">Ảnh chưa có chữ: chạm vào ô chữ rồi bấm 🎤 trên bàn phím iPhone để đọc.</p>}
                {visible.map((s, i) => (
                    <div key={s.id} className="flex gap-2.5 bg-white rounded-xl border border-slate-200 p-2">
                        <button type="button" onClick={() => setView(i)} className="relative shrink-0 w-24 h-24 rounded-lg overflow-hidden bg-slate-100">
                            <img src={s.url} alt={`Ảnh ${i + 1}`} className="w-full h-full object-cover" />
                            <span className="absolute top-1 left-1 text-[11px] font-bold text-white bg-black/60 rounded px-1.5">{i + 1}</span>
                        </button>
                        <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                            <textarea ref={el => { boxes.current[s.id] = el }} value={edits[s.id] ?? ''} onChange={e => { const v = e.target.value; setEdits(ed => ({ ...ed, [s.id]: v })) }}
                                rows={3} placeholder="Mô tả ảnh này…" className="w-full flex-1 px-2.5 py-2 border border-slate-200 rounded-lg text-base sm:text-sm resize-none" />
                            <div className="flex gap-1.5">
                                <div className="flex-1"><VoiceButton label="Nói" onText={t => setEdits(ed => ({ ...ed, [s.id]: appendSpoken(ed[s.id] || '', t) }))} onFallback={() => boxes.current[s.id]?.focus()} /></div>
                                <button type="button" onClick={() => remove(s.id)} className="px-3 rounded-lg border border-slate-200 text-[13px] text-rose-600">Bỏ</button>
                            </div>
                        </div>
                    </div>
                ))}
            </div>
            <div className="p-3 pb-[max(env(safe-area-inset-bottom),12px)] bg-white border-t border-slate-200">
                <button onClick={use} disabled={!visible.length} className="w-full py-3.5 rounded-xl bg-slate-900 text-white font-bold disabled:opacity-40">Dùng {visible.length} ảnh</button>
            </div>
        </div>
    )

    return (
        <div className="fixed inset-0 z-[90] bg-black text-white flex flex-col select-none">
            <div className="flex items-center gap-2 px-3 pt-[max(env(safe-area-inset-top),12px)] pb-2">
                <button onClick={cancel} className="w-11 h-11 rounded-full bg-white/15 flex items-center justify-center" aria-label="Huỷ"><X className="w-5 h-5" /></button>
                <div className="flex-1 text-center text-sm font-semibold">{title}{visible.length ? ` · ${visible.length} ảnh` : ''}</div>
                <button onClick={finish} disabled={!visible.length || finishing} className="h-11 px-4 rounded-full bg-emerald-600 disabled:bg-white/15 disabled:text-white/50 text-sm font-bold flex items-center gap-1">
                    <Check className="w-4 h-4" />Xong
                </button>
            </div>

            <div className="relative flex-1 overflow-hidden">
                <video ref={video} playsInline muted autoPlay className="absolute inset-0 w-full h-full object-cover" />
                {!ready && <div className="absolute inset-0 flex items-center justify-center text-sm text-white/70">Đang mở camera…</div>}
                {flash && <div className="absolute inset-0 bg-white/70" />}
                {/* Chữ đang nói hiện ngay trên khung hình */}
                <div className="absolute inset-x-3 bottom-3">
                    {curShot ? (
                        <div className="w-full rounded-2xl bg-black/65 backdrop-blur px-3 py-2.5">
                            <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                                <Mic className={`w-4 h-4 ${voice.on ? 'text-rose-400 animate-pulse' : 'text-white/60'}`} />
                                {voice.on ? `Đang nghe — nói mô tả ảnh ${visible.length}` : finishing ? 'Đang chốt chữ…' : 'Mic chưa bật'}
                            </div>
                            <div className="mt-1 text-base leading-snug min-h-[1.5rem]">{curShot.text || <span className="text-white/40">…</span>}</div>
                        </div>
                    ) : <div className="rounded-2xl bg-black/50 px-3 py-2 text-[13px] text-white/85 text-center">{hint}</div>}
                    {voice.hint && <p className="mt-1.5 text-[12px] text-amber-300 text-center">{voice.hint}</p>}
                </div>
            </div>

            <div className="px-3 pt-3 pb-[max(env(safe-area-inset-bottom),16px)] bg-black">
                {visible.length > 0 && <div className="flex gap-2 overflow-x-auto mb-3">
                    {visible.map((s, i) => (
                        <div key={s.id} className={`relative shrink-0 w-16 h-16 rounded-lg overflow-hidden border-2 ${s.id === curShot?.id ? 'border-rose-500' : 'border-white/20'}`}>
                            <img src={s.url} alt={`Ảnh ${i + 1}`} className="w-full h-full object-cover" />
                            {s.text && <span className="absolute inset-x-0 bottom-0 bg-black/70 text-[9px] leading-tight px-0.5 line-clamp-2">{s.text}</span>}
                            <button onClick={e => { e.stopPropagation(); remove(s.id) }} className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-black/70 flex items-center justify-center" aria-label="Bỏ ảnh"><X className="w-3 h-3" /></button>
                        </div>
                    ))}
                </div>}
                <div className="flex items-center justify-center">
                    <button onClick={shoot} disabled={!ready || visible.length >= max || finishing} aria-label="Chụp"
                        className="w-20 h-20 rounded-full border-4 border-white flex items-center justify-center disabled:opacity-40 active:scale-95 transition">
                        <span className="w-16 h-16 rounded-full bg-white" />
                    </button>
                </div>
                <p className="mt-2 text-center text-[11px] text-white/50">Mic nghe liên tục: chụp → nói → chụp tiếp → nói. Bấm Xong khi hết.</p>
            </div>
        </div>
    )
}
