import { supabase } from './supabase'

/** Header cho /api/admin: máy chủ chỉ nhận yêu cầu của người đã đăng nhập (và kiểm tra quyền theo từng thao tác). */
export async function adminHeaders(): Promise<Record<string, string>> {
    const { data } = await supabase.auth.getSession()
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token || ''}` }
}
