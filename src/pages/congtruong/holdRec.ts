import { supabase } from '../../services/supabase'
import { micLogNote } from './useVoice'

/**
 * GIỮ NÚT MIC → THU ÂM → gửi máy chủ chuyển thành chữ. Không dùng "nhận dạng giọng nói" của Safari
 * (trên iPhone hay bật mà không nghe, nhất là khi camera đang chạy).
 */
let mic: MediaStream | null = null

export const recSupported = () => typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

const micLive = () => !!mic && mic.getAudioTracks().some(t => t.readyState === 'live')

/** Xin mic 1 lần (gọi trong cú chạm để iPhone cho phép). Giữ luồng mic mở cho các lần giữ nút sau. */
export async function prepMic(): Promise<boolean> {
    if (micLive()) return true
    try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
        micLogNote('mic thu âm: đã xin được')
        return true
    } catch (e) {
        micLogNote(`mic thu âm: KHÔNG xin được ${e instanceof Error ? e.name : e}`)
        return false
    }
}

let active = 0
let idle: ReturnType<typeof setTimeout> | null = null
/** Tắt mic sau 20 giây không ai thu âm (giữ mở một lúc để lần nói kế không phải xin lại). */
export function releaseMicSoon() {
    if (idle) clearTimeout(idle)
    idle = setTimeout(() => { idle = null; if (active <= 0) releaseMic() }, 20000)
}
export function releaseMic() { mic?.getTracks().forEach(t => t.stop()); mic = null }

const pickMime = () => ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'].find(t => { try { return MediaRecorder.isTypeSupported(t) } catch { return false } }) || ''

export type Recording = { stop: () => Promise<Blob>; t0: number }

export function startRec(): Recording | null {
    if (!micLive() || !mic) return null
    try {
        const mime = pickMime()
        const rec = new MediaRecorder(mic, mime ? { mimeType: mime } : undefined)
        const chunks: Blob[] = []
        rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data) }
        const done = new Promise<Blob>(res => { rec.onstop = () => res(new Blob(chunks, { type: rec.mimeType || mime || 'audio/mp4' })) })
        rec.start(); active++; if (idle) { clearTimeout(idle); idle = null }
        void done.then(() => { active-- })
        micLogNote(`thu âm bắt đầu (${rec.mimeType || mime || '?'})`)
        return { t0: Date.now(), stop: () => { try { if (rec.state !== 'inactive') rec.stop() } catch { /* bỏ qua */ } return done } }
    } catch (e) {
        micLogNote(`thu âm LỖI ${e instanceof Error ? e.name + ': ' + e.message : e}`)
        return null
    }
}

const toBase64 = (b: Blob) => new Promise<string>((res, rej) => {
    const fr = new FileReader()
    fr.onload = () => res(String(fr.result).split(',')[1] || '')
    fr.onerror = () => rej(fr.error)
    fr.readAsDataURL(b)
})

export async function transcribeBlob(blob: Blob, ms: number): Promise<{ text?: string; error?: string }> {
    micLogNote(`thu âm xong ${(ms / 1000).toFixed(1)}s, ${Math.round(blob.size / 1024)}KB`)
    if (ms < 500 || blob.size < 1500) return { error: 'Giữ nút lâu hơn một chút rồi hãy nói' }
    try {
        const { data } = await supabase.auth.getSession()
        const token = data.session?.access_token
        if (!token) return { error: 'Cần đăng nhập lại' }
        const audio = await toBase64(blob)
        const r = await fetch('/api/v1/stt', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ audio, mime: blob.type || 'audio/mp4' }) })
        const j = await r.json().catch(() => ({})) as { text?: string; error?: string }
        if (!r.ok) { micLogNote(`chuyển chữ LỖI ${r.status} ${j.error || ''}`); return { error: j.error || 'Chuyển chữ lỗi, thử lại' } }
        micLogNote(`chuyển chữ OK: "${(j.text || '').slice(0, 60)}"`)
        return j.text?.trim() ? { text: j.text.trim() } : { error: 'Không nghe rõ — nói to hơn rồi thử lại' }
    } catch (e) {
        micLogNote(`chuyển chữ NGOẠI LỆ ${e instanceof Error ? e.message : e}`)
        return { error: 'Mất mạng hoặc lỗi gửi — thử lại' }
    }
}
