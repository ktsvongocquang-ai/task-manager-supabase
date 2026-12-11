import { useEffect, useState } from 'react'
import { BUILD, forceUpdate, latestBuild } from '../../services/appVersion'
import { SiteAssistant } from '../assistant/SiteAssistant'
import { Bot } from 'lucide-react'
import { isLeanSupervisor, navRole } from '../../utils/permissions'
import { WorkspaceSwitcher } from './WorkspaceSwitcher'
import { BottomTabBar } from './BottomTabBar'
import { Outlet, useNavigate } from 'react-router-dom'
import { LogOut, HardHat, KeyRound, RefreshCw, BookOpen, Send, Database } from 'lucide-react'
import { useAuthStore } from '../../store/authStore'
import { supabase } from '../../services/supabase'

/**
 * Layout gọn cho Quản lý thi công, Giám Sát, Khách hàng.
 * Không sidebar, không bottom bar, tối ưu mobile.
 */
/** Liên kết Telegram để nhận việc, nhắc nhật ký và để trợ lý AI nhận ra mình. */
const TelegramSetup = () => {
    const { profile } = useAuthStore()
    const [chatId, setChatId] = useState((profile as any)?.telegram_chat_id || '')
    const [saving, setSaving] = useState(false)
    const save = async () => {
        if (!profile?.id) return
        setSaving(true)
        const { error } = await supabase.from('profiles').update({ telegram_chat_id: chatId.trim() || null }).eq('id', profile.id)
        setSaving(false)
        if (error) alert('Lỗi: ' + error.message)
        else { alert('Đã lưu Telegram Chat ID'); useAuthStore.getState().checkSession?.() }
    }
    return (
        <div className="p-5 space-y-3">
            <ol className="text-xs text-slate-600 list-decimal pl-4 space-y-1">
                <li>Mở Telegram, nhắn bot của DQH chữ /start.</li>
                <li>Nhắn @userinfobot để lấy số Chat ID của mình.</li>
                <li>Dán số đó vào ô dưới rồi bấm Lưu.</li>
            </ol>
            <input value={chatId} onChange={e => setChatId(e.target.value)} inputMode="numeric" placeholder="VD: 123456789"
                className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200" />
            <button onClick={save} disabled={saving} className="w-full py-2.5 rounded-xl bg-[#7A1216] text-white text-sm font-semibold disabled:opacity-60">{saving ? 'Đang lưu…' : 'Lưu'}</button>
        </div>
    )
}

export const ConstructionOnlyLayout = () => {
    const [assistantOpen, setAssistantOpen] = useState(false)
    const { profile, signOut } = useAuthStore()
    const navigate = useNavigate()
    const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false)
    const [newPassword, setNewPassword] = useState('')
    const [isChangingPassword, setIsChangingPassword] = useState(false)
    const [isRefreshing, setIsRefreshing] = useState(false)
    const [isTelegramOpen, setIsTelegramOpen] = useState(false)
    const [isAvatarMenuOpen, setIsAvatarMenuOpen] = useState(false)

    const handleSignOut = async () => {
        await signOut()
        navigate('/login')
    }

    const handleChangePassword = async () => {
        if (!newPassword || newPassword.length < 6) {
            alert('Mật khẩu mới phải có ít nhất 6 ký tự.')
            return
        }
        setIsChangingPassword(true)
        try {
            const { error } = await supabase.auth.updateUser({ password: newPassword })
            if (error) {
                alert(`Lỗi: ${error.message}`)
            } else {
                alert('Đổi mật khẩu thành công!')
                setIsPasswordModalOpen(false)
                setNewPassword('')
            }
        } catch (err: any) {
            alert('Lỗi: ' + err.message)
        } finally {
            setIsChangingPassword(false)
        }
    }

    // Nút xoay tròn = làm mới + KIỂM TRA BẢN: có bản mới thì nạp luôn bản mới; đang là bản mới nhất thì báo số bản rồi tải lại dữ liệu.
    const [verNote, setVerNote] = useState('')
    const [outdated, setOutdated] = useState(false)
    useEffect(() => {
        const check = async () => { const l = await latestBuild(); if (l) setOutdated(l.id !== BUILD.id) }
        void check()
        const t = setInterval(() => { if (document.visibilityState === 'visible') void check() }, 60000)
        const onShow = () => { if (document.visibilityState === 'visible') void check() }
        document.addEventListener('visibilitychange', onShow)
        return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow) }
    }, [])
    const handleRefresh = async () => {
        if (isRefreshing) return
        setIsRefreshing(true)
        const l = await latestBuild()
        if (l && l.id !== BUILD.id) { setVerNote(`Có bản mới ${l.label} — đang cập nhật…`); void forceUpdate(); return }
        setVerNote(l ? `Bản ${BUILD.label} · mới nhất ✓` : `Bản ${BUILD.label} · mất sóng, chưa kiểm tra được bản mới`)
        setTimeout(() => window.location.reload(), l ? 1100 : 1800)
    }

    const getInitials = (name?: string) => {
        if (!name) return 'U'
        return name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase()
    }

    const getRoleBadgeColor = (role?: string) => {
        if (role === 'Quản lý thi công') return 'bg-blue-600 text-white'
        if (role === 'Giám Sát')        return 'bg-emerald-600 text-white'
        if (role === 'Khách hàng')      return 'bg-amber-500 text-white'
        return 'bg-slate-600 text-white'
    }

    return (
        <div className="min-h-screen bg-gradient-to-br from-slate-50 via-slate-100 to-indigo-50 flex flex-col font-inter">
            {/* ── Sticky Header ── */}
            <header className="sticky top-0 z-40 bg-white/90 backdrop-blur-md border-b border-slate-200/80 shadow-sm"
                    style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>
                <div className="flex items-center justify-between px-4 py-3 gap-3">
                    {/* Left: Giám sát / QL thi công → nút xổ thao tác nhanh; Khách hàng → logo */}
                    {profile?.role === 'Khách hàng' ? (
                        <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-8 h-8 bg-gradient-to-br from-[#7A1216] to-red-700 rounded-xl flex items-center justify-center shadow-md shrink-0">
                                <HardHat size={16} className="text-white" />
                            </div>
                            <div className="min-w-0">
                                <p className="text-sm font-bold text-[#7A1216] leading-none tracking-tight">DQH</p>
                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md mt-0.5 inline-block ${getRoleBadgeColor(profile?.role)}`}>{profile?.role}</span>
                            </div>
                        </div>
                    ) : (
                        <WorkspaceSwitcher role={navRole(profile)} className="min-w-0" />
                    )}

                    {/* Right: User + actions */}
                    <div className="flex items-center gap-2 shrink-0">
                        {/* Training Hub — giám sát ngoài không cần */}
                        {!isLeanSupervisor(profile) && <button
                            onClick={() => navigate('/training')}
                            className="w-9 h-9 flex items-center justify-center rounded-xl bg-purple-50 text-purple-600 hover:bg-purple-100 active:scale-95 transition-all"
                            title="Đào tạo & Thư viện"
                        >
                            <BookOpen size={16} />
                        </button>}

                        {/* Trợ lý: hỏi số liệu công trình */}
                        {profile?.role !== 'Khách hàng' && <button onClick={() => setAssistantOpen(true)} title="Trợ lý công trường" aria-label="Trợ lý công trường"
                            className="h-9 px-2.5 flex items-center gap-1.5 rounded-xl bg-teal-50 text-teal-700 hover:bg-teal-100 active:scale-95 transition-all text-[13px] font-bold">
                            <Bot size={16} />Trợ lý
                        </button>}

                        {/* Làm mới + kiểm tra bản. Chấm đỏ = máy này đang chạy bản cũ */}
                        <div className="relative">
                            <button onClick={handleRefresh} aria-label={outdated ? 'Có bản mới — chạm để cập nhật' : `Làm mới · bản ${BUILD.label}`} title={outdated ? 'Có bản mới — chạm để cập nhật' : `Làm mới · bản ${BUILD.label}`}
                                className={`w-9 h-9 flex items-center justify-center rounded-xl active:scale-95 transition-all ${outdated ? 'bg-amber-400 text-slate-900' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'} ${isRefreshing ? 'animate-spin' : ''}`}>
                                <RefreshCw size={16} />
                            </button>
                            {outdated && !isRefreshing && <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-rose-600 border-2 border-white" />}
                            {verNote && <div className="absolute right-0 top-11 z-50 whitespace-nowrap px-3 py-2 rounded-xl bg-slate-900 text-white text-[12px] font-semibold shadow-lg">{verNote}</div>}
                        </div>

                        {/* Avatar + dropdown (click-based, works on touchscreen) */}
                        <div className="relative">
                            <button
                                onClick={() => setIsAvatarMenuOpen(v => !v)}
                                className="flex items-center gap-2 pl-1 pr-2 py-1 rounded-xl hover:bg-slate-100 active:scale-95 transition-all"
                            >
                                <div className="w-8 h-8 bg-gradient-to-br from-indigo-500 to-blue-600 rounded-full flex items-center justify-center text-white text-xs font-bold shadow-sm">
                                    {getInitials(profile?.full_name)}
                                </div>
                                <span className="text-xs font-bold text-slate-700 max-w-[80px] truncate hidden sm:block">
                                    {profile?.full_name?.split(' ').slice(-1)[0] || 'User'}
                                </span>
                            </button>

                            {/* Dropdown — click to open, backdrop to close */}
                            {isAvatarMenuOpen && (
                                <>
                                    <div className="fixed inset-0 z-40" onClick={() => setIsAvatarMenuOpen(false)} />
                                    <div className="absolute right-0 top-full mt-1 w-48 bg-white rounded-2xl border border-slate-200 shadow-xl z-50 overflow-hidden">
                                        <div className="p-3 border-b border-slate-100">
                                            <p className="text-xs font-bold text-slate-800 truncate">{profile?.full_name}</p>
                                            <p className="text-[10px] text-slate-400 truncate">{profile?.email}</p>
                                        </div>
                                        <div className="p-1.5 space-y-0.5">
                                            <button
                                                onClick={() => { setIsPasswordModalOpen(true); setIsAvatarMenuOpen(false); }}
                                                className="w-full flex items-center gap-2 px-3 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 rounded-xl transition-colors"
                                            >
                                                <KeyRound size={14} className="text-slate-400" /> Đổi mật khẩu
                                            </button>
                                            <button
                                                onClick={() => { setIsTelegramOpen(true); setIsAvatarMenuOpen(false); }}
                                                className="w-full flex items-center gap-2 px-3 py-2.5 text-xs font-semibold text-slate-700 hover:bg-sky-50 rounded-xl transition-colors"
                                            >
                                                <Send size={14} className="text-sky-500" /> Telegram ID
                                            </button>
                                            <div className="border-t border-slate-100 mx-2 my-1" />
                                            <button
                                                onClick={() => { handleSignOut(); setIsAvatarMenuOpen(false); }}
                                                className="w-full flex items-center gap-2 px-3 py-2.5 text-xs font-bold text-red-600 hover:bg-red-50 rounded-xl transition-colors"
                                            >
                                                <LogOut size={14} /> Đăng xuất
                                            </button>
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                </div>
            </header>

            {/* ── Page Content ── */}
            {assistantOpen && <SiteAssistant onClose={() => setAssistantOpen(false)} />}
            <main
                className="flex-1 overflow-y-auto w-full pb-20 lg:pb-4"
            >
                <Outlet />
            </main>
            {profile?.role !== 'Khách hàng' && <BottomTabBar />}

            {/* ── Password Modal ── */}
            {isPasswordModalOpen && (
                <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[9999] flex items-center justify-center p-4">
                    <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden animate-in fade-in zoom-in duration-200">
                        <div className="px-5 py-4 border-b border-slate-200 flex justify-between items-center">
                            <h3 className="text-base font-bold text-slate-800">Đổi Mật Khẩu</h3>
                            <button onClick={() => setIsPasswordModalOpen(false)} className="p-1.5 hover:bg-slate-100 rounded-lg">
                                <LogOut size={16} className="text-slate-400 rotate-180" />
                            </button>
                        </div>
                        <div className="p-5">
                            <label className="block text-xs font-bold text-slate-600 mb-2">Mật khẩu mới (tối thiểu 6 ký tự)</label>
                            <input
                                type="password"
                                value={newPassword}
                                onChange={e => setNewPassword(e.target.value)}
                                onKeyDown={e => e.key === 'Enter' && handleChangePassword()}
                                className="w-full px-4 py-3 bg-white border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 mb-4"
                                placeholder="Nhập mật khẩu mới..."
                                autoFocus
                            />
                            <button
                                onClick={handleChangePassword}
                                disabled={isChangingPassword}
                                className="w-full py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-bold disabled:opacity-50 active:scale-[0.98] transition-all"
                            >
                                {isChangingPassword ? 'Đang cập nhật...' : 'Xác nhận'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Telegram / Zalo Bot Settings Modal */}
            {isTelegramOpen && (
                <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setIsTelegramOpen(false)} />
                    <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
                        <div className="p-5 border-b border-slate-100 flex justify-between items-center">
                            <div><h2 className="text-lg font-bold text-slate-800">📨 Cài đặt Telegram</h2><p className="text-xs text-slate-400 mt-0.5">Nhận thông báo task qua Telegram Bot</p></div>
                            <button onClick={() => setIsTelegramOpen(false)} className="p-2 hover:bg-slate-100 rounded-xl"><LogOut size={16} className="text-slate-400 rotate-180" /></button>
                        </div>
                        <TelegramSetup />
                    </div>
                </div>
            )}
        </div>
    )
}
