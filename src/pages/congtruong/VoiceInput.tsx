import { useEffect, useRef } from 'react'
import { Mic, Square } from 'lucide-react'
import { useVoice } from './useVoice'

interface Props {
    /** Gọi mỗi khi có câu nói xong (đã chốt). */
    onText: (spoken: string) => void
    /** Nút to (dùng ở màn Ghi nhanh) hay nút nhỏ cạnh ô chữ. */
    big?: boolean
    label?: string
    /** Giọng nói trong app không chạy (iPhone) → gọi để mở bàn phím ở ô chữ, dùng mic bàn phím. */
    onFallback?: () => void
}

export const VoiceButton = ({ onText, big, label = 'Nói', onFallback }: Props) => {
    const { on, interim, hint, start: startV, stop } = useVoice(onFallback)
    const cbRef = useRef(onText)
    useEffect(() => { cbRef.current = onText }, [onText])
    const start = () => startV(t => cbRef.current(t))

    return (
        <div className={big ? 'w-full' : 'inline-flex flex-col items-end'}>
            <button type="button" onClick={on ? stop : start}
                className={big
                    ? `w-full py-3.5 rounded-xl text-base font-bold flex items-center justify-center gap-2 ${on ? 'bg-rose-600 text-white animate-pulse' : 'bg-slate-900 text-white'}`
                    : `${label ? 'px-3' : 'w-10 justify-center'} min-h-[40px] rounded-lg text-[13px] font-semibold flex items-center gap-1.5 border ${on && !label ? 'w-auto px-3 ' : ''}${on ? 'bg-rose-600 border-rose-600 text-white animate-pulse' : 'bg-white border-slate-200 text-slate-700'}`}
                aria-label={on ? 'Dừng nói' : 'Bấm để nói'}>
                {on ? <><Square className={big ? 'w-5 h-5' : 'w-3.5 h-3.5'} />Đang nghe… bấm để dừng</> : <><Mic className={big ? 'w-5 h-5' : 'w-3.5 h-3.5'} />{label}</>}
            </button>
            {on && interim && <p className="mt-1 text-[13px] text-slate-500 italic">{interim}</p>}
            {hint && <p className="mt-1 text-[12px] text-amber-700">{hint}</p>}
        </div>
    )
}
