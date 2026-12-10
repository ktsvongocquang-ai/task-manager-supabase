import { useEffect, useState } from 'react'
import { authFetch } from '../../services/authFetch'
import { supabase } from '../../services/supabase'

/** /bot-zalo — trạng thái bot Zalo chạy trên máy chủ công ty + mã QR để đăng nhập. Mã tự đổi khi hết hạn. */
interface St { alive: boolean; status?: string | null; qr?: string | null; logged_in?: boolean; account?: string | null; updated_at?: string }
export const ZaloBot = () => {
    const [st, setSt] = useState<St | null>(null)
    const [err, setErr] = useState('')
    useEffect(() => {
        let dead = false
        const load = async () => {
            try {
                const { data } = await supabase.auth.getSession()
                const r = await authFetch('/api/v1/bot/zalo-state', { headers: { Authorization: `Bearer ${data.session?.access_token || ''}` }, cache: 'no-store' })
                const j = await r.json().catch(() => ({}))
                if (!r.ok) throw new Error(j.error || 'Không tải được')
                if (!dead) { setSt(j); setErr('') }
            } catch (e) { if (!dead) setErr(e instanceof Error ? e.message : 'Không tải được') }
        }
        void load()
        const t = setInterval(load, 4000)
        return () => { dead = true; clearInterval(t) }
    }, [])
    const src = st?.qr ? (st.qr.startsWith('data:') ? st.qr : `data:image/png;base64,${st.qr}`) : ''
    return (
        <div className="min-h-screen bg-slate-50">
            <div className="max-w-md mx-auto px-4 py-5 text-center">
                <h1 className="text-lg font-bold text-slate-900">Bot Zalo DQH</h1>
                <p className="text-[13px] text-slate-500">Gửi nhắc việc và báo cáo tối. Chạy trên máy chủ của công ty.</p>
                {err ? <p className="mt-6 text-rose-700">{err}</p> : !st ? <p className="mt-6 text-slate-500">Đang tải…</p> : <>
                    <div className={`mt-4 inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-sm font-bold ${!st.alive ? 'bg-rose-100 text-rose-800' : st.logged_in ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>
                        <span className={`w-2 h-2 rounded-full ${!st.alive ? 'bg-rose-600' : st.logged_in ? 'bg-emerald-600' : 'bg-amber-500'}`} />
                        {!st.alive ? 'Bot không chạy' : st.logged_in ? 'Đang hoạt động' : 'Chưa đăng nhập Zalo'}
                    </div>
                    <p className="mt-2 text-sm text-slate-700">{st.status}{st.account && st.logged_in ? ` · ${st.account}` : ''}</p>
                    {st.alive && !st.logged_in && (src
                        ? <div className="mt-4 bg-white rounded-2xl border border-slate-200 p-4">
                            <img src={src} alt="Mã QR đăng nhập Zalo" className="mx-auto w-64 h-64 object-contain" />
                            <p className="mt-3 text-sm text-slate-700">Mở Zalo trên điện thoại <b>bằng tài khoản dùng làm bot</b> → quét mã này → bấm xác nhận.</p>
                            <p className="mt-1 text-[12px] text-slate-500">Mã tự đổi khi hết hạn, không cần tải lại trang.</p>
                        </div>
                        : <p className="mt-6 text-slate-500">Đang lấy mã QR…</p>)}
                    {!st.alive && <p className="mt-4 text-sm text-slate-600">Bot trên máy chủ đang tắt hoặc mất kết nối. Báo người quản trị máy chủ khởi động lại.</p>}
                </>}
            </div>
        </div>
    )
}
