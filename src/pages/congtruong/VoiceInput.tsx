import { useEffect, useRef, useState } from 'react'
import { Mic, Square } from 'lucide-react'

/**
 * NÓI THAY GÕ — bấm mic, nói tiếng Việt, chữ tự điền vào ô.
 * Dùng nhận dạng giọng nói có sẵn của trình duyệt (Chrome Android, Safari iPhone). Máy không hỗ trợ thì nhắc dùng
 * nút mic trên bàn phím điện thoại (cũng ra chữ, chỉ chậm hơn 1 chạm).
 */

type Rec = {
    lang: string; continuous: boolean; interimResults: boolean
    onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
    onend: (() => void) | null; onerror: ((e: { error?: string }) => void) | null
    start: () => void; stop: () => void
}
type RecCtor = new () => Rec

const IS_IOS = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

const getCtor = (): RecCtor | null => {
    const w = window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor }
    return w.SpeechRecognition || w.webkitSpeechRecognition || null
}
interface Props {
    /** Gọi mỗi khi có câu nói xong (đã chốt). */
    onText: (spoken: string) => void
    /** Nút to (dùng ở màn Ghi nhanh) hay nút nhỏ cạnh ô chữ. */
    big?: boolean
    label?: string
}

export const VoiceButton = ({ onText, big, label = 'Nói' }: Props) => {
    const [on, setOn] = useState(false)
    const [interim, setInterim] = useState('')
    const [hint, setHint] = useState('')
    const rec = useRef<Rec | null>(null)
    const cb = useRef(onText)
    useEffect(() => { cb.current = onText }, [onText])
    useEffect(() => () => { try { rec.current?.stop() } catch { /* bỏ qua */ } rec.current = null }, [])

    const start = () => {
        const Ctor = getCtor()
        if (!Ctor) { setHint('Máy này chưa nói được trong app. Bấm nút mic trên bàn phím để nói.'); return }
        setHint('')
        // Phiên cũ chưa tắt hẳn (iPhone hay bị) → huỷ trước, nếu không lần nói thứ 2 không chạy.
        try { (rec.current as unknown as { abort?: () => void })?.abort?.() } catch { /* bỏ qua */ }
        rec.current = null
        const r = new Ctor()
        // iPhone/iPad: chế độ nghe liên tục hay treo sau lần đầu và lặp chữ → nghe từng câu, mỗi lần bấm 1 câu.
        r.lang = 'vi-VN'; r.continuous = !IS_IOS; r.interimResults = true
        const done = new Set<number>()
        r.onresult = e => {
            if (rec.current !== r) return
            let temp = ''
            for (let i = e.resultIndex; i < e.results.length; i++) {
                const res = e.results[i]
                if (res.isFinal) { if (!done.has(i)) { done.add(i); cb.current(res[0].transcript) } }
                else temp += res[0].transcript
            }
            setInterim(temp)
        }
        r.onerror = e => {
            if (e?.error === 'not-allowed' || e?.error === 'service-not-allowed') setHint('Chưa cho phép micro. Mở cài đặt trình duyệt, cho phép micro cho app.')
            else if (e?.error && e.error !== 'no-speech' && e.error !== 'aborted') setHint('Không nghe rõ, bấm nói lại.')
        }
        r.onend = () => { if (rec.current === r) { rec.current = null; setOn(false); setInterim('') } }
        rec.current = r
        try { r.start(); setOn(true) } catch { rec.current = null; setHint('Không bật được micro, thử lại.') }
    }
    const stop = () => {
        const r = rec.current
        try { r?.stop() } catch { /* bỏ qua */ }
        setOn(false)
        // Máy không báo 'kết thúc' thì 1,5 giây sau tự nhả để lần bấm sau vẫn nói được.
        setTimeout(() => { if (rec.current === r) { try { (r as unknown as { abort?: () => void })?.abort?.() } catch { /* bỏ qua */ } rec.current = null; setInterim('') } }, 1500)
    }

    return (
        <div className={big ? 'w-full' : 'inline-flex flex-col items-end'}>
            <button type="button" onClick={on ? stop : start}
                className={big
                    ? `w-full py-3.5 rounded-xl text-base font-bold flex items-center justify-center gap-2 ${on ? 'bg-rose-600 text-white animate-pulse' : 'bg-slate-900 text-white'}`
                    : `px-3 py-2 rounded-lg text-[13px] font-semibold flex items-center gap-1.5 border ${on ? 'bg-rose-600 border-rose-600 text-white animate-pulse' : 'bg-white border-slate-200 text-slate-700'}`}
                aria-label={on ? 'Dừng nói' : 'Bấm để nói'}>
                {on ? <><Square className={big ? 'w-5 h-5' : 'w-3.5 h-3.5'} />Đang nghe… bấm để dừng</> : <><Mic className={big ? 'w-5 h-5' : 'w-3.5 h-3.5'} />{label}</>}
            </button>
            {on && interim && <p className="mt-1 text-[13px] text-slate-500 italic">{interim}</p>}
            {hint && <p className="mt-1 text-[12px] text-amber-700">{hint}</p>}
        </div>
    )
}
