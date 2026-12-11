import { useEffect, useRef, useState } from 'react'
import { authFetch } from '../../services/authFetch'
import { Bot, FileText, Loader2, Send, X } from 'lucide-react'
import { supabase } from '../../services/supabase'

/**
 * Trợ lý trong app: hỏi số liệu công trình bằng lệnh ngắn (không qua AI, trả ngay) hoặc câu tự do (AI đọc dữ liệu app).
 * Cùng bộ lệnh với bot Zalo: bc · trễ · tuần · lỗi · ảnh.
 */
interface Msg { me?: boolean; text: string; files?: { url: string; name?: string }[]; via?: string }

const QUICK: [string, string][] = [['Báo cáo hôm nay', 'bc'], ['Hạng mục trễ', 'trễ'], ['Mục tiêu tuần', 'tuần'], ['Lỗi đang mở', 'lỗi'], ['Ảnh hôm nay', 'ảnh']]
const isImage = (u: string) => /\.(jpe?g|png|webp)(\?|$)/i.test(u)

export const SiteAssistant = ({ onClose }: { onClose: () => void }) => {
    const [list, setList] = useState<Msg[]>([{ text: 'Chạm một ô bên dưới, hoặc gõ câu hỏi về công trình.' }])
    const [text, setText] = useState('')
    const [busy, setBusy] = useState(false)
    const end = useRef<HTMLDivElement>(null)
    useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [list, busy])

    const ask = async (q: string, shown?: string) => {
        const t = q.trim()
        if (!t || busy) return
        setText(''); setBusy(true)
        setList(l => [...l, { me: true, text: shown || t }])
        try {
            const { data } = await supabase.auth.getSession()
            const r = await authFetch('/api/v1/chat/ask', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token || ''}` },
                body: JSON.stringify({ text: t }),
            })
            const j = await r.json().catch(() => ({}))
            setList(l => [...l, r.ok ? { text: String(j.text || 'Không có nội dung.'), files: Array.isArray(j.files) ? j.files : [], via: j.via } : { text: 'Lỗi: ' + (j.error || r.status) }])
        } catch { setList(l => [...l, { text: 'Mất kết nối. Thử lại khi có mạng.' }]) }
        setBusy(false)
    }

    return (
        <div className="fixed inset-0 z-[90] flex flex-col justify-end sm:items-end sm:justify-end sm:p-4 bg-black/40" onClick={onClose}>
            <div role="dialog" aria-label="Trợ lý công trường" onClick={e => e.stopPropagation()}
                className="w-full sm:w-[420px] h-[88dvh] sm:h-[640px] bg-slate-50 rounded-t-2xl sm:rounded-2xl flex flex-col overflow-hidden shadow-2xl">
                <div className="flex items-center gap-2.5 px-4 py-3 bg-white border-b border-slate-200">
                    <span className="w-9 h-9 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center"><Bot className="w-5 h-5" /></span>
                    <div className="flex-1 min-w-0"><p className="text-[15px] font-bold text-slate-900 leading-tight">Trợ lý công trường</p><p className="text-[12px] text-slate-500">Số liệu lấy thẳng từ app</p></div>
                    <button type="button" aria-label="Đóng" onClick={onClose} className="w-12 h-12 flex items-center justify-center rounded-full bg-slate-100 text-slate-700 active:bg-slate-200"><X className="w-6 h-6" /></button>
                </div>

                <div className="flex-1 overflow-y-auto px-3 py-3 space-y-2">
                    {list.map((m, k) => (
                        <div key={k} className={`flex ${m.me ? 'justify-end' : 'justify-start'}`}>
                            <div className={`max-w-[88%] px-3 py-2 rounded-2xl text-[14px] leading-relaxed whitespace-pre-wrap break-words ${m.me ? 'bg-slate-900 text-white rounded-br-md' : 'bg-white border border-slate-200 text-slate-900 rounded-bl-md'}`}>
                                {m.text}
                                {!!m.files?.length && <div className="mt-2 grid grid-cols-3 gap-1.5">
                                    {m.files.map((f, i) => isImage(f.url)
                                        ? <a key={i} href={f.url} target="_blank" rel="noreferrer" className="block aspect-square rounded-lg overflow-hidden border border-slate-200"><img src={f.url} alt={f.name || 'Ảnh công trường'} loading="lazy" className="w-full h-full object-cover" /></a>
                                        : <a key={i} href={f.url} target="_blank" rel="noreferrer" className="col-span-3 flex items-center gap-2 px-3 min-h-[44px] rounded-lg border border-slate-200 bg-slate-50 text-[13px] font-semibold text-slate-800"><FileText className="w-4 h-4 shrink-0" /><span className="truncate">{f.name || 'Mở tệp'}</span></a>)}
                                </div>}
                            </div>
                        </div>
                    ))}
                    {busy && <div className="flex justify-start"><div className="px-3 py-2 rounded-2xl bg-white border border-slate-200 text-slate-500 text-[14px] flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Đang lấy số liệu…</div></div>}
                    <div ref={end} />
                </div>

                <div className="bg-white border-t border-slate-200 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                    <div className="flex gap-1.5 overflow-x-auto pb-2">
                        {QUICK.map(([label, cmd]) => <button key={cmd} type="button" disabled={busy} onClick={() => void ask(cmd, label)} className="shrink-0 px-3 min-h-[38px] rounded-full border border-slate-200 bg-white text-[13px] font-semibold text-slate-700 disabled:opacity-50">{label}</button>)}
                    </div>
                    <form onSubmit={e => { e.preventDefault(); void ask(text) }} className="flex items-center gap-2">
                        <input value={text} onChange={e => setText(e.target.value)} placeholder="Gõ câu hỏi, ví dụ: trễ trang" aria-label="Câu hỏi" className="flex-1 min-w-0 px-3.5 min-h-[46px] rounded-xl border border-slate-200 bg-white text-base text-slate-900 outline-none focus:border-slate-400" />
                        <button type="submit" disabled={busy || !text.trim()} aria-label="Gửi" className="w-12 h-[46px] rounded-xl bg-emerald-700 text-white flex items-center justify-center disabled:opacity-40"><Send className="w-5 h-5" /></button>
                    </form>
                </div>
            </div>
        </div>
    )
}
