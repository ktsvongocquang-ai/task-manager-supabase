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

export const IOS_KEYBOARD_HINT = 'Chạm vào ô chữ rồi bấm 🎤 trên bàn phím để nói.'
export const isIos = () => IS_IOS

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
 * BỘ NGHE DÙNG CHUNG CẢ TRANG — chỉ 1 lượt nghe, bật ở cú chạm đầu tiên và GIỮ CHẠY cho mọi chỗ cần nói
 * (máy ảnh, màn xem lại, các nút Nói). Lý do: iPhone hay không trả chữ khi tắt mic rồi mở lượt nghe mới ngay,
 * nên không tắt/mở theo từng ảnh hay từng nút. Mỗi nơi dùng chỉ "đánh mốc" trong dòng lời nói rồi lấy chữ sau mốc.
 * Máy tự ngắt (im lặng) → tự bật lại; không ai dùng 20 giây → tắt mic.
 */
const E = {
    rec: null as Rec | null, want: false, on: false, hint: '', diag: '',
    base: '', cur: '', baseSegs: [] as string[], curSegs: [] as string[],
    sess: 0, quick: 0, wd: 1, holders: 0, audio: false, t0: 0, idle: null as ReturnType<typeof setTimeout> | null,
    subs: new Set<() => void>(), activeStop: null as (() => void) | null,
}
/** HỘP ĐEN MIC — ghi lại mọi sự kiện mic trên máy thật để chẩn đoán (giữ 400 dòng gần nhất, lưu trên máy). */
const LOG_KEY = 'dqh.miclog'
const logBuf: string[] = (() => { try { return JSON.parse(localStorage.getItem(LOG_KEY) || '[]') as string[] } catch { return [] } })()
const T0 = Date.now()
function log(msg: string) {
    const t = ((Date.now() - T0) / 1000).toFixed(1)
    logBuf.push(`${t}s ${msg}`)
    if (logBuf.length > 400) logBuf.splice(0, logBuf.length - 400)
    // Ghi xuống máy gộp 1,5 giây/lần — ghi mỗi sự kiện làm khựng màn hình lúc đang nói
    if (!logTimer) logTimer = setTimeout(() => { logTimer = null; try { localStorage.setItem(LOG_KEY, JSON.stringify(logBuf)) } catch { /* bỏ qua */ } }, 1500)
}
let logTimer: ReturnType<typeof setTimeout> | null = null
const short = (t: string) => t.length > 40 ? `${t.slice(0, 18)}…${t.slice(-18)}` : t
if (typeof document !== 'undefined') {
    log(`=== mở trang ${new Date().toLocaleTimeString('vi-VN')} | ${navigator.userAgent} | SR=${!!getCtor()} ios=${IS_IOS} standalone=${(navigator as unknown as { standalone?: boolean }).standalone ?? '-'}`)
    document.addEventListener('visibilitychange', () => log(`trang ${document.visibilityState}`))
}
export const micLog = () => logBuf.join('\n')
export function micLogNote(msg: string) { log(msg) }

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean)
const emit = () => E.subs.forEach(f => f())
const full = () => [E.base, E.cur].filter(Boolean).join(' ')

function begin(): boolean {
    const Ctor = getCtor()
    if (!Ctor) { E.hint = 'Máy này chưa nghe được giọng nói trong app. ' + IOS_KEYBOARD_HINT; emit(); return false }
    const r = new Ctor()
    const t0 = Date.now(); let got = false; let nres = 0; let audio = false
    E.sess++
    E.audio = false; E.t0 = Date.now()
    const id = E.sess
    log(`L${id} tạo (want=${E.want} quick=${E.quick} holders=${E.holders})`)
    r.lang = 'vi-VN'; r.continuous = true; r.interimResults = true
    r.onresult = e => {
        if (E.rec !== r) return
        got = true; E.quick = 0; nres++; E.audio = true
        const last = e.results[e.results.length - 1]
        if (nres <= 3 || nres % 5 === 0 || last?.isFinal) log(`L${id} chữ #${nres} đoạn=${e.results.length} idx=${e.resultIndex} final=${Array.from({ length: e.results.length }, (_, i) => e.results[i].isFinal ? 1 : 0).join('')} "${short(last?.[0]?.transcript || '')}"`)
        const list: string[] = []
        for (let i = 0; i < e.results.length; i++) list.push(e.results[i][0].transcript)
        E.curSegs = list; E.cur = joinResults(list)
        emit()
    }
    r.onerror = e => {
        E.diag = `lượt ${E.sess}: ${e?.error || 'lỗi'}`
        log(`L${id} LỖI ${e?.error} ${(e as { message?: string })?.message || ''}`)
        if (e?.error === 'not-allowed' || e?.error === 'service-not-allowed') {
            // Lượt đầu bị chặn = chưa cấp quyền. Lượt sau bị chặn = máy đòi 1 cú chạm → lần chạm kế tiếp bật lại.
            if (E.sess <= 1) { E.want = false; E.hint = 'Chưa cho phép micro. Bấm biểu tượng bên trái thanh địa chỉ → Cài đặt trang web → Micro → Cho phép.' }
            else E.quick = 99
        }
        emit()
    }
    r.onend = () => {
        log(`L${id} end sau ${((Date.now() - t0) / 1000).toFixed(1)}s, ${nres} kết quả, hiện hành=${E.rec === r} want=${E.want}`)
        if (E.rec !== r) return
        E.base = full(); E.cur = ''; E.rec = null
        E.baseSegs = [...E.baseSegs, ...E.curSegs]; E.curSegs = []
        if (!got && Date.now() - t0 < 1500) E.quick++
        if (E.want && E.quick < 3) setTimeout(() => { if (E.want && !E.rec) begin() }, 300)
        else { E.on = false; emit() }
    }
    E.rec = r
    ;(r as unknown as Record<string, unknown>).onstart = () => log(`L${id} onstart`)
    ;(r as unknown as Record<string, unknown>).onaudiostart = () => { audio = true; if (E.rec === r) E.audio = true; log(`L${id} audiostart`) }
    ;(r as unknown as Record<string, unknown>).onspeechstart = () => log(`L${id} speechstart`)
    ;(r as unknown as Record<string, unknown>).onspeechend = () => log(`L${id} speechend`)
    ;(r as unknown as Record<string, unknown>).onaudioend = () => log(`L${id} audioend`)
    // Canh lượt "điếc": bật được nhưng 2,5 giây không thấy tiếng vào và không có chữ → bỏ lượt này, mở lượt mới (1 lần cho mỗi cú chạm).
    setTimeout(() => {
        if (E.rec !== r || audio || got || !E.want || E.wd >= 1) return
        E.wd++
        log(`L${id} ĐIẾC sau 2.5s → mở lượt mới`)
        E.base = full(); E.cur = ''; E.baseSegs = [...E.baseSegs, ...E.curSegs]; E.curSegs = []
        E.rec = null
        try { r.stop() } catch { /* bỏ qua */ }
        setTimeout(() => { if (E.want && !E.rec) begin() }, 350)
    }, 2500)
    try { r.start(); E.on = true; E.hint = ''; log(`L${id} start() ok`); emit(); return true }
    catch (err) { log(`L${id} start() NÉM LỖI ${err instanceof Error ? err.name + ': ' + err.message : err}`); E.rec = null; E.on = false; E.diag = `lượt ${E.sess}: không bật được (${err instanceof Error ? err.name : 'lỗi'})`; emit(); return false }
}
/** Gọi TRONG cú chạm: bảo đảm mic đang nghe, trả về mốc hiện tại trong dòng lời nói. */
function engineMark(): number {
    E.want = true
    if (E.idle) { clearTimeout(E.idle); E.idle = null }
    if (!E.rec) { E.quick = 0; begin() }
    log(`mốc: mic=${E.rec ? 'bật' : 'TẮT'} từ=${words(full()).length} đoạn=${E.baseSegs.length + E.curSegs.length}`)
    // iPhone dồn cả lời vào 1 đoạn và hay sửa lại chữ → mốc theo SỐ TỪ; máy khác mỗi câu 1 đoạn → mốc theo đoạn
    return IS_IOS ? words(full()).length : E.baseSegs.length + E.curSegs.length
}
function engineBetween(a: number, b: number | null): string {
    return IS_IOS
        ? words(full()).slice(a, b ?? undefined).join(' ')
        : [...E.baseSegs, ...E.curSegs].slice(a, b ?? undefined).map(x => x.trim()).filter(Boolean).join(' ')
}
/**
 * Nghỉ mic NGAY (giữ nguyên chữ đã nghe). Dùng khi sắp mở lại camera: iPhone đổi đường tiếng lúc camera bật,
 * lượt nghe đang chạy sẽ "điếc" mà không báo gì → tắt hẳn ở đây, cú chạm chụp kế tiếp mở lượt nghe mới.
 */
function engineRest() {
    log('nghỉ mic (sắp mở lại camera)')
    E.want = false
    const r = E.rec
    if (r) {
        E.base = full(); E.cur = ''; E.baseSegs = [...E.baseSegs, ...E.curSegs]; E.curSegs = []
        E.rec = null     // onend của lượt cũ sẽ bị bỏ qua, không tự bật lại
        try { r.stop() } catch { /* bỏ qua */ }
    }
    E.on = false; E.quick = 0; emit()
}
/** Bật mic nếu đang tắt (không đánh mốc) — gọi khi camera vừa mở lại xong sau "Chụp thêm". */
function engineWake() {
    log(`gọi mic dậy: mic=${E.rec ? 'bật' : 'TẮT'}`)
    E.want = true; E.wd = 0
    if (E.idle) { clearTimeout(E.idle); E.idle = null }
    if (!E.rec) { E.quick = 0; begin() }
}
/** Lượt nghe đang chạy mà chưa từng nhận được âm (không audiostart, không chữ) quá 1,2 giây = "điếc" (hay gặp sau khi quay lại từ màn Xem lại). */
function engineDeaf(): boolean { return !!E.rec && !E.audio && Date.now() - E.t0 > 1200 }
/** Bỏ lượt nghe hiện tại, mở lượt mới (giữ nguyên chữ đã nghe). Dùng khi lượt cũ điếc. */
function engineRefresh() {
    log('LÀM MỚI lượt nghe (lượt cũ không nhận âm)')
    E.want = true; E.quick = 0
    const r = E.rec
    if (r) {
        E.base = full(); E.cur = ''; E.baseSegs = [...E.baseSegs, ...E.curSegs]; E.curSegs = []
        E.rec = null
        try { r.stop() } catch { /* bỏ qua */ }
    }
    E.on = false; emit()
    setTimeout(() => { if (E.want && !E.rec) begin() }, 250)   // iPhone: mở ngay sau khi tắt hay vẫn điếc, chờ 1 nhịp
}
/** GIỮ ĐỂ NÓI: chụp lại dòng chữ lúc nhấn nút… */
function engineSnap(): string[] { return words(full()) }
/**
 * …và lấy phần chữ MỚI kể từ lúc nhấn. So theo các từ đầu còn giống nhau chứ không theo số từ:
 * iPhone hay sửa/rút gọn chữ cũ, đếm số từ thì chữ mới bị "nuốt" cho tới khi nói đủ dài → cảm giác chữ xuống chậm.
 */
function engineAfter(snap: string[]): string {
    const now = words(full())
    let k = 0
    while (k < snap.length && k < now.length && now[k] === snap[k]) k++
    return now.slice(k).join(' ')
}
function engineOff() { log('tắt mic (không ai dùng 20s)'); E.want = false; const r = E.rec; try { r?.stop() } catch { /* bỏ qua */ } if (!r) { E.on = false; emit() } }
function hold() { E.holders++; if (E.idle) { clearTimeout(E.idle); E.idle = null } }
function unhold() {
    E.holders = Math.max(0, E.holders - 1)
    if (E.holders === 0 && !E.idle) E.idle = setTimeout(() => { E.idle = null; if (E.holders === 0) engineOff() }, 20000)
}
function subscribe(f: () => void) { E.subs.add(f); return () => { E.subs.delete(f) } }
function takeActive(stop: (() => void) | null) { const prev = E.activeStop; E.activeStop = stop; if (prev && prev !== stop) prev() }
function dropActive(stop: () => void) { if (E.activeStop === stop) E.activeStop = null }
const snap = () => ({ on: E.on, hint: E.hint, diag: E.diag, text: full() })

/** NÚT NÓI: bấm → nói → ngừng 2,5 giây (hoặc bấm lại) là chữ được điền. Dùng chung lượt nghe của trang. */
export function useVoice(onFallback?: () => void) {
    const [on, setOn] = useState(false)
    const [interim, setInterim] = useState('')
    const [hint, setHint] = useState('')
    const st = useRef<{ from: number; cb: (t: string) => void; unsub: () => void; quiet: ReturnType<typeof setTimeout> | null; dead: ReturnType<typeof setTimeout> | null; stop: () => void } | null>(null)
    const fb = useRef(onFallback)
    useEffect(() => { fb.current = onFallback }, [onFallback])

    const finish = (failed?: string) => {
        const s = st.current
        if (!s) return
        st.current = null
        s.unsub(); if (s.quiet) clearTimeout(s.quiet); if (s.dead) clearTimeout(s.dead)
        dropActive(s.stop); unhold()
        const text = engineBetween(s.from, null).trim()
        log(`nút Nói xong: "${short(text)}"${failed && !text ? ' — THẤT BẠI: ' + failed : ''}`)
        setOn(false); setInterim('')
        if (text) s.cb(text)
        else if (failed) { setHint(failed); fb.current?.() }
    }
    const start = (onText: (t: string) => void) => {
        if (st.current) return
        if (!getCtor()) { setHint('Máy này chưa nói được trong app. ' + IOS_KEYBOARD_HINT); fb.current?.(); return }
        setHint('')
        hold()
        log('nút Nói bấm')
        const from = engineMark()
        if (!E.rec) { unhold(); setHint(E.hint || 'Không bật được micro. ' + IOS_KEYBOARD_HINT); fb.current?.(); return }
        const stop = () => finish()
        const s = { from, cb: onText, unsub: () => {}, quiet: null as ReturnType<typeof setTimeout> | null, dead: null as ReturnType<typeof setTimeout> | null, stop }
        s.unsub = subscribe(() => {
            if (st.current !== s) return
            const t = engineBetween(from, null).trim()
            setInterim(t)
            if (t) {
                if (s.dead) { clearTimeout(s.dead); s.dead = null }
                if (s.quiet) clearTimeout(s.quiet)
                s.quiet = setTimeout(() => finish(), 2500)   // ngừng nói 2,5 giây → tự chốt
            } else if (!E.on && !E.want) finish(E.hint || 'Mic đã tắt. ' + IOS_KEYBOARD_HINT)
        })
        // 8 giây không ra chữ nào → chuyển sang mic của bàn phím
        s.dead = setTimeout(() => { if (st.current === s) finish('Máy chưa nhận được giọng. ' + IOS_KEYBOARD_HINT) }, 8000)
        st.current = s
        takeActive(stop)
        setOn(true)
    }
    const stop = () => finish()
    useEffect(() => () => { const s = st.current; if (s) { st.current = null; s.unsub(); if (s.quiet) clearTimeout(s.quiet); if (s.dead) clearTimeout(s.dead); dropActive(s.stop); unhold() } }, [])
    return { on, interim, hint, start, stop }
}

/** MÁY ẢNH + XEM LẠI: giữ mic suốt, mỗi lần chụp/bấm Nói đánh mốc; chữ sau mốc thuộc ảnh đó. */
export function useDictation() {
    const [v, setV] = useState(snap)
    useEffect(() => { hold(); const un = subscribe(() => setV(snap())); return () => { un(); unhold() } }, [])
    const mark = () => { takeActive(null); return engineMark() }
    /** Chờ câu cuối được máy chốt (không tắt mic). */
    const finish = (): Promise<string> => new Promise(res => { setTimeout(() => res(full()), 700) })
    const cancel = () => { /* mic tự tắt sau 20 giây không ai dùng */ }
    return { text: v.text, on: v.on, hint: v.hint, diag: v.diag, mark, finish, cancel, between: engineBetween, rest: engineRest, wake: engineWake, deaf: engineDeaf, refresh: engineRefresh, snap: engineSnap, after: engineAfter }
}
