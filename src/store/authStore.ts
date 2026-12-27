import { cacheClear } from '../pages/congtruong/siteCache'
import { adminHeaders } from '../services/adminApi'
import { create } from 'zustand'
import { supabase } from '../services/supabase'
import type { Profile } from '../types'
import { generateFlatPermissions } from '../constants/permissions'

const PROFILE_CACHE = 'dqh_profile_cache'

interface AuthState {
    user: any | null
    profile: Profile | null
    loading: boolean
    systemPermissions: Record<string, any> | null
    checkSession: () => Promise<void>
    fetchPermissions: () => Promise<void>
    signOut: () => Promise<void>
    hasPermission: (role?: string, actionKey?: string) => boolean
}

/**
 * Mở app không chờ mạng: máy còn phiên đăng nhập (token Supabase) + hồ sơ đã lưu → vào thẳng màn hình,
 * checkSession vẫn chạy nền và sửa lại nếu phiên hết hạn / vai trò đổi. Dữ liệu vẫn do token thật bảo vệ.
 */
const warmStart = (): { user: any | null; profile: Profile | null } => {
    try {
        const profile = JSON.parse(localStorage.getItem(PROFILE_CACHE) || 'null') as Profile | null
        // Chỉ nhận phiên của đúng máy chủ đang dùng (đổi máy chủ thì phiên cũ không còn giá trị)
        let ref = ''
        try { ref = new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0] } catch { /* ignore */ }
        const key = ref ? `sb-${ref}-auth-token` : ''
        const sess = key ? JSON.parse(localStorage.getItem(key) || 'null') : null
        const user = sess?.user
        if (profile?.id && user?.id === profile.id && sess?.refresh_token) return { user, profile }
    } catch { /* ignore */ }
    return { user: null, profile: null }
}
const warm = warmStart()

export const useAuthStore = create<AuthState>((set, get) => ({
    user: warm.user,
    profile: warm.profile,
    loading: !warm.user,
    systemPermissions: null,

    fetchPermissions: async () => {
        try {
            const { data, error } = await supabase
                .from('system_settings')
                .select('value')
                .eq('id', 'permissions')
                .single()
            if (!error && data?.value) {
                set({ systemPermissions: data.value as Record<string, any> })
            }
        } catch (err) {
            console.error('Error fetching permissions:', err)
        }
    },

    checkSession: async () => {
        // Add timeout to prevent infinite hang with invalid Supabase URLs
        const timeout = new Promise<never>((_, reject) => 
            setTimeout(() => reject(new Error('Session check timed out')), 5000)
        );
        
        try {
            const sessionCheck = async () => {
                const { data: { session } } = await supabase.auth.getSession()
                if (session?.user) {
                    // Fetch custom profile data (staff_id, full_name, role) from profiles table
                    let { data: profileData, error: profileError } = await supabase
                        .from('profiles')
                        .select('*')
                        .eq('id', session.user.id)
                        .single()

                    // If profile doesn't exist (e.g. first time Google Login), auto-create one securely via Admin API
                    if (profileError && profileError.code === 'PGRST116') {
                        const newStaffId = `NV${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`
                        try {
                            const res = await fetch('/api/admin', {
                                method: 'POST',
                                headers: await adminHeaders(),
                                body: JSON.stringify({
                                    action: 'auto_provision_profile',
                                    payload: {
                                        id: session.user.id,
                                        email: session.user.email,
                                        full_name: session.user.user_metadata?.full_name || session.user.user_metadata?.name || session.user.email?.split('@')[0],
                                        role: 'Thiết kế',
                                        staff_id: newStaffId,
                                        position: 'Thiết kế mới'
                                    }
                                })
                            });
                            
                            if (!res.ok) {
                                let errMsg = res.statusText;
                                try {
                                    const errData = await res.json();
                                    errMsg = errData.error || res.statusText;
                                } catch (e) {}
                                throw new Error(errMsg);
                            }
                            
                            const responseData = await res.json();
                            if (responseData.success && responseData.profile) {
                                profileData = responseData.profile;
                                profileError = null;
                            } else {
                                throw new Error('Failed to create default profile API');
                            }
                        } catch (apiError) {
                            console.error("Auto-provision profile API failed:", apiError)
                            throw apiError;
                        }
                    } else if (profileError) {
                        throw profileError
                    }

                    try { localStorage.setItem(PROFILE_CACHE, JSON.stringify(profileData)) } catch { /* ignore */ }
                    set({ user: session.user, profile: profileData, loading: false })
                    // Fetch dynamic permissions after profile is loaded
                    await get().fetchPermissions()
                } else {
                    // Mất mạng mà token vừa hết hạn: Supabase trả "không có phiên" nhưng phiên vẫn còn trong máy (chỉ bị xoá khi
                    // đăng xuất hoặc máy chủ từ chối) → ở lại trong app, có mạng sẽ tự gia hạn.
                    const w = warmStart()
                    if (w.user) set({ ...w, loading: false })
                    else set({ user: null, profile: null, loading: false, systemPermissions: null })
                }
            };
            
            await Promise.race([sessionCheck(), timeout]);
        } catch (error) {
            console.error('Error fetching session:', error)
            // Mất mạng / mạng yếu ở công trường: phiên vẫn còn trong máy -> dùng hồ sơ đã lưu, KHÔNG đá ra trang đăng nhập.
            const w = warmStart()
            if (w.user) { set({ ...w, loading: false }); return }
            try {
                const cached = JSON.parse(localStorage.getItem(PROFILE_CACHE) || 'null')
                const local = await Promise.race([
                    supabase.auth.getSession(),
                    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000)),
                ])
                const u = local?.data?.session?.user
                if (u && cached?.id === u.id) { set({ user: u, profile: cached, loading: false }); return }
            } catch { /* không có phiên trong máy */ }
            set({ user: null, profile: null, loading: false, systemPermissions: null })
        }
    },

    signOut: async () => {
        try { localStorage.removeItem(PROFILE_CACHE) } catch { /* ignore */ }
        void cacheClear()
        await supabase.auth.signOut({ scope: 'local' })   // chỉ đăng xuất máy này — không đá các máy khác dùng chung tài khoản
        set({ user: null, profile: null, systemPermissions: null })
    },

    hasPermission: (role?: string, actionKey?: string) => {
        if (!role || !actionKey) return false;

        // Admins can do everything
        if (role === 'Admin') return true;

        const { systemPermissions } = get();
        const fallback = generateFlatPermissions();

        // Try DB permissions first — but they may use old role name keys.
        // If the role is not found in the DB entry (undefined), fall back to generated map.
        if (systemPermissions && Object.keys(systemPermissions).length > 0) {
            const dbResult = systemPermissions[actionKey]?.[role];
            if (dbResult !== undefined) return !!dbResult;
            // Role key missing in DB (old role names) → use generated fallback
        }

        return !!fallback[actionKey]?.[role];
    }
}))
