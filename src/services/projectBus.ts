import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from './supabase'

/**
 * BÁO NHAU "CÓ THAY ĐỔI" TỨC THÌ giữa các máy đang mở cùng công trình (kênh phát tin của máy chủ, không cần chỉnh cơ sở dữ liệu).
 * Máy nào vừa lưu xong thì phát 1 tin ngắn; máy khác nhận được thì tải lại dữ liệu. Tin không mang nội dung gì — chỉ là tiếng chuông.
 */
const topicOf = (projectIdOrPrefix: string) => 'dqh-proj-' + projectIdOrPrefix.slice(0, 8).toLowerCase()
let active: RealtimeChannel | null = null
let joined = false
let timer: ReturnType<typeof setTimeout> | null = null

export function listenProject(projectIdOrPrefix: string, onChange: () => void): () => void {
    if (!projectIdOrPrefix) return () => { /* không có gì để nghe */ }
    let t: ReturnType<typeof setTimeout> | null = null
    const ch = supabase.channel(topicOf(projectIdOrPrefix), { config: { broadcast: { self: false } } })
        .on('broadcast', { event: 'changed' }, () => { if (t) clearTimeout(t); t = setTimeout(onChange, 250) })   // gộp nhiều tin dồn dập thành 1 lần tải
        .subscribe(status => { if (active === ch) joined = status === 'SUBSCRIBED' })
    active = ch; joined = false
    return () => { if (t) clearTimeout(t); if (active === ch) { active = null; joined = false } void supabase.removeChannel(ch) }
}

/** Gọi sau khi máy này vừa lưu thành công. Gộp trong 0,4 giây để 1 thao tác ghi nhiều bảng chỉ phát 1 tin. */
export function announceChange() {
    if (!active || !joined || timer) return
    timer = setTimeout(() => {
        timer = null
        try { void active?.send({ type: 'broadcast', event: 'changed', payload: {} }) } catch { /* bỏ qua: còn cơ chế tự tải 20 giây */ }
    }, 400)
}

// supabase.ts bắn sự kiện này sau mỗi lần GHI thành công vào hạng mục / nhật ký (tránh import vòng)
if (typeof window !== 'undefined') window.addEventListener('dqh:wrote', announceChange)
