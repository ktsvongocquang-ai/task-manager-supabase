import { useState } from 'react'
import { Loader2, Pencil, Plus, Trash2, X } from 'lucide-react'
import { supabase } from '../../services/supabase'
import type { SupabaseTask } from '../../hooks/useSiteData'
import { DEFAULT_TEAMS, fold, todayLocal } from './hangMucLogic'
import { addTeam, removeTeam, renameTeam, useProjectTeams } from './projectTeams'

/**
 * THIẾT LẬP CÔNG TRÌNH (quản lý): 1) các đội thi công làm ở công trình này  2) thêm hạng mục bằng tay.
 * Đội khai ở đây là danh sách chọn ở mọi chỗ: chụp lỗi, sửa lỗi, báo cáo, hạng mục.
 */
const field = 'w-full px-3 min-h-[46px] rounded-xl border border-slate-200 bg-white text-base text-slate-900 outline-none focus:border-slate-400'
const chip = 'px-3 min-h-[36px] rounded-full text-[13px] border '

export const ProjectSetup = ({ projectId, projectName, tasks, initial = 'teams', onClose, onChanged }: {
    projectId: string; projectName: string; tasks: SupabaseTask[]; initial?: 'teams' | 'task'; onClose: () => void; onChanged: () => void
}) => {
    const { all, teams } = useProjectTeams(projectId)
    const [tab, setTab] = useState<'teams' | 'task'>(initial)
    const [busy, setBusy] = useState('')
    const [msg, setMsg] = useState('')

    // ── Đội ──
    const [name, setName] = useState(''); const [trade, setTrade] = useState(''); const [phone, setPhone] = useState('')
    const mineNames = new Set(teams.map(t => fold(t.name)))
    // Sửa tên / nghề của 1 đội ngay trong danh sách
    const [edit, setEdit] = useState<{ id: string; name: string; trade: string } | null>(null)
    const saveEdit = async () => {
        const t = teams.find(x => x.id === edit?.id)
        if (!t || !edit) return
        setBusy('team'); setMsg('')
        const e = await renameTeam(projectId, t, edit.name, edit.trade, tasks as never)
        setBusy('')
        if (e) { setMsg(e); return }
        setEdit(null); setMsg(`Đã đổi tên đội thành "${edit.name.trim()}".`); onChanged()
    }
    // Gợi ý 1 chạm: đội đã gán cho hạng mục / đã ghi lỗi ở công trình này, đội trong danh bạ, rồi tới tên tổ quen thuộc
    const used = tasks.flatMap(t => [t.subcontractor, ...((Array.isArray(t.issues) ? t.issues : []) as { team?: string | null }[]).map(i => i.team)])
    const suggest = [...new Map([...used, ...all.map(t => t.name), ...DEFAULT_TEAMS].map(v => String(v || '').trim()).filter(Boolean).map(v => [fold(v), v])).values()]
        .filter(v => !mineNames.has(fold(v)) && (!name.trim() || fold(v).includes(fold(name)))).slice(0, 10)
    const add = async (n: string, tr = '', ph = '') => {
        setBusy('team'); setMsg('')
        const err = await addTeam(projectId, n, tr, ph)
        setBusy('')
        if (err) setMsg('Không thêm được đội: ' + err)
        else { setName(''); setTrade(''); setPhone('') }
    }

    // ── Hạng mục ──
    const today = todayLocal()
    const [tName, setTName] = useState(''); const [tTeam, setTTeam] = useState(''); const [tGroup, setTGroup] = useState('')
    const [start, setStart] = useState(today); const [end, setEnd] = useState(today)
    const groups = [...new Set(tasks.map(t => (t.category || '').trim()).filter(Boolean))].slice(0, 8)
    const dup = !!tName.trim() && tasks.some(t => fold(t.name) === fold(tName.trim()))
    const addTask = async () => {
        if (!tName.trim() || end < start) return
        setBusy('task'); setMsg('')
        const days = Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1)
        const { error } = await supabase.from('construction_tasks').insert({
            project_id: projectId, name: tName.trim().replace(/\s+/g, ' '), category: tGroup.trim() || 'Khác', subcontractor: tTeam || null,
            status: 'TODO', progress: 0, budget: 0, spent: 0, days, start_date: start, end_date: end,
            checklist: [], dependencies: [], issues: [], tags: ['app'], approved: false,
        })
        setBusy('')
        if (error) { setMsg('Không thêm được hạng mục: ' + error.message); return }
        setMsg(`Đã thêm hạng mục "${tName.trim()}".`); setTName(''); onChanged()
    }

    return (
        <div className="fixed inset-0 z-[90] bg-black/40 flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
            <div role="dialog" aria-label="Thiết lập công trình" onClick={e => e.stopPropagation()} className="w-full sm:w-[460px] h-[90dvh] sm:h-auto sm:max-h-[88dvh] bg-slate-50 rounded-t-2xl sm:rounded-2xl flex flex-col overflow-hidden">
                <div className="flex items-center gap-2 px-4 py-3 bg-white border-b border-slate-200">
                    <div className="flex-1 min-w-0"><p className="text-[17px] font-bold text-slate-900 leading-tight">Thiết lập công trình</p><p className="text-[12px] text-slate-500 truncate">{projectName}</p></div>
                    <button type="button" aria-label="Đóng" onClick={onClose} className="w-12 h-12 flex items-center justify-center rounded-full bg-slate-100 text-slate-700 active:bg-slate-200"><X className="w-6 h-6" /></button>
                </div>
                <div className="px-4 pt-3">
                    <div className="grid grid-cols-2 gap-1 p-1 bg-slate-200/70 rounded-xl">
                        {([['teams', `Đội thi công · ${teams.length}`], ['task', 'Thêm hạng mục']] as const).map(([k, label]) =>
                            <button key={k} type="button" aria-pressed={tab === k} onClick={() => { setTab(k); setMsg('') }} className={`min-h-[42px] rounded-lg text-[14px] font-bold ${tab === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}>{label}</button>)}
                    </div>
                </div>

                <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
                    {tab === 'teams' && <>
                        {teams.length === 0
                            ? <p className="text-[13px] text-slate-600 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5">Công trình chưa khai đội nào. Thêm đội ở dưới — sau đó chụp lỗi, báo cáo, hạng mục chỉ việc chạm chọn đúng đội.</p>
                            : <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                                {teams.map(t => edit?.id === t.id ? (
                                    <div key={t.id} className="p-2.5 space-y-2 bg-slate-50">
                                        <input autoFocus value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') void saveEdit() }} placeholder="Tên đội"
                                            className="w-full px-3 min-h-[46px] rounded-xl border border-slate-300 bg-white text-base font-semibold text-slate-900" />
                                        <input value={edit.trade} onChange={e => setEdit({ ...edit, trade: e.target.value })} placeholder="Nghề (VD: Sơn nước, Ốp lát…)"
                                            className="w-full px-3 min-h-[44px] rounded-xl border border-slate-200 bg-white text-base text-slate-900" />
                                        <div className="flex gap-2">
                                            <button type="button" onClick={() => void saveEdit()} disabled={busy === 'team' || !edit.name.trim()} className="flex-1 min-h-[44px] rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-40 flex items-center justify-center gap-2">{busy === 'team' && <Loader2 className="w-4 h-4 animate-spin" />}Lưu</button>
                                            <button type="button" onClick={() => setEdit(null)} className="px-5 min-h-[44px] rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-600">Huỷ</button>
                                        </div>
                                    </div>
                                ) : <div key={t.id} className="flex items-center gap-1 pl-3 pr-1.5 py-1.5">
                                    <button type="button" onClick={() => setEdit({ id: t.id, name: t.name, trade: t.trade || '' })} className="flex-1 min-w-0 text-left"><p className="text-[15px] font-semibold text-slate-900 truncate">{t.name}</p>{(t.trade || t.phone) && <p className="text-[12px] text-slate-500 truncate">{[t.trade, t.phone].filter(Boolean).join(' · ')}</p>}</button>
                                    <button type="button" aria-label={'Sửa tên ' + t.name} onClick={() => setEdit({ id: t.id, name: t.name, trade: t.trade || '' })} className="w-10 h-10 flex items-center justify-center text-slate-600"><Pencil className="w-4 h-4" /></button>
                                    <button type="button" aria-label={'Bỏ ' + t.name + ' khỏi công trình'} disabled={busy === 'team'} onClick={async () => { setBusy('team'); const e = await removeTeam(projectId, t); setBusy(''); if (e) setMsg('Không bỏ được: ' + e) }}
                                        className="w-10 h-10 flex items-center justify-center text-rose-600 disabled:opacity-40"><Trash2 className="w-4 h-4" /></button>
                                </div>)}
                            </div>}

                        <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-2">
                            <p className="text-[12px] font-bold tracking-wide text-slate-500">THÊM ĐỘI</p>
                            <input value={name} onChange={e => setName(e.target.value)} placeholder="Tên đội, ví dụ: Tổ ốp lát anh Hùng" className={field} />
                            {suggest.length > 0 && <div className="flex flex-wrap gap-1.5">
                                {suggest.map(s => <button key={s} type="button" disabled={busy === 'team'} onClick={() => void add(s)} className={chip + 'bg-white text-slate-700 border-slate-200 disabled:opacity-50'}>+ {s}</button>)}
                            </div>}
                            {name.trim() && <>
                                <div className="grid grid-cols-2 gap-2">
                                    <input value={trade} onChange={e => setTrade(e.target.value)} placeholder="Nghề (không bắt buộc)" className={field} />
                                    <input value={phone} onChange={e => setPhone(e.target.value)} inputMode="tel" placeholder="SĐT tổ trưởng" className={field} />
                                </div>
                                <button type="button" disabled={busy === 'team'} onClick={() => void add(name, trade, phone)} className="w-full min-h-[46px] rounded-xl bg-slate-900 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                                    {busy === 'team' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}Thêm "{name.trim()}"
                                </button>
                            </>}
                        </div>
                        <p className="text-[12px] text-slate-500">Bỏ đội khỏi công trình không xoá đội trong danh bạ, và lỗi / hạng mục đã gán vẫn giữ tên đội.</p>
                    </>}

                    {tab === 'task' && <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-2.5">
                        <label className="block text-[13px] font-semibold text-slate-600">Tên hạng mục
                            <input value={tName} onChange={e => setTName(e.target.value)} placeholder="Ví dụ: Ốp đá cầu thang" className={field + ' mt-1'} />
                        </label>
                        {dup && <p className="-mt-1 text-[12px] text-amber-700">Đã có hạng mục trùng tên này.</p>}
                        <div>
                            <p className="text-[13px] font-semibold text-slate-600 mb-1">Đội thi công</p>
                            {teams.length
                                ? <div className="flex flex-wrap gap-1.5">{teams.map(t => <button key={t.id} type="button" aria-pressed={tTeam === t.name} onClick={() => setTTeam(tTeam === t.name ? '' : t.name)} className={chip + (tTeam === t.name ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white text-slate-700 border-slate-200')}>{t.name}</button>)}</div>
                                : <button type="button" onClick={() => setTab('teams')} className="text-[13px] text-slate-700 underline underline-offset-2">Chưa có đội — bấm để khai đội trước</button>}
                        </div>
                        <div>
                            <p className="text-[13px] font-semibold text-slate-600 mb-1">Nhóm</p>
                            <input value={tGroup} onChange={e => setTGroup(e.target.value)} placeholder="Ví dụ: Hoàn thiện (để trống = Khác)" className={field} />
                            {groups.length > 0 && <div className="flex flex-wrap gap-1.5 mt-1.5">{groups.map(g => <button key={g} type="button" aria-pressed={tGroup === g} onClick={() => setTGroup(tGroup === g ? '' : g)} className={chip + 'max-w-full truncate ' + (tGroup === g ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white text-slate-700 border-slate-200')}>{g}</button>)}</div>}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <label className="block text-[13px] font-semibold text-slate-600">Bắt đầu<input type="date" value={start} onChange={e => { setStart(e.target.value); if (end < e.target.value) setEnd(e.target.value) }} className={field + ' mt-1'} /></label>
                            <label className="block text-[13px] font-semibold text-slate-600">Hạn xong<input type="date" value={end} min={start} onChange={e => setEnd(e.target.value)} className={field + ' mt-1'} /></label>
                        </div>
                        <button type="button" disabled={busy === 'task' || !tName.trim() || end < start} onClick={() => void addTask()} className="w-full min-h-[48px] rounded-xl bg-emerald-700 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-40">
                            {busy === 'task' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}Thêm hạng mục
                        </button>
                        <p className="text-[12px] text-slate-500">Hạng mục thêm ở đây hiện ngay ở tab Tiến độ và trong báo cáo. Nó không tự ghi vào Google Sheet.</p>
                    </div>}
                    {msg && <p className={`text-[13px] ${/^(Không|Đã có|Chưa|Đã đổi tên đội nhưng)/.test(msg) ? 'text-rose-700' : 'text-emerald-800'}`}>{msg}</p>}
                </div>
            </div>
        </div>
    )
}
