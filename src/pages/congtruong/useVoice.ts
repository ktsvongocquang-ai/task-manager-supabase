import { useEffect, useRef, useState } from 'react'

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

let sharedIos: Rec | null = null

/** Bộ nói-ra-chữ dùng chung: nút Nói, máy ảnh trong app… start(cb) gọi cb mỗi câu đã chốt. */
export function useVoice(onFallback?: () => void) {
    const [on, setOn] = useState(false)
    const [interim, setInterim] = useState('')
    const [hint, setHint] = useState('')
    const rec = useRef<Rec | null>(null)
    const cb = useRef<(t: string) => void>(() => {})
    const fb = useRef(onFallback)
    useEffect(() => { fb.current = onFallback }, [onFallback])
    useEffect(() => () => { try { rec.current?.stop() } catch { /* bỏ qua */ } rec.current = null }, [])

    const watch = useRef<ReturnType<typeof setTimeout> | null>(null)
    const clearWatch = () => { if (watch.current) { clearTimeout(watch.current); watch.current = null } }
    useEffect(() => clearWatch, [])

    const start = (onText: (t: string) => void) => {
        cb.current = onText
        const Ctor = getCtor()
        if (!Ctor) { setHint('Máy này chưa nói được trong app. Chạm vào ô chữ rồi bấm 🎤 trên bàn phím để nói.'); fb.current?.(); return }
        setHint('')
        // iPhone: tạo bộ nghe mới lần 2 thì Safari bật mic nhưng không trả chữ → dùng lại đúng 1 bộ nghe cho cả trang.
        let r: Rec
        if (IS_IOS) {
            if (!sharedIos) sharedIos = new Ctor()
            r = sharedIos
            try { (r as unknown as { abort?: () => void }).abort?.() } catch { /* bỏ qua */ }
        } else {
            try { (rec.current as unknown as { abort?: () => void })?.abort?.() } catch { /* bỏ qua */ }
            r = new Ctor()
        }
        rec.current = null
        r.lang = 'vi-VN'; r.continuous = !IS_IOS; r.interimResults = true
        const done = new Set<number>()
        let heard = false
        r.onresult = e => {
            if (rec.current !== r) return
            heard = true; clearWatch()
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
        r.onend = () => { if (rec.current === r) { rec.current = null; clearWatch(); setOn(false); setInterim('') } }
        const go = () => {
            rec.current = r
            r.start(); setOn(true)
            // 8 giây không ra chữ nào (iPhone hay bị) → tắt, chuyển sang mic của bàn phím — cách này iPhone luôn chạy.
            clearWatch()
            watch.current = setTimeout(() => {
                if (heard || rec.current !== r) return
                try { (r as unknown as { abort?: () => void }).abort?.() } catch { /* bỏ qua */ }
                rec.current = null; setOn(false); setInterim('')
                setHint('Máy chưa nhận giọng. Chạm vào ô chữ rồi bấm 🎤 trên bàn phím để nói.')
                fb.current?.()
            }, 8000)
        }
        try { go() } catch {
            // Bộ nghe chưa nhả xong → đợi chút rồi bật lại
            setTimeout(() => { try { go() } catch { rec.current = null; setHint('Không bật được micro. Chạm vào ô chữ rồi bấm 🎤 trên bàn phím.'); fb.current?.() } }, 350)
        }
    }
    const stop = () => {
        const r = rec.current
        clearWatch()
        try { r?.stop() } catch { /* bỏ qua */ }
        setOn(false)
        // Máy không báo 'kết thúc' thì 1,5 giây sau tự nhả để lần bấm sau vẫn nói được.
        setTimeout(() => { if (rec.current === r) { try { (r as unknown as { abort?: () => void })?.abort?.() } catch { /* bỏ qua */ } rec.current = null; setInterim('') } }, 1500)
    }

    return { on, interim, hint, start, stop }
}

