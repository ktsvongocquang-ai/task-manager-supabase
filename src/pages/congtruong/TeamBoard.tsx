import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { thumbUrl } from './thumbUrl'
import { listenProject } from '../../services/projectBus'
import { compressImage } from '../../utils/imageCompress'

/** Trang công khai cho đội thầu: /d/<token>. Không đăng nhập. Luôn là danh sách lỗi mới nhất + số tổng hợp. */
interface Count { mo: number; qua_han: number; cho_kiem: number; da_dong: number }
interface Item { iid: string; tid?: string; ngay_tao?: string | null; ma: string; mo_ta: string; vi_tri: string | null; doi: string; hang_muc: string; han: string | null; qua_han: boolean; status: string; anh: string[]; anh_sua: string | null }
interface Board { cong_trinh: string; doi: string; ngay: string; tong: Count; theo_doi: (Count & { doi: string })[]; loi: Item[] }

const ddmm = (d?: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '')
const Tile = ({ n, label, tone }: { n: number; label: string; tone?: 'bad' | 'warn' | 'ok' }) => (
    <div className={`rounded-xl border px-3 py-2.5 ${tone === 'bad' && n ? 'bg-rose-50 border-rose-200' : tone === 'warn' && n ? 'bg-amber-50 border-amber-200' : 'bg-white border-slate-200'}`}>
        <div className={`text-2xl font-bold tabular-nums leading-tight ${tone === 'bad' && n ? 'text-rose-700' : tone === 'warn' && n ? 'text-amber-700' : tone === 'ok' ? 'text-emerald-700' : 'text-slate-900'}`}>{n}</div>
        <div className="text-[12px] text-slate-500">{label}</div>
    </div>
)

/** Thu nhỏ ảnh trước khi gửi: để trình duyệt tự giải mã + thu nhỏ trong 1 bước (nhanh hơn nhiều với ảnh 12MP của điện thoại); máy không hỗ trợ thì dùng cách cũ. */
async function shrink(file: File): Promise<string> {
    try {
        const bmp = await createImageBitmap(file, { resizeWidth: 1100, resizeQuality: 'medium' })
        const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height
        c.getContext('2d')!.drawImage(bmp, 0, 0); bmp.close?.()
        const url = c.toDataURL('image/jpeg', 0.68)
        if (url.startsWith('data:image/jpeg') && url.length > 4000) return url
    } catch { /* dùng cách cũ */ }
    return compressImage(file, 1100, 0.68)
}

export const TeamBoard = () => {
    const { token = '' } = useParams()
    const [data, setData] = useState<Board | null>(null)
    const [err, setErr] = useState('')
    const [team, setTeam] = useState('')
    const [only, setOnly] = useState<'all' | 'todo' | 'late' | 'wait'>('all')
    /** Lọc theo ngày ghi lỗi */
    const [day, setDay] = useState<'all' | 'today' | 'week'>('all')
    const [zoom, setZoom] = useState<string | null>(null)
    /** Các lỗi đang gửi ảnh — mỗi lỗi gửi độc lập, lỗi này đang gửi không khoá lỗi khác */
    const [sending, setSending] = useState<Record<string, boolean>>({})
    const [note, setNote] = useState<{ id: string; ok: boolean; text: string } | null>(null)
    const [tick, setTick] = useState(0)
    /** Ảnh vừa chọn hiện NGAY trên thẻ lỗi (chưa cần chờ máy chủ) — gửi chạy nền */
    const [local, setLocal] = useState<Record<string, string>>({})
    /** Đội gửi ảnh sau khi sửa → lỗi chuyển "chờ giám sát kiểm". Ảnh nén trên máy trước khi gửi. */
    const sendFix = async (item: Item, file?: File) => {
        if (!file || sending[item.iid]) return
        const preview = URL.createObjectURL(file)
        setLocal(l => ({ ...l, [item.iid]: preview }))
        setSending(x => ({ ...x, [item.iid]: true })); setNote({ id: item.iid, ok: true, text: `Đã nhận ảnh ${item.ma} — đang lưu lên…` })
        try {
            const t0 = performance.now()
            const image = await shrink(file)
            const tShrink = performance.now()
            const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 60000)     // mạng treo thì báo lỗi, không khoá nút mãi
            const r = await fetch(`/api/v1/loi/fix?t=${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.iid, tid: item.tid, image }), signal: ctl.signal }).finally(() => clearTimeout(tm))
            const j = await r.json().catch(() => ({}))
            if (!r.ok) throw new Error(j.error || 'Không gửi được ảnh')
            setNote({ id: item.iid, ok: true, text: `Đã gửi ảnh ${item.ma} (thu nhỏ ${((tShrink - t0) / 1000).toFixed(1)}s · gửi ${((performance.now() - tShrink) / 1000).toFixed(1)}s). Chờ giám sát DQH kiểm tại chỗ rồi mới đóng lỗi.` })
            setTick(n => n + 1)
        } catch (e) { setLocal(l => { const n = { ...l }; delete n[item.iid]; return n }); setNote({ id: item.iid, ok: false, text: (e instanceof Error && e.name !== 'AbortError' ? e.message : 'Mạng chậm, chưa gửi được ảnh') + ' — thử lại.' }) }
        setSending(x => { const n = { ...x }; delete n[item.iid]; return n })
    }

    useEffect(() => {
        let dead = false
        const load = () => fetch(`/api/v1/loi/board?t=${encodeURIComponent(token)}`)
            .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Không mở được link'); return j as Board })
            .then(j => { if (!dead) { setData(j); setErr(''); document.title = `Lỗi cần sửa – ${j.cong_trinh}` } })
            .catch(e => { if (!dead) setErr(e.message || 'Không mở được link') })
        load()
        const onShow = () => { if (document.visibilityState === 'visible') load() }
        document.addEventListener('visibilitychange', onShow)
        // Tự cập nhật 20 giây/lần khi đang mở: giám sát vừa đóng / trả lại lỗi là đội thấy ngay
        const timer = setInterval(() => { if (document.visibilityState === 'visible') load() }, 10000)
        const unlisten = /^[0-9a-f]{8}/.test(token) ? listenProject(token.slice(0, 8), () => { load() }) : () => { /* link sai */ }   // giám sát vừa đóng / trả lại lỗi → thấy ngay
        return () => { dead = true; unlisten(); clearInterval(timer); document.removeEventListener('visibilitychange', onShow) }
    }, [token, tick])

    const shown = useMemo(() => {
        const today = data?.ngay || '', weekAgo = today ? new Date(Date.parse(today + 'T00:00:00Z') - 6 * 86400000).toISOString().slice(0, 10) : ''
        return (data?.loi || []).filter(i => (!team || i.doi === team)
            && (only === 'all' || (only === 'late' ? i.qua_han : only === 'wait' ? i.status === 'FIXING' : i.status !== 'FIXING'))
            && (day === 'all' || (!!i.ngay_tao && (day === 'today' ? i.ngay_tao === today : i.ngay_tao >= weekAgo))))
    }, [data, team, only, day])

    if (err) return <div className="min-h-screen flex items-center justify-center p-6 text-center text-slate-600">{err}</div>
    if (!data) return <div className="min-h-screen flex items-center justify-center text-slate-500">Đang tải…</div>
    const all = data.doi === '*'
    const chip = (on: boolean) => `shrink-0 px-3 min-h-[40px] rounded-full text-sm border ${on ? 'bg-slate-900 text-white border-slate-900 font-semibold' : 'bg-white text-slate-700 border-slate-200'}`

    return (
        <div className="min-h-screen bg-slate-50">
            <div className="h-1 bg-[#7A1216]" />
            <div className="max-w-2xl mx-auto px-3.5 pb-10">
                <header className="pt-4 pb-3">
                    <div className="text-[12px] font-bold tracking-widest text-[#7A1216]">DQH ARCHITECTS</div>
                    <h1 className="text-xl font-bold text-slate-900 leading-snug">{data.cong_trinh}</h1>
                    <p className="text-sm text-slate-600">{all ? 'Tất cả các đội' : data.doi} · cập nhật {ddmm(data.ngay)}</p>
                </header>

                <div className="grid grid-cols-4 gap-2">
                    <Tile n={data.tong.mo} label="Đang mở" />
                    <Tile n={data.tong.qua_han} label="Quá hạn" tone="bad" />
                    <Tile n={data.tong.cho_kiem} label="Chờ kiểm" tone="warn" />
                    <Tile n={data.tong.da_dong} label="Đã xong" tone="ok" />
                </div>

                {all && data.theo_doi.length > 1 && (
                    <div className="mt-3 bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                        {data.theo_doi.map(t => (
                            <button key={t.doi} onClick={() => setTeam(team === t.doi ? '' : t.doi)} className={`w-full flex items-center gap-2 px-3 py-2.5 text-left text-sm ${team === t.doi ? 'bg-slate-100' : ''}`}>
                                <span className="flex-1 min-w-0 truncate font-semibold text-slate-900">{t.doi}</span>
                                {t.qua_han > 0 && <span className="text-[12px] font-bold text-rose-700">{t.qua_han} quá hạn</span>}
                                <span className="text-[12px] text-slate-600 tabular-nums">{t.mo} mở · {t.da_dong} xong</span>
                            </button>
                        ))}
                    </div>
                )}

                {/* PHỄU LỌC: đội (chạm tên đội ở bảng trên) · tình trạng · ngày ghi lỗi */}
                {team && <button onClick={() => setTeam('')} className="mt-3 w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-bold"><span className="truncate">Đang xem: {team}</span><span className="shrink-0 font-semibold text-white/80">✕ Xem tất cả đội</span></button>}
                <div className="mt-3 flex gap-2 overflow-x-auto">
                    <button onClick={() => setOnly('all')} className={chip(only === 'all')}>Tất cả</button>
                    <button onClick={() => setOnly('todo')} className={chip(only === 'todo')}>Chưa sửa</button>
                    <button onClick={() => setOnly('wait')} className={chip(only === 'wait')}>Chờ kiểm</button>
                    <button onClick={() => setOnly('late')} className={chip(only === 'late')}>Quá hạn</button>
                </div>
                <div className="mt-2 flex gap-2 overflow-x-auto items-center">
                    <span className="shrink-0 text-[12px] font-semibold text-slate-500">Ngày ghi:</span>
                    <button onClick={() => setDay('all')} className={chip(day === 'all')}>Mọi ngày</button>
                    <button onClick={() => setDay('today')} className={chip(day === 'today')}>Hôm nay</button>
                    <button onClick={() => setDay('week')} className={chip(day === 'week')}>7 ngày</button>
                    <a href={`/l/${token}.pdf`} className={chip(false) + ' flex items-center ml-auto'}>Tải PDF</a>
                </div>
                <p className="mt-2 text-[12px] text-slate-500">Đang hiện {shown.length}/{data.loi.length} lỗi</p>

                <p className="mt-3 text-[13px] text-slate-600 bg-white border border-slate-200 rounded-xl px-3 py-2.5">
                    Sửa xong: bấm <b>“Đã sửa — gửi ảnh”</b> ở lỗi đó, chụp hoặc chọn ảnh chỗ đã sửa. Lỗi chuyển sang <b>chờ kiểm</b> và chỉ đóng khi giám sát DQH kiểm tại chỗ.
                </p>

                {shown.length === 0 ? (
                    <div className="mt-4 bg-white rounded-2xl border border-slate-200 p-8 text-center font-semibold text-emerald-700">{data.loi.length ? 'Không có lỗi khớp bộ lọc.' : 'Không còn lỗi đang mở. Cảm ơn đội!'}</div>
                ) : (
                    <div className="mt-3 space-y-3">
                        {shown.map(i => (
                            <article key={i.iid || i.ma} className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                                {i.anh.length > 0 && (
                                    <div className={`grid gap-0.5 ${i.anh.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                                        {i.anh.slice(0, 4).map(u => (
                                            <button key={u} onClick={() => setZoom(u)} className="relative block bg-slate-100">
                                                <img src={thumbUrl(u, i.anh.length > 1 ? 600 : 900)} loading="lazy" alt="" className={`w-full object-cover ${i.anh.length > 1 ? 'h-40' : 'h-56'}`} onError={e => { const el = e.currentTarget; if (el.src !== u) el.src = u }} />
                                            </button>
                                        ))}
                                    </div>
                                )}
                                <div className="px-3.5 py-3">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <span className={`px-2 py-0.5 rounded text-[13px] font-bold text-white ${i.status === 'FIXING' ? 'bg-amber-600' : 'bg-rose-600'}`}>{i.ma}</span>
                                        {i.qua_han && <span className="text-[12px] font-bold text-rose-700">QUÁ HẠN</span>}
                                        {i.ngay_tao && <span className="text-[12px] text-slate-500">Ghi {ddmm(i.ngay_tao)}</span>}{i.han && <span className="text-[12px] text-slate-600">Hạn {ddmm(i.han)}</span>}
                                        <span className="text-[12px] text-slate-500 ml-auto">{i.status === 'FIXING' || local[i.iid] ? 'Đã báo sửa, chờ kiểm' : 'Chưa sửa'}</span>
                                    </div>
                                    <div className="mt-1.5 font-semibold text-slate-900 leading-snug">{i.mo_ta}</div>
                                    {i.vi_tri && <div className="text-sm font-semibold text-[#7A1216]">{i.vi_tri}</div>}
                                    <div className="text-[13px] text-slate-500">{[i.hang_muc === 'Chưa gán hạng mục' ? '' : i.hang_muc, all ? i.doi : ''].filter(Boolean).join(' · ')}</div>
                                    <div className="mt-2.5 flex items-center gap-2.5">
                                        {(local[i.iid] || i.anh_sua) && <button onClick={() => setZoom(local[i.iid] || i.anh_sua)} className="shrink-0 relative w-16 h-16 rounded-lg overflow-hidden bg-slate-100 border border-amber-300">
                                            <img src={local[i.iid] || thumbUrl(i.anh_sua!, 200)} alt="Ảnh sau khi sửa" className="w-full h-full object-cover" onError={e => { const el = e.currentTarget; if (i.anh_sua && el.src !== i.anh_sua) el.src = i.anh_sua }} />
                                            <span className="absolute bottom-0 inset-x-0 bg-black/60 text-white text-[10px] text-center">{sending[i.iid] ? 'Đang lưu…' : 'Đã sửa'}</span>
                                        </button>}
                                        <label className={`flex-1 min-h-[48px] rounded-xl text-sm font-bold flex items-center justify-center gap-2 cursor-pointer ${local[i.iid] || i.anh_sua ? 'border border-slate-300 text-slate-700 bg-white' : 'bg-emerald-700 text-white'} ${sending[i.iid] ? 'opacity-60' : ''}`}>
                                            {local[i.iid] || i.anh_sua ? 'Gửi lại ảnh khác' : 'Đã sửa — gửi ảnh'}
                                            <input type="file" accept="image/*" hidden disabled={!!sending[i.iid]} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; void sendFix(i, f) }} />
                                        </label>
                                    </div>
                                    {note?.id === i.iid && <p className={`mt-2 text-[13px] font-semibold ${note.ok ? 'text-emerald-700' : 'text-rose-700'}`}>{note.text}</p>}
                                </div>
                            </article>
                        ))}
                    </div>
                )}
            </div>
            {zoom && <button onClick={() => setZoom(null)} className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-2"><img src={zoom} alt="" className="max-w-full max-h-full object-contain" /></button>}
        </div>
    )
}
