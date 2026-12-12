import { useState } from 'react'
import { authFetch } from '../../services/authFetch'
import { Check, Copy, ExternalLink, Loader2, RefreshCw, Sheet as SheetIcon, X } from 'lucide-react'
import { isSheetUrl } from './sheetLink'
import { supabase } from '../../services/supabase'

/**
 * KẾT NỐI GOOGLE SHEET TIẾN ĐỘ — Sheet là bản gốc (tên, ngày, % xong); app nhận về và ghi ngược số lỗi của từng hạng mục.
 * Người quản lý chép đoạn mã, dán vào Tiện ích mở rộng → Apps Script của Sheet, chạy 1 lần.
 */
export const SheetConnect = ({ projectId, linked, oldIds = [], onCleaned, onSynced, sheetUrl = '', onSaveLink }: { projectId: string; linked: number; /** link Sheet đang lưu */ sheetUrl?: string; onSaveLink?: (url: string) => Promise<void>; /** hạng mục cũ không có trong Sheet và không có lỗi */ oldIds?: string[]; onCleaned?: () => void; /** gọi sau khi bấm Đồng bộ xong để tải lại hạng mục */ onSynced?: () => void }) => {
    const [sure, setSure] = useState(false)
    const clean = async () => {
        if (!sure) { setSure(true); return }
        setBusy(true); setMsg('')
        const { error } = await supabase.from('construction_tasks').delete().in('id', oldIds)
        setBusy(false); setSure(false)
        if (error) { setMsg('Không xoá được: ' + error.message); return }
        setMsg(`Đã xoá ${oldIds.length} hạng mục cũ.`); onCleaned?.()
    }
    const [open, setOpen] = useState(false)
    const [link, setLink] = useState('')
    const [linkMsg, setLinkMsg] = useState('')
    const saveLink = async () => {
        const v = link.trim()
        if (v && !isSheetUrl(v)) { setLinkMsg('Link phải bắt đầu bằng https://docs.google.com/spreadsheets/d/…'); return }
        setBusy(true); setLinkMsg('')
        try { await onSaveLink?.(v); setLinkMsg(v ? 'Đã lưu. Nút "Mở Sheet" hiện cho cả đội.' : 'Đã gỡ link.'); setLink('') } catch (e) { setLinkMsg(e instanceof Error ? e.message : 'Không lưu được') }
        setBusy(false)
    }
    const [syncState, setSyncState] = useState<'' | 'run' | 'ok'>('')
    /** Nút Đồng bộ ngay: bảo Sheet chạy đồng bộ liền (cần bật 1 lần "Ứng dụng web" trong Apps Script), rồi tải lại hạng mục. */
    const syncNow = async () => {
        if (syncState === 'run') return
        setSyncState('run')
        try {
            const { data } = await supabase.auth.getSession()
            const res = await authFetch('/api/v1/sheet/ping', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token || ''}` }, body: JSON.stringify({ project: projectId }) })
            const j = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(j.error || 'Không gửi được lệnh')
            if (!j.ok) { setSyncState(''); void load(); setMsg(j.need === 'hook' ? 'Nút này cần bật 1 lần trên Sheet: làm bước 4 bên dưới, rồi chạy lại dqhSync.' : 'Sheet chưa trả lời' + (j.detail ? ` (${j.detail})` : '') + '. Kiểm tra đã làm đủ bước 4 chưa.'); return }
            onSynced?.(); onCleaned?.()
            setTimeout(() => { onSynced?.(); onCleaned?.() }, j.pending ? 6000 : 1500)
            setSyncState('ok'); setTimeout(() => setSyncState(''), 3000)
        } catch (e) { setSyncState(''); setMsg(e instanceof Error ? e.message : 'Lỗi'); setOpen(true) }
    }
    const [script, setScript] = useState('')
    const [busy, setBusy] = useState(false)
    const [msg, setMsg] = useState('')

    const load = async () => {
        setOpen(true); setBusy(true); setMsg('')
        try {
            const { data } = await supabase.auth.getSession()
            const res = await authFetch(`/api/v1/sheet/script?project=${projectId}`, { headers: { Authorization: `Bearer ${data.session?.access_token || ''}` } })
            const j = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(j.error || 'Không lấy được đoạn mã')
            setScript(j.script)
        } catch (e) { setMsg(e instanceof Error ? e.message : 'Lỗi') }
        setBusy(false)
    }
    const copy = async () => { try { await navigator.clipboard.writeText(script); setMsg('Đã chép. Dán vào Apps Script của Sheet.') } catch { setMsg('Không chép được — bôi đen đoạn mã rồi chép tay.') } }

    return (
        <>
            <button onClick={load} className="text-[12px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 rounded-full flex items-center gap-1.5 whitespace-nowrap">
                <SheetIcon className="w-4 h-4" />{linked ? `Theo Google Sheet · ${linked} hạng mục` : 'Kết nối Google Sheet'}
            </button>
            {(linked > 0 || sheetUrl) && <button onClick={syncNow} disabled={syncState === 'run'} className="px-3 min-h-[40px] rounded-xl bg-white border-2 border-emerald-700 text-emerald-800 text-[13px] font-bold flex items-center gap-1.5 active:scale-[0.98] disabled:opacity-70">
                {syncState === 'run' ? <Loader2 className="w-4 h-4 animate-spin" /> : syncState === 'ok' ? <Check className="w-4 h-4" /> : <RefreshCw className="w-4 h-4" />}{syncState === 'run' ? 'Đang đồng bộ…' : syncState === 'ok' ? 'Đã đồng bộ' : 'Đồng bộ Sheet'}
            </button>}
            {open && <div className="fixed inset-0 z-[80] bg-black/50 flex items-end sm:items-center justify-center" onClick={() => setOpen(false)}>
                <div className="bg-white w-full sm:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-4 space-y-3" onClick={e => e.stopPropagation()}>
                    <div className="flex items-center"><div className="flex-1 text-base font-bold text-slate-900">Tiến độ theo Google Sheet</div><button onClick={() => setOpen(false)} aria-label="Đóng" className="w-12 h-12 -mr-1 flex items-center justify-center rounded-full bg-slate-100 text-slate-700"><X className="w-6 h-6" /></button></div>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 space-y-2">
                        <div className="text-[13px] font-bold text-slate-900">Link mở Sheet (xem timeline / Gantt)</div>
                        {sheetUrl && <a href={sheetUrl} target="_blank" rel="noopener noreferrer" className="w-full py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold flex items-center justify-center gap-2"><ExternalLink className="w-4 h-4" />Mở Google Sheet</a>}
                        <div className="flex gap-2">
                            <input value={link} onChange={e => setLink(e.target.value)} inputMode="url" placeholder={sheetUrl ? 'Dán link khác để đổi' : 'Dán link Google Sheet vào đây'} className="flex-1 min-w-0 px-3 py-2.5 border border-slate-200 rounded-xl text-base sm:text-sm bg-white" />
                            <button onClick={saveLink} disabled={busy || (!link.trim() && !sheetUrl)} className="px-4 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-40">{link.trim() || !sheetUrl ? 'Lưu' : 'Gỡ'}</button>
                        </div>
                        {linkMsg && <p className="text-[12px] text-slate-700">{linkMsg}</p>}
                        {!sheetUrl && <p className="text-[12px] text-slate-500">Mở Sheet đúng trang Gantt, chép địa chỉ trên trình duyệt rồi dán vào. Sau khi dán đoạn mã bên dưới, Sheet cũng tự báo link về app.</p>}
                    </div>
                    <p className="text-sm text-slate-600">Sheet là bản gốc: sửa tên hạng mục, ngày, % xong trên Sheet. App tự nhận về và ghi lại vào Sheet số <b>lỗi mở · quá hạn · chờ kiểm</b> của từng hạng mục.</p>
                    <ol className="text-sm text-slate-700 list-decimal pl-5 space-y-1">
                        <li>Mở Sheet tiến độ của công trình này trên máy tính.</li>
                        <li><b>Tiện ích mở rộng → Apps Script</b>, xoá hết chữ có sẵn, dán đoạn mã bên dưới, bấm Lưu.</li>
                        <li>Chọn hàm <b>dqhSync</b>, bấm <b>Chạy</b>, cấp quyền khi Google hỏi.</li>
                        <li>Tải lại Sheet: menu <b>DQH</b> → <b>Bật tự đồng bộ</b> (5 phút/lần và ngay sau khi sửa Sheet).</li>
                        <li><b>Để nút "Đồng bộ Sheet" trong app chạy:</b> Apps Script → <b>Triển khai → Tùy chọn triển khai mới → Ứng dụng web</b>, <i>Thực thi bằng: Tôi</i>, <i>Ai có quyền truy cập: Bất kỳ ai</i> → Triển khai (cấp quyền nếu hỏi). Rồi chạy lại <b>dqhSync</b> 1 lần để Sheet báo địa chỉ về app.</li>
                    </ol>
                    <p className="text-[12px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">Đoạn mã chứa mã kết nối riêng của công trình này — không gửi cho người ngoài. App không tự xoá hạng mục nào; hạng mục không có trong Sheet được giữ nguyên.</p>
                    {busy ? <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>
                        : script && <>
                            <button onClick={copy} className="w-full py-3 rounded-xl bg-slate-900 text-white text-sm font-bold flex items-center justify-center gap-2"><Copy className="w-4 h-4" />Chép đoạn mã</button>
                            <textarea readOnly value={script} rows={6} className="w-full text-[11px] font-mono border border-slate-200 rounded-lg p-2 bg-slate-50" onFocus={e => e.currentTarget.select()} />
                        </>}
                    {linked > 0 && oldIds.length > 0 && <button onClick={clean} disabled={busy} className={`w-full py-2.5 rounded-xl text-sm font-semibold border ${sure ? 'bg-rose-600 border-rose-600 text-white' : 'border-rose-200 text-rose-700'}`}>{sure ? 'Bấm lần nữa để xoá hẳn' : `Xoá ${oldIds.length} hạng mục mẫu cũ không có trong Sheet`}</button>}
                    {msg && <p className="text-sm text-slate-700">{msg}</p>}
                </div>
            </div>}
        </>
    )
}
