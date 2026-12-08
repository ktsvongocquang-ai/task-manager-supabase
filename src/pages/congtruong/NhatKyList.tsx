import { useMemo, useState } from 'react'
import { CheckCircle2, ChevronDown, FileDown, Loader2 } from 'lucide-react'
import { buildDiaryPdf } from './diaryPdf'
import { shareOrDownloadPdf } from './defectPdf'
import { floorOfNote, parseNoteText, photosByFloor, safeFileName, workLines } from './reportText'

/**
 * NHẬT KÝ THI CÔNG — bản gọn: mỗi ngày 1 dòng (đã báo cáo chưa, bao nhiêu ảnh, có lỗi mới không),
 * chạm để xem nội dung + ảnh, nút PDF xuất nhật ký đúng ngày đó (gửi lại công ty/chủ nhà khi cần).
 * Viết báo cáo mới thì dùng nút "Báo cáo" ở tab Lỗi & báo cáo — ở đây chỉ để xem lại.
 */

export interface DiaryLogRow {
    id: string; date: string; entry_mode?: string | null; created_at?: string | null
    notes?: string | null; work_item?: string | null; photo_urls?: string[] | null
    today_summary?: string | null; tomorrow_plan?: string | null
    main_workers?: number | null; sub_workers?: number | null; is_issue?: boolean | null
}

const WD = ['CN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7']
const dayLabel = (d: string) => { const x = new Date(d + 'T00:00:00'); return `${WD[x.getDay()]}, ${d.slice(8, 10)}/${d.slice(5, 7)}` }
const hhmm = (iso?: string | null) => { if (!iso) return ''; const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const isFull = (l: DiaryLogRow) => !l.entry_mode || l.entry_mode === 'full'

export const NhatKyList = ({ projectName, author, logs }: { projectName: string; author?: string; logs: DiaryLogRow[] }) => {
    const days = useMemo(() => {
        const m = new Map<string, { full?: DiaryLogRow; quick: DiaryLogRow[] }>()
        for (const l of logs) {
            const d = String(l.date || '').slice(0, 10)
            if (!d) continue
            if (!m.has(d)) m.set(d, { quick: [] })
            const x = m.get(d)!
            if (isFull(l)) { if (!x.full) x.full = l } else x.quick.push(l)
        }
        return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 60)
            .map(([date, x]) => ({ date, ...x, quick: x.quick.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))) }))
    }, [logs])
    const [open, setOpen] = useState<string | null>(days[0]?.date || null)
    const [busy, setBusy] = useState('')
    const [msg, setMsg] = useState('')

    const pdf = async (d: typeof days[number]) => {
        setBusy(d.date); setMsg('')
        try {
            const f = d.full
            const photos = [
                ...photosByFloor(d.quick.flatMap(q => (q.photo_urls || []).map(url => {
                    const { tags, text } = parseNoteText(q.notes)
                    const floor = floorOfNote(q.notes)
                    return { url, floor, at: q.created_at || '', caption: [q.work_item, text || tags.filter(t => t !== floor).join(', ')].filter(Boolean).join(' · ') + (q.created_at ? ` (${hhmm(q.created_at)})` : '') }
                }))),
                ...(!d.quick.length && f?.photo_urls ? f.photo_urls.map(url => ({ url, caption: '' })) : []),
            ]
            const blob = await buildDiaryPdf({
                projectName, dateLabel: `${d.date.slice(8, 10)}/${d.date.slice(5, 7)}/${d.date.slice(0, 4)}`, author,
                sections: [
                    { title: 'Nhân công', body: f && (f.main_workers || f.sub_workers) ? `Thợ chính ${f.main_workers || 0} · thợ phụ ${f.sub_workers || 0}` : '' },
                    { title: 'Việc đã làm', body: f?.today_summary || workLines(d.quick, { showTags: true }) },
                    { title: 'Ghi chú, sự kiện, lỗi', body: f?.notes || '' },
                    { title: 'Ngày mai', body: f?.tomorrow_plan || '' },
                ].filter(s => s.body.trim()),
                photos,
            })
            const r = await shareOrDownloadPdf(blob, `Nhat ky ${safeFileName(projectName)} ${d.date}.pdf`)
            if (r === 'downloaded') setMsg('Đã tải PDF về máy.')
        } catch (e) { setMsg('Không tạo được PDF: ' + (e instanceof Error ? e.message : '')) }
        setBusy('')
    }

    if (!days.length) return <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-sm text-slate-500">Chưa có nhật ký nào. Trong ngày bấm <b>Ghi nhanh</b>, cuối ngày bấm <b>Báo cáo → Công ty</b>.</div>

    return (
        <div className="space-y-2">
            <p className="text-[12px] text-slate-500 px-1">Viết báo cáo mới: tab <b>Lỗi & báo cáo</b> → nút <b>Báo cáo</b>. Ở đây xem lại và xuất PDF từng ngày.</p>
            {msg && <p className="text-sm px-3 py-2 rounded-lg bg-amber-50 text-amber-900 border border-amber-200">{msg}</p>}
            {days.map(d => {
                const nPhotos = d.quick.reduce((n, q) => n + (q.photo_urls?.length || 0), 0) || d.full?.photo_urls?.length || 0
                const isOpen = open === d.date
                return (
                    <div key={d.date} className="bg-white rounded-xl border border-slate-200">
                        <button onClick={() => setOpen(isOpen ? null : d.date)} className="w-full flex items-center gap-2 px-3 py-3 text-left">
                            <div className="flex-1 min-w-0">
                                <div className="text-sm font-bold text-slate-900">{dayLabel(d.date)}</div>
                                <div className="text-[12px] text-slate-500">{d.quick.length} ghi nhanh · {nPhotos} ảnh{d.full?.is_issue ? ' · có lỗi mới' : ''}</div>
                            </div>
                            {d.full
                                ? <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 rounded-full px-2 py-1 flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" />Đã báo cáo</span>
                                : <span className="text-[11px] font-bold text-rose-700 bg-rose-50 rounded-full px-2 py-1">Chưa báo cáo</span>}
                            <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                        </button>
                        {isOpen && <div className="px-3 pb-3 space-y-2 border-t border-slate-100 pt-2">
                            {(d.full?.today_summary || d.quick.length > 0) && <p className="text-[13px] text-slate-700 whitespace-pre-line">{d.full?.today_summary || workLines(d.quick, { showTags: true })}</p>}
                            {d.full?.tomorrow_plan && <p className="text-[13px] text-slate-500 whitespace-pre-line"><b>Ngày mai:</b> {d.full.tomorrow_plan}</p>}
                            {nPhotos > 0 && <div className="grid grid-cols-4 gap-1">
                                {[...d.quick.flatMap(q => q.photo_urls || []), ...(!d.quick.length ? d.full?.photo_urls || [] : [])].slice(0, 8).map(u =>
                                    <a key={u} href={u} target="_blank" rel="noreferrer" className="aspect-square rounded-md overflow-hidden bg-slate-100"><img src={u} alt="" loading="lazy" className="w-full h-full object-cover" /></a>)}
                            </div>}
                            <button onClick={() => pdf(d)} disabled={!!busy} className="w-full py-2.5 rounded-lg bg-slate-900 text-white text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-50">
                                {busy === d.date ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}PDF nhật ký ngày này
                            </button>
                        </div>}
                    </div>
                )
            })}
        </div>
    )
}
