import { useEffect, useState } from 'react'
import { authFetch } from '../../services/authFetch'
import { supabase } from '../../services/supabase'

/** /bao-cao-toi — báo cáo tối cho Admin: xem ngay trong app, bấm 1 nút để gửi về Zalo/Telegram của mình. */
export const CeoBrief = () => {
    const [text, setText] = useState('')
    const [err, setErr] = useState('')
    const [msg, setMsg] = useState('')
    const [busy, setBusy] = useState(false)

    const call = async (method: 'GET' | 'POST', all = false) => {
        const { data } = await supabase.auth.getSession()
        const r = await authFetch('/api/v1/report/ceo-brief' + (all ? '?all=1' : ''), { method, headers: { Authorization: `Bearer ${data.session?.access_token || ''}` }, cache: 'no-store' })
        const j = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(j.error || 'Không tải được báo cáo')
        return j as { text: string; gui?: { ok: boolean; kenh?: string; ly_do?: string; toi?: string[] } }
    }
    useEffect(() => { call('GET').then(j => setText(j.text)).catch(e => setErr(e.message)) }, [])

    const send = async () => {
        setBusy(true); setMsg('')
        try {
            const j = await call('POST', true)
            setText(j.text)
            setMsg(j.gui?.ok ? `Đã gửi qua Zalo cho ${(j.gui.toi || []).join(', ') || 'Admin'}.` : `Chưa gửi được: ${j.gui?.ly_do || 'không rõ lý do'}`)
        } catch (e) { setMsg(e instanceof Error ? e.message : 'Không gửi được') }
        setBusy(false)
    }
    const copy = async () => { try { await navigator.clipboard.writeText(text); setMsg('Đã chép.') } catch { setMsg('Máy này không chép được.') } }

    return (
        <div className="min-h-screen bg-slate-50">
            <div className="max-w-xl mx-auto px-3.5 py-4">
                <h1 className="text-lg font-bold text-slate-900">Báo cáo tối</h1>
                <p className="text-[13px] text-slate-500">Tự gửi lúc 18:30 mỗi ngày. Số liệu dưới đây là ngay lúc này.</p>
                {err ? <p className="mt-4 text-rose-700">{err}</p> : !text ? <p className="mt-4 text-slate-500">Đang tải…</p> : <>
                    <pre className="mt-3 whitespace-pre-wrap break-words bg-white border border-slate-200 rounded-2xl p-3.5 text-[14px] leading-relaxed text-slate-900 font-sans">{text}</pre>
                    <div className="mt-3 flex gap-2">
                        <button onClick={send} disabled={busy} className="flex-1 min-h-[48px] rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-40">{busy ? 'Đang gửi…' : 'Gửi Zalo cho Admin ngay'}</button>
                        <button onClick={copy} className="px-4 min-h-[48px] rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-800">Chép</button>
                    </div>
                    {msg && <p className="mt-2 text-sm text-slate-700">{msg}</p>}
                </>}
            </div>
        </div>
    )
}
