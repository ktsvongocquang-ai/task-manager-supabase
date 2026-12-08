import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../../services/supabase'
import { Loader2, Send } from 'lucide-react'
import { PhotoViewer } from './PhotoViewer'
import { safeFileName } from './reportText'
import { buildSitePages, dmy, isArchivePage, layoutPage, pageTitle, PAGE_H, PAGE_W, type SessionLog, type SitePage } from './hienTruong'
import { renderSitePage, shareOrDownloadImage } from './sitePageImage'

/**
 * HIỆN TRƯỜNG — mỗi buổi (sáng/chiều) 1 trang ảnh ghép giống bản Canva, lướt dọc theo thời gian.
 * App tự ghép từ ảnh giám sát chụp; nút "Gửi CĐT" xuất trang thành ảnh để gửi Zalo.
 */

const pct = (v: number, of: number) => `${(v / of) * 100}%`

const PageCard = ({ page, projectName, onView }: { page: SitePage; projectName: string; onView: (urls: string[], i: number, caption: string) => void }) => {
    const [busy, setBusy] = useState(false)
    const [msg, setMsg] = useState('')
    const archive = isArchivePage(page)
    const { header, cells } = layoutPage(page.photos.length)
    const urls = page.photos.map(p => p.url)

    const send = async () => {
        setBusy(true); setMsg('')
        try {
            const blob = await renderSitePage(page, projectName)
            const r = await shareOrDownloadImage(blob, `Hien truong ${safeFileName(projectName)} buoi ${page.no} ${page.date}${page.sheets > 1 ? '-' + page.sheet : ''}.jpg`)
            if (r === 'downloaded') setMsg('Đã tải ảnh về máy, mở Zalo gửi cho chủ đầu tư.')
        } catch (e) { setMsg('Không xuất được ảnh: ' + (e instanceof Error ? e.message : '')) }
        setBusy(false)
    }

    return (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            {archive
                ? <div className="space-y-1 bg-slate-50">{page.photos.map((p, i) =>
                    <button key={p.url} type="button" onClick={() => onView(urls, i, pageTitle(page))} className="block w-full">
                        <img src={p.url} alt="" loading="lazy" className="w-full h-auto" />
                    </button>)}</div>
                : <div className="relative w-full bg-white" style={{ aspectRatio: `${PAGE_W} / ${PAGE_H}` }}>
                    <div className="absolute" style={{ left: pct(header.x, PAGE_W), top: pct(header.y, PAGE_H), width: pct(header.w, PAGE_W) }}>
                        <div className="flex justify-between gap-2">
                            <div className="min-w-0">
                                <div className="font-extrabold text-[#C8102E] leading-tight text-[clamp(10px,2.6vw,22px)]">HÌNH ẢNH HIỆN TRƯỜNG</div>
                                <div className="font-bold text-[#C8102E] leading-tight text-[clamp(9px,2vw,17px)]">{pageTitle(page)} · {page.part.toUpperCase()}</div>
                            </div>
                            <div className="text-right min-w-0">
                                <div className="font-bold text-slate-900 leading-tight text-[clamp(8px,1.7vw,15px)]">DQH ARCHITECTS</div>
                                <div className="text-slate-500 leading-tight truncate text-[clamp(7px,1.3vw,11px)]">{page.items.slice(0, 3).join(' · ')}</div>
                            </div>
                        </div>
                    </div>
                    {cells.map((r, i) => (
                        <button key={page.photos[i].url} type="button" onClick={() => onView(urls, i, page.photos[i].caption || pageTitle(page))}
                            className="absolute overflow-hidden bg-slate-100"
                            style={{ left: pct(r.x, PAGE_W), top: pct(r.y, PAGE_H), width: pct(r.w, PAGE_W), height: pct(r.h, PAGE_H) }}>
                            <img src={page.photos[i].url} alt="" loading="lazy" className="w-full h-full object-cover" />
                        </button>
                    ))}
                </div>}
            <div className="flex items-center gap-2 px-3 py-2 border-t border-slate-100">
                <div className="flex-1 min-w-0 text-[12px] text-slate-500">Buổi {page.no} · {page.part} {dmy(page.date)} · {page.photos.length} ảnh</div>
                <button onClick={send} disabled={busy} className="shrink-0 px-3 py-2 rounded-lg bg-[#7A1216] text-white text-[13px] font-bold flex items-center gap-1.5 disabled:opacity-50">
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}Gửi CĐT
                </button>
            </div>
            {msg && <p className="px-3 pb-2 text-[12px] text-amber-800">{msg}</p>}
        </div>
    )
}

export const HienTruongView = ({ projectId, projectName, logs }: { projectId?: string; projectName: string; logs: SessionLog[] }) => {
    // Danh sách nhật ký chung chỉ tải 30 dòng gần nhất — ở đây tải riêng đủ lịch sử (chỉ cột cần cho ảnh).
    const [res, setRes] = useState<{ pid: string; data: SessionLog[] | null } | null>(null)
    useEffect(() => {
        if (!projectId) return
        let off = false
        supabase.from('daily_logs').select('id, date, created_at, entry_mode, notes, work_item, photo_urls, is_issue')
            .eq('project_id', projectId).order('date', { ascending: false }).limit(1000)
            .then(({ data, error }) => { if (!off) setRes({ pid: projectId, data: error ? null : (data as SessionLog[]) }) })
        return () => { off = true }
    }, [projectId, logs])
    const all = res && res.pid === projectId ? res.data : null
    const loading = !!projectId && (!res || res.pid !== projectId)
    const pages = useMemo(() => buildSitePages(all || logs), [all, logs])
    const [limit, setLimit] = useState(10)
    const [viewer, setViewer] = useState<{ urls: string[]; start: number; caption: string } | null>(null)

    if (loading && !all) return <div className="py-8 flex justify-center text-slate-400"><Loader2 className="w-5 h-5 animate-spin" /></div>

    if (!pages.length) return <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-sm text-slate-500">Chưa có ảnh hiện trường. Bấm <b>Ghi nhanh</b> để chụp, app tự ghép ảnh mỗi buổi thành 1 trang.</div>

    return (
        <div className="space-y-3">
            {viewer && <PhotoViewer urls={viewer.urls} start={viewer.start} title="Hiện trường" caption={viewer.caption} onClose={() => setViewer(null)} />}
            <p className="text-[12px] text-slate-500 px-1">Mỗi buổi sáng/chiều 1 trang, app tự ghép từ ảnh chụp trong ngày. Bấm <b>Gửi CĐT</b> để xuất ảnh gửi Zalo.</p>
            {pages.slice(0, limit).map(p => <PageCard key={p.key} page={p} projectName={projectName} onView={(urls, start, caption) => setViewer({ urls, start, caption })} />)}
            {pages.length > limit && <button onClick={() => setLimit(l => l + 10)} className="w-full py-2.5 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700">Xem thêm ({pages.length - limit} trang cũ hơn)</button>}
        </div>
    )
}
