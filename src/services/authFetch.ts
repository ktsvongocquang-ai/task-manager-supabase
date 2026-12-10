import { supabase } from './supabase'

/**
 * Gọi /api kèm phiên đăng nhập. Máy chủ báo 401 (phiên bị thu hồi vì tài khoản đăng xuất ở máy khác, hoặc mã hết hạn)
 * thì xin phiên mới rồi gọi lại 1 lần; vẫn không được thì báo rõ để người dùng đăng nhập lại.
 */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
    const call = async () => {
        const { data } = await supabase.auth.getSession()
        const headers = new Headers(init.headers || {})
        headers.set('Authorization', `Bearer ${data.session?.access_token || ''}`)
        return fetch(input, { ...init, headers })
    }
    let res = await call()
    if (res.status !== 401) return res
    const { data, error } = await supabase.auth.refreshSession()
    if (!error && data.session) { res = await call(); if (res.status !== 401) return res }
    return new Response(JSON.stringify({ error: 'Phiên đăng nhập đã hết hạn — bấm Đăng xuất rồi đăng nhập lại.' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
}
