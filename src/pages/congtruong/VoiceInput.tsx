import { useEffect, useRef, useState } from 'react'
import { Loader2, Mic, Square } from 'lucide-react'
import { isIos, micLogNote, useVoice } from './useVoice'
import { prepMic, recSupported, releaseMicSoon, startRec, transcribeBlob, type Recording } from './holdRec'

interface Props {
    /** Gọi mỗi khi có câu nói xong (đã chốt). */
    onText: (spoken: string) => void
    /** Nút to (dùng ở màn Ghi nhanh) hay nút nhỏ cạnh ô chữ. */
    big?: boolean
    label?: string
    /** Giọng nói trong app không chạy (iPhone) → gọi để mở bàn phím ở ô chữ, dùng mic bàn phím. */
    onFallback?: () => void
}

/**
 * iPhone / iPad: THU ÂM rồi máy chủ chuyển thành chữ (như nút mic ở Chụp lỗi) — bộ nhận giọng của Safari hay bật mic mà
 * không trả chữ. Máy khác: nhận giọng của trình duyệt, chữ hiện ngay lúc nói.
 */
export const VoiceButton = (p: Props) => isIos() && recSupported() ? <RecordButton {...p} /> : <LiveButton {...p} />

const cls = (big: boolean | undefined, label: string, on: boolean, busy: boolean) => big
    ? `w-full py-3.5 rounded-xl text-base font-bold flex items-center justify-center gap-2 ${on ? 'bg-rose-600 text-white animate-pulse' : 'bg-slate-900 text-white'} ${busy ? 'opacity-70' : ''}`
    : `${label ? 'px-3' : 'w-10 justify-center'} min-h-[40px] rounded-lg text-[13px] font-semibold flex items-center gap-1.5 border ${(on || busy) && !label ? 'w-auto px-3 ' : ''}${on ? 'bg-rose-600 border-rose-600 text-white animate-pulse' : 'bg-white border-slate-200 text-slate-700'}`

/** Nói tối đa 1 phút mỗi lần, quá thì tự chốt. */
const MAX_MS = 60_000

const RecordButton = ({ onText, big, label = 'Nói', onFallback }: Props) => {
    const [st, setSt] = useState<'idle' | 'prep' | 'rec' | 'send'>('idle')
    const [sec, setSec] = useState(0)
    const [hint, setHint] = useState('')
    const rec = useRef<Recording | null>(null)
    const alive = useRef(true)
    const cb = useRef(onText)
    useEffect(() => { cb.current = onText }, [onText])
    useEffect(() => { alive.current = true; return () => { alive.current = false; const r = rec.current; rec.current = null; if (r) { void r.stop(); releaseMicSoon() } } }, [])

    const stop = async () => {
        const r = rec.current
        if (!r) return
        rec.current = null
        const ms = Date.now() - r.t0
        setSt('send')
        const blob = await r.stop()
        releaseMicSoon()
        const out = ms < 700 ? { error: 'Nói xong rồi mới bấm dừng' } : await transcribeBlob(blob, ms)
        if (!alive.current) return
        setSt('idle')
        if ('text' in out && out.text) cb.current(out.text)
        else setHint(out.error || 'Chưa nghe được, thử lại')
    }
    const start = async () => {
        setHint('')
        if (!navigator.onLine) { setHint('Mất mạng, chưa đổi giọng ra chữ được. Gõ tay giúp.'); onFallback?.(); return }
        micLogNote('nút Nói (thu âm) bấm')
        setSt('prep')
        const ok = await prepMic()
        const r = ok && alive.current ? startRec() : null
        if (!r) { if (alive.current) { setSt('idle'); setHint(ok ? 'Không thu âm được, thử lại' : 'Chưa cho phép micro. Vào Cài đặt iPhone, tìm Safari hoặc DQH App, bật Micro.') } return }
        rec.current = r; setSec(0); setSt('rec')
    }
    const stopRef = useRef(stop)
    useEffect(() => { stopRef.current = stop })
    useEffect(() => {
        if (st !== 'rec') return
        const t0 = Date.now()
        const t = setInterval(() => { setSec(Math.floor((Date.now() - t0) / 1000)); if (Date.now() - t0 > MAX_MS) void stopRef.current() }, 500)
        return () => clearInterval(t)
    }, [st])

    const ic = big ? 'w-5 h-5' : 'w-3.5 h-3.5'
    const busy = st === 'prep' || st === 'send'
    return (
        <div className={big ? 'w-full' : 'inline-flex flex-col items-end'}>
            <button type="button" disabled={busy} onClick={() => void (st === 'rec' ? stop() : start())} className={cls(big, label, st === 'rec', busy)} aria-label={st === 'rec' ? 'Dừng nói' : 'Bấm để nói'}>
                {st === 'rec' ? <><Square className={ic} />Nói đi, xong bấm đây · {sec}s</> : busy ? <><Loader2 className={`${ic} animate-spin`} />{st === 'prep' ? 'Mở mic…' : 'Đang ra chữ…'}</> : <><Mic className={ic} />{label}</>}
            </button>
            {hint && <p role="status" className="mt-1 text-[12px] text-amber-800 max-w-[240px]">{hint}</p>}
        </div>
    )
}

const LiveButton = ({ onText, big, label = 'Nói', onFallback }: Props) => {
    const { on, interim, hint, start: startV, stop } = useVoice(onFallback)
    const cbRef = useRef(onText)
    useEffect(() => { cbRef.current = onText }, [onText])
    const start = () => startV(t => cbRef.current(t))

    return (
        <div className={big ? 'w-full' : 'inline-flex flex-col items-end'}>
            <button type="button" onClick={on ? stop : start} className={cls(big, label, on, false)} aria-label={on ? 'Dừng nói' : 'Bấm để nói'}>
                {on ? <><Square className={big ? 'w-5 h-5' : 'w-3.5 h-3.5'} />Đang nghe… bấm để dừng</> : <><Mic className={big ? 'w-5 h-5' : 'w-3.5 h-3.5'} />{label}</>}
            </button>
            {on && interim && <p className="mt-1 text-[13px] text-slate-500 italic">{interim}</p>}
            {hint && <p className="mt-1 text-[12px] text-amber-700">{hint}</p>}
        </div>
    )
}
