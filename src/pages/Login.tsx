import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../services/supabase'
import { useAuthStore } from '../store/authStore'

export const Login = () => {
    const [email, setEmail] = useState('')
    const [password, setPassword] = useState('')
    const [loading, setLoading] = useState(false)
    const [errorMsg, setErrorMsg] = useState('')
    const navigate = useNavigate()

    const { checkSession, user } = useAuthStore()

    // If user is already logged in (e.g. from a previous session check), redirect them
    useEffect(() => {
        if (user) {
            navigate('/dashboard', { replace: true })
        }
    }, [user, navigate])

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault()
        setLoading(true)
        setErrorMsg('')

        // Tài khoản tạo nhanh không có email: gõ tên đăng nhập (vd "thang") → đổi thành email nội bộ.
        const raw = email.trim()
        const loginEmail = raw.includes('@') ? raw : raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/[^a-z0-9]+/g, '') + '@sdqh.local'
        const { error } = await supabase.auth.signInWithPassword({
            email: loginEmail,
            password,
        })

        if (error) {
            if (error.message.includes('Invalid login credentials')) {
                setErrorMsg('Sai tên đăng nhập/email hoặc mật khẩu. Vui lòng thử lại.')
            } else {
                setErrorMsg(error.message)
            }
            setLoading(false)
        } else {
            // Wait for global auth state to sync with Supabase session BEFORE routing
            await checkSession()
            navigate('/dashboard', { replace: true })
        }
    }

    const handleGoogleLogin = async () => {
        setLoading(true);
        setErrorMsg('');
        
        const { error } = await supabase.auth.signInWithOAuth({
            provider: 'google',
            options: {
                redirectTo: `${window.location.origin}/dashboard`,
                queryParams: {
                    access_type: 'offline',
                    prompt: 'consent',
                }
            }
        });

        if (error) {
            setErrorMsg(error.message);
            setLoading(false);
        }
        // If successful, Supabase handles the OAuth redirection away from this page.
    };

    return (
        <div className="min-h-screen bg-gradient-to-br from-rose-50 to-red-100 flex items-center justify-center p-4">
            <div className="bg-white/80 backdrop-blur-md p-8 rounded-2xl shadow-xl w-full max-w-md border border-white/50">
                <div className="text-center mb-10">
                    <img src="/dqh-logo.svg" alt="DQH Architects" width="240" height="120" className="h-28 mx-auto mb-6 object-contain" />
                    <p className="text-slate-500 text-base font-medium">Hệ thống Quản lý Giao việc Nội bộ</p>
                </div>

                <form onSubmit={handleLogin} className="space-y-5">
                    <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Email hoặc tên đăng nhập</label>
                        <input
                            type="text" autoCapitalize="none" autoCorrect="off"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            className="w-full rounded-lg border-slate-300 bg-white/50 px-4 py-2.5 text-sm focus:border-[#7A1216] focus:ring-2 focus:ring-red-200 outline-none transition-all shadow-sm"
                            placeholder="Email hoặc tên đăng nhập (vd: thang)"
                            required
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Mật khẩu</label>
                        <input
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="w-full rounded-lg border-slate-300 bg-white/50 px-4 py-2.5 text-sm focus:border-[#7A1216] focus:ring-2 focus:ring-red-200 outline-none transition-all shadow-sm"
                            placeholder="••••••••"
                            required
                        />
                    </div>

                    {errorMsg && (
                        <div className="bg-red-50 text-red-600 text-sm p-3 rounded-lg border border-red-100">
                            {errorMsg}
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={loading}
                        className="w-full flex justify-center py-3 px-4 border border-transparent rounded-lg shadow-sm text-sm font-semibold text-white bg-[#7A1216] hover:bg-[#5C0E11] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#7A1216] disabled:opacity-50 transition-colors"
                    >
                        {loading ? 'Đang xử lý...' : 'Đăng nhập vào hệ thống'}
                    </button>
                    
                    <div className="mt-6">
                        <div className="relative">
                            <div className="absolute inset-0 flex items-center">
                                <div className="w-full border-t border-gray-300"></div>
                            </div>
                            <div className="relative flex justify-center text-sm">
                                <span className="px-2 bg-white/80 text-gray-500">Hoặc tiếp tục với</span>
                            </div>
                        </div>

                        <div className="mt-6">
                            <button
                                type="button"
                                onClick={handleGoogleLogin}
                                disabled={loading}
                                className="w-full flex justify-center items-center gap-3 py-2.5 px-4 border border-gray-300 rounded-lg shadow-sm bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50 transition-colors"
                            >
                                <svg className="h-5 w-5" viewBox="0 0 24 24">
                                    <path
                                        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                                        fill="#4285F4"
                                    />
                                    <path
                                        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                                        fill="#34A853"
                                    />
                                    <path
                                        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                                        fill="#FBBC05"
                                    />
                                    <path
                                        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                                        fill="#EA4335"
                                    />
                                    <path d="M1 1h22v22H1z" fill="none" />
                                </svg>
                                Đăng nhập bằng Google
                            </button>
                        </div>
                    </div>
                </form>
            </div>
        </div>
    )
}
