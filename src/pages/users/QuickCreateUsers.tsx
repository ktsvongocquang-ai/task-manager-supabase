import { useState } from 'react'
import { CheckCircle2, Loader2, X, XCircle } from 'lucide-react'
import { adminHeaders } from '../../services/adminApi'

/**
 * Tạo nhanh nhiều tài khoản không cần email: gõ tên từng người, chọn vai trò + công trình, đặt 1 mật khẩu chung.
 * Mỗi người đăng nhập bằng tên viết liền không dấu (Thắng → "thang") và mật khẩu đó.
 */
const ROLES = ['Giám Sát', 'Quản lý thi công', 'Quản lý thiết kế', 'Thiết kế', 'Sale', 'Marketing']
interface Result { name: string; ok: boolean; username?: string; error?: string }

export const QuickCreateUsers = ({ projects, onClose, onDone }: { projects: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) => {
    const [names, setNames] = useState('')
    const [role, setRole] = useState('Giám Sát')
    const [projectId, setProjectId] = useState('')
    const [password, setPassword] = useState('')
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState('')
    const [results, setResults] = useState<Result[] | null>(null)
    const list = names.split(/[,\n;]+/).map(x => x.trim()).filter(Boolean)

    const create = async () => {
        setBusy(true); setErr('')
        try {
            const r = await fetch('/api/admin', { method: 'POST', headers: await adminHeaders(), body: JSON.stringify({ action: 'quick_create_users', payload: { names: list, password, role, construction_project_id: projectId || null } }) })
            const j = await r.json().catch(() => ({}))
            if (!r.ok) setErr(j.error || 'Không tạo được tài khoản')
            else { setResults(j.users || []); onDone() }
        } catch { setErr('Mất kết nối. Thử lại.') }
        setBusy(false)
    }

    const field = 'mt-1 w-full px-3 min-h-[46px] rounded-xl border border-slate-200 bg-white text-base text-slate-900 outline-none focus:border-slate-400'
    return (
        <div className="fixed inset-0 z-[90] bg-black/40 flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
            <div role="dialog" aria-label="Tạo nhanh tài khoản" onClick={e => e.stopPropagation()} className="w-full sm:w-[440px] max-h-[92dvh] overflow-y-auto bg-white rounded-t-2xl sm:rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                    <p className="text-lg font-bold text-slate-900">Tạo nhanh tài khoản</p>
                    <button type="button" aria-label="Đóng" onClick={onClose} className="w-10 h-10 flex items-center justify-center text-slate-500"><X className="w-5 h-5" /></button>
                </div>

                {results ? <>
                    <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
                        {results.map(r => <div key={r.name} className="flex items-center gap-2 px-3 py-2.5 text-[14px]">
                            {r.ok ? <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600" /> : <XCircle className="w-5 h-5 shrink-0 text-rose-600" />}
                            <span className="flex-1 min-w-0 text-slate-900">{r.name}</span>
                            {r.ok ? <span className="font-mono font-bold text-slate-900">{r.username}</span> : <span className="text-[13px] text-rose-700 text-right">{r.error}</span>}
                        </div>)}
                    </div>
                    <p className="text-[13px] text-slate-600">Mỗi người mở app, gõ <b>tên đăng nhập</b> ở cột phải và mật khẩu anh vừa đặt. Họ đổi mật khẩu được trong mục Tài khoản.</p>
                    <button type="button" onClick={onClose} className="w-full min-h-[48px] rounded-xl bg-slate-900 text-white font-bold">Xong</button>
                </> : <>
                    <label className="block text-[13px] font-semibold text-slate-600">Tên từng người (cách nhau bằng dấu phẩy hoặc xuống dòng)
                        <textarea value={names} onChange={e => setNames(e.target.value)} rows={3} placeholder="Thắng, Toàn, Quang" className={field + ' py-2.5'} />
                    </label>
                    {list.length > 0 && <p className="-mt-1 text-[12px] text-slate-500">{list.length} tài khoản: {list.join(' · ')}</p>}
                    <div className="grid grid-cols-2 gap-2">
                        <label className="block text-[13px] font-semibold text-slate-600">Vai trò
                            <select value={role} onChange={e => setRole(e.target.value)} className={field}>{ROLES.map(r => <option key={r}>{r}</option>)}</select>
                        </label>
                        <label className="block text-[13px] font-semibold text-slate-600">Công trình
                            <select value={projectId} onChange={e => setProjectId(e.target.value)} className={field}><option value="">Tất cả</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                        </label>
                    </div>
                    <label className="block text-[13px] font-semibold text-slate-600">Mật khẩu chung (ít nhất 6 ký tự)
                        <input type="text" autoCapitalize="none" autoCorrect="off" value={password} onChange={e => setPassword(e.target.value)} placeholder="Tự đặt" className={field} />
                    </label>
                    {err && <p className="text-[13px] text-rose-700">{err}</p>}
                    <button type="button" disabled={busy || !list.length || password.length < 6} onClick={() => void create()} className="w-full min-h-[50px] rounded-xl bg-emerald-700 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-40">
                        {busy && <Loader2 className="w-5 h-5 animate-spin" />}Tạo {list.length || ''} tài khoản
                    </button>
                </>}
            </div>
        </div>
    )
}
