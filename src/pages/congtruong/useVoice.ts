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

/** Mỗi trang chỉ 1 bộ nghe chạy tại 1 thời điểm (iPhone từ chối bộ thứ 2 nếu bộ trước chưa tắt hẳn). */
const live: { r: Rec | null } = { r: null }
const killLive = () => { const r = live.r; live.r = null; if (r) { try { (r as unknown as { abort?: () => void }).abort?.() } catch { /* bỏ qua */ } } }
const nowMs = () => Date.now()
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean)
const setLive = (r: Rec | null) => { live.r = r }
export const IOS_KEYBOARD_HINT = 'iPhone: bấm 🎤 trên bàn phím để nói (bàn phím đã mở ở ô chữ).'
export const isIos = () => IS_IOS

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
        // Tắt hẳn bộ nghe đang chạy (của nút này hoặc của máy ảnh) rồi mới bật bộ mới
        killLive()
        const r: Rec = new Ctor()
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
        r.onend = () => { if (live.r === r) setLive(null); if (rec.current === r) { rec.current = null; clearWatch(); setOn(false); setInterim('') } }
        const go = () => {
            rec.current = r
            r.start(); setLive(r); setOn(true)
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


/** Ghép các đoạn kết quả; iPhone hay trả lại cả câu cũ trong đoạn mới → bỏ phần lặp. */
export function joinResults(list: string[]): string {
    const parts: string[] = []
    for (const raw of list) {
        const t = raw.trim()
        if (!t) continue
        const last = parts[parts.length - 1]
        if (last !== undefined && t.startsWith(last)) parts[parts.length - 1] = t
        else if (last !== undefined && last.startsWith(t)) continue
        else parts.push(t)
    }
    return parts.join(' ')
}

/**
 * NGHE CẢ ĐỢT CHỤP — mic bật ở lần chụp đầu; máy tự ngắt thì tự bật lại, không được thì lần bấm chụp kế tiếp bật lại.
 * Mỗi lần chụp đánh dấu vị trí trong lời nói: chữ nói sau lần chụp nào thuộc ảnh đó.
 */
export function useDictation() {
    const rec = useRef<Rec | null>(null)
    const want = useRef(false)
    const base = useRef('')       // chữ của các phiên trước (đã chốt)
    const cur = useRef('')        // chữ của phiên đang chạy
    // Đoạn kết quả (Android/Chrome: mỗi câu 1 đoạn) — đánh mốc theo đoạn để câu đang nghe dở lúc bấm chụp vẫn thuộc ảnh trước,
    // máy sửa lại câu cũng không làm chữ dồn sang ảnh khác. iPhone dồn cả lời vào 1 đoạn → đánh mốc theo ký tự.
    const baseSegs = useRef<string[]>([])
    const curSegs = useRef<string[]>([])
    const [text, setText] = useState('')
    const [on, setOn] = useState(false)
    const [hint, setHint] = useState('')
    const [diag, setDiag] = useState('')
    const sess = useRef(0)
    const quick = useRef(0)

    const full = () => [base.current, cur.current].filter(Boolean).join(' ')

    const begin = () => {
        const Ctor = getCtor()
        if (!Ctor) { setHint('Máy này chưa nghe giọng nói trong app — gõ mô tả sau khi bấm Xong.'); return false }
        killLive()
        const r = new Ctor()
        const t0 = nowMs(); let got = false
        sess.current++
        r.lang = 'vi-VN'; r.continuous = true; r.interimResults = true
        r.onresult = e => {
            if (rec.current !== r) return
            const list: string[] = []
            for (let i = 0; i < e.results.length; i++) list.push(e.results[i][0].transcript)
            got = true; quick.current = 0
            curSegs.current = list
            cur.current = joinResults(list)
            setText(full())
        }
        r.onerror = e => {
            setDiag(`lượt ${sess.current}: ${e?.error || 'lỗi'}`)
            if (e?.error === 'not-allowed' || e?.error === 'service-not-allowed') {
                // Lượt đầu bị chặn = chưa cấp quyền. Các lượt sau bị chặn = máy đòi 1 cú chạm → lần bấm chụp kế tiếp sẽ bật lại.
                if (sess.current <= 1) { want.current = false; setHint('Chưa cho phép micro. Bấm "aA" trên thanh địa chỉ → Cài đặt trang web → Micro → Cho phép.') }
                else quick.current = 99
            }
        }
        r.onend = () => {
            if (rec.current !== r) return
            base.current = full(); cur.current = ''; rec.current = null
            baseSegs.current = [...baseSegs.current, ...curSegs.current]; curSegs.current = []
            if (live.r === r) setLive(null)
            // Máy tự ngắt (im lặng, hết câu) → tự bật lại. Bật lại mà tắt ngay 3 lần liền thì thôi, chờ lần bấm chụp kế tiếp bật.
            if (!got && nowMs() - t0 < 1500) quick.current++
            if (want.current && quick.current < 3) setTimeout(() => { if (want.current && !rec.current) begin() }, 300)
            else setOn(false)
        }
        rec.current = r
        try { r.start(); setLive(r); setOn(true); setHint(''); return true } catch (err) { rec.current = null; setOn(false); setDiag(`lượt ${sess.current}: không bật được (${err instanceof Error ? err.name : 'lỗi'})`); return false }
    }

    /** Gọi trong cú chạm (iPhone chỉ cho bật mic khi người dùng vừa chạm). Trả về vị trí đánh dấu hiện tại. */
    const mark = (): number => {
        want.current = true
        // Trong cú chạm chụp: mic đang tắt thì bật lại ngay (cú chạm cho phép iPhone mở mic)
        if (!rec.current) { quick.current = 0; begin() }
        // iPhone dồn cả lời vào 1 đoạn và hay sửa lại chữ → đánh mốc theo SỐ TỪ (không cắt giữa từ, không lệch khi máy sửa dấu/viết hoa)
        return IS_IOS ? words(full()).length : baseSegs.current.length + curSegs.current.length
    }
    /** Chữ giữa 2 mốc (mốc sau = null: tới hết). */
    const between = (a: number, b: number | null): string => IS_IOS
        ? words(full()).slice(a, b ?? undefined).join(' ')
        : [...baseSegs.current, ...curSegs.current].slice(a, b ?? undefined).map(x => x.trim()).filter(Boolean).join(' ')
    /** Dừng nghe, chờ câu cuối được chốt rồi trả toàn bộ chữ. */
    const finish = (): Promise<string> => new Promise(res => {
        want.current = false
        const r = rec.current
        try { r?.stop() } catch { /* bỏ qua */ }
        setTimeout(() => {
            if (rec.current === r && r) { try { (r as unknown as { abort?: () => void }).abort?.() } catch { /* bỏ qua */ } base.current = full(); cur.current = ''; rec.current = null }
            setOn(false); res(full())
        }, 900)
    })
    const cancel = () => { want.current = false; try { rec.current?.stop() } catch { /* bỏ qua */ } rec.current = null; setOn(false) }
    useEffect(() => () => { want.current = false; try { rec.current?.stop() } catch { /* bỏ qua */ } }, [])
    return { text, on, hint, diag, mark, finish, cancel, between }
}
