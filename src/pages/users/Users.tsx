import { QuickCreateUsers } from './QuickCreateUsers'
import { adminHeaders } from '../../services/adminApi'
import { useEffect, useState } from 'react'
import { supabase } from '../../services/supabase'
import { useAuthStore } from '../../store/authStore'
import { type Profile } from '../../types'
import { Search, UserPlus, ShieldCheck, ChevronDown } from 'lucide-react'
import { PermissionMatrix } from './PermissionMatrix'
import { UserGrid } from './UserGrid'
import { AddEditUserModal } from './AddEditUserModal'

export const Users = () => {
    const { profile: _profile } = useAuthStore()
    const [profiles, setProfiles] = useState<Profile[]>([])
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const [showModal, setShowModal] = useState(false)
    const [editingProfile, setEditingProfile] = useState<Profile | null>(null)
    const [form, setForm] = useState({
        staff_id: '', full_name: '', email: '', position: '', role: 'Thiết kế', password: '',
        construction_project_id: '' as string | null
    })
    const [constructionProjects, setConstructionProjects] = useState<{ id: string; name: string; owner_name?: string | null }[]>([])

    const [search, setSearch] = useState('')
    const [showMatrix, setShowMatrix] = useState(false)
    const [quickOpen, setQuickOpen] = useState(false)

    useEffect(() => {
        fetchProfiles()
        fetchConstructionProjects()
    }, [])

    const fetchConstructionProjects = async () => {
        const { data } = await supabase
            .from('construction_projects')
            .select('id, name, owner_name')
            .order('name')
        if (data) setConstructionProjects(data)
    }

    const filteredProfiles = profiles.filter(p =>
        (p.full_name || '').toLowerCase().includes(search.toLowerCase()) ||
        (p.email || '').toLowerCase().includes(search.toLowerCase()) ||
        (p.staff_id || '').toLowerCase().includes(search.toLowerCase())
    )

    const fetchProfiles = async () => {
        try {
            setLoading(true)
            const { data } = await supabase.from('profiles').select('*').order('created_at', { ascending: true })
            if (data) setProfiles(data as Profile[])
        } catch (err) {
            console.error(err)
        } finally {
            setLoading(false)
        }
    }

    const openAddModal = () => {
        setEditingProfile(null)
        const maxNum = profiles.reduce((max, p) => {
            const match = p.staff_id?.match(/NV(\d+)/);
            return match ? Math.max(max, parseInt(match[1])) : max;
        }, 0);
        const nextId = `NV${String(maxNum + 1).padStart(3, '0')}`
        setForm({ staff_id: nextId, full_name: '', email: '', position: '', role: 'Thiết kế', password: '', construction_project_id: null })
        setShowModal(true)
    }

    const openEditModal = (p: Profile) => {
        setEditingProfile(p)
        setForm({
            staff_id: p.staff_id, full_name: p.full_name, email: p.email,
            position: p.position || '', role: p.role, password: '',
            construction_project_id: (p as any).construction_project_id || null,
            zalo_user_id: p.zalo_user_id || ''
        })
        setShowModal(true)
    }

    const handleSave = async () => {
        setSaving(true)
        try {
            if (editingProfile) {
                // 1. Update profiles table (including email)
                const { error: profileError } = await supabase.from('profiles').update({
                    full_name: form.full_name, position: form.position, role: form.role, email: form.email,
                    construction_project_id: form.construction_project_id || null,
                    zalo_user_id: form.zalo_user_id || null
                }).eq('id', editingProfile.id)

                if (profileError) {
                    console.error('Update profile error:', profileError)
                    alert(`Lỗi cập nhật danh bạ: ${profileError.message}`)
                    return
                }

                // 2. Update Supabase Auth Email if it changed
                if (form.email && form.email !== editingProfile.email) {
                    try {
                        const res = await fetch(`/api/admin`, {
                            method: 'POST',
                            headers: await adminHeaders(),
                            body: JSON.stringify({
                                action: 'update_email',
                                payload: {
                                    userId: editingProfile.id,
                                    newEmail: form.email
                                }
                            })
                        });
                        if (!res.ok) {
                            const resText = await res.text();
                            let errMsg = res.statusText;
                            try {
                                const errData = JSON.parse(resText);
                                errMsg = errData.error || res.statusText;
                            } catch (e) {}
                            throw new Error(errMsg);
                        }
                    } catch (emailError: any) {
                        console.error('Update email error:', emailError)
                        alert(`Lỗi khi cập nhật Email đăng nhập: ${emailError.message}`)
                        return
                    }
                }

                // 3. Update Supabase Auth Password if provided
                if (form.password) {
                    try {
                        const res = await fetch(`/api/admin`, {
                            method: 'POST',
                            headers: await adminHeaders(),
                            body: JSON.stringify({
                                action: 'update_password',
                                payload: {
                                    userId: editingProfile.id,
                                    newPassword: form.password
                                }
                            })
                        });
                        if (!res.ok) {
                            const resText = await res.text();
                            let errMsg = res.statusText;
                            try {
                                const errData = JSON.parse(resText);
                                errMsg = errData.error || res.statusText;
                            } catch (e) {}
                            throw new Error(errMsg);
                        }
                    } catch (passwordError: any) {
                        console.error('Update password error:', passwordError)
                        alert(`Lỗi cập nhật mật khẩu: ${passwordError.message}`)
                        return
                    }
                }
            } else {
                if (!form.full_name || !form.email || !form.password) {
                    alert('Vui lòng nhập đầy đủ họ tên, email và mật khẩu.')
                    return
                }

                // Email validation
                const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                if (!emailRegex.test(form.email)) {
                    alert('Email không hợp lệ (vui lòng kiểm tra lại định dạng, VD: ten@congty.com).')
                    return
                }

                let newUserId = '';
                try {
                    const res = await fetch(`/api/admin`, {
                        method: 'POST',
                        headers: await adminHeaders(),
                        body: JSON.stringify({
                            action: 'create_user',
                            payload: {
                                email: form.email,
                                password: form.password,
                                full_name: form.full_name
                            }
                        })
                    });
                    
                    const resText = await res.text();
                    let data: any = {};
                    try {
                         data = JSON.parse(resText);
                    } catch (e) {
                         // Ignore JSON parse error
                    }

                    if (!res.ok) {
                        throw new Error(data.error || res.statusText || 'Vercel API error (bạn đang chạy dev mode?)');
                    }
                    
                    newUserId = data.user?.id;
                } catch (authError: any) {
                    console.error('Sign up error:', authError)
                    alert(`Lỗi tạo tài khoản: ${authError.message}`)
                    return
                }

                if (!newUserId) {
                    alert('Không thể lấy ID người dùng mới.')
                    return
                }

                const { error } = await supabase.from('profiles').insert({
                    id: newUserId,
                    staff_id: form.staff_id,
                    full_name: form.full_name,
                    email: form.email,
                    position: form.position || null,
                    role: form.role,
                    construction_project_id: form.construction_project_id || null,
                    zalo_user_id: form.zalo_user_id || null
                })
                if (error) {
                    console.error('Insert profile error:', error)
                    alert(`Lỗi thêm nhân viên vào danh bạ: ${error.message}`)
                    return
                }
            }
            setShowModal(false)
            fetchProfiles()
        } catch (err) {
            console.error(err)
            alert('Lỗi hệ thống khi lưu thông tin nhân viên.')
        } finally {
            setSaving(false)
        }
    }

    const handleDelete = async (id: string) => {
        if (!confirm('Bạn có chắc muốn xóa người dùng này?')) return
        // WARNING: This only deletes the profile, not the auth user.
        // TODO: Add server-side function to delete auth user via supabase.auth.admin.deleteUser()
        const { error: deleteError } = await supabase.from('profiles').delete().eq('id', id)
        if (deleteError) { alert('Lỗi xóa: ' + deleteError.message); return; }
        fetchProfiles()
    }

    if (loading) return <div className="flex justify-center p-12"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div></div>

    return (
        <div className="space-y-4 max-w-[1450px] mx-auto pb-20 md:pb-10 px-0">
            {/* Header Actions */}
            <div className="flex flex-col sm:flex-row justify-between items-center gap-3">
                <div className="relative w-full sm:w-96">
                    <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                    <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Tìm kiếm nhân viên..."
                        className="w-full bg-white border border-border-main pl-10 pr-4 py-2.5 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all shadow-sm"
                    />
                </div>
                {_profile?.role === 'Admin' && (
                    <button onClick={() => setQuickOpen(true)} className="w-full sm:w-auto bg-emerald-700 hover:bg-emerald-800 text-white px-5 py-2.5 rounded-lg text-sm font-bold shadow-sm flex items-center justify-center gap-2">
                        <UserPlus size={18} />Tạo nhanh (không cần email)
                    </button>
                )}
                {_profile?.role === 'Admin' && (
                    <button
                        onClick={openAddModal}
                        className="w-full sm:w-auto bg-primary hover:bg-blue-700 text-white px-6 py-2.5 rounded-lg text-sm font-medium shadow-sm transition-all flex items-center justify-center gap-2"
                    >
                        <UserPlus size={18} />
                        Thêm nhân viên
                    </button>
                )}
            </div>

            {/* Grid FIRST on mobile */}
            <UserGrid
                profiles={filteredProfiles}
                currentUserRole={_profile?.role}
                onEdit={openEditModal}
                onDelete={handleDelete}
            />

            {/* Matrix — collapsible, only for Admin */}
            {_profile?.role === 'Admin' && (
                <div className="rounded-xl border border-border-main shadow-sm">
                    <button
                        onClick={() => setShowMatrix(v => !v)}
                        className="w-full flex items-center justify-between px-4 py-3 bg-gray-50 hover:bg-gray-100 transition-colors rounded-xl"
                    >
                        <div className="flex items-center gap-2 text-sm font-semibold text-gray-700">
                            <ShieldCheck size={16} className="text-primary" />
                            Bảng Phân Quyền
                        </div>
                        <ChevronDown size={16} className={`text-gray-400 transition-transform duration-200 ${showMatrix ? 'rotate-180' : ''}`} />
                    </button>
                    {showMatrix && <PermissionMatrix />}
                </div>
            )}

            {/* Modal */}
            {quickOpen && <QuickCreateUsers projects={constructionProjects} onClose={() => setQuickOpen(false)} onDone={fetchProfiles} />}
            {showModal && (
                <AddEditUserModal
                    isEditing={!!editingProfile}
                    form={form}
                    setForm={setForm}
                    onClose={() => setShowModal(false)}
                    onSave={handleSave}
                    saving={saving}
                    constructionProjects={constructionProjects}
                />
            )}
        </div>
    )
}
