import { useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Loader2, Pencil, Trash2, X } from 'lucide-react'
import { VoiceButton } from './VoiceInput'
import { appendSpoken } from './voiceText'

interface Props {
    urls: string[]; start?: number; title?: string; caption?: string; onClose: () => void
    /** Chữ mô tả sửa được (bấm bút → gõ hoặc Nói → Lưu). Trả về lỗi nếu không lưu được. */
    text?: string
    onSaveText?: (text: string) => Promise<string | null>
    /** Xoá ảnh đang xem (bấm 2 lần). Trả về lỗi nếu không xoá được. */
    onDelete?: (url: string) => Promise<string | null>
}

/** Xem ảnh ngay trong app: vuốt/bấm mũi tên qua lại; sửa mô tả bằng giọng nói và xoá ảnh ngay tại đây. */
export const PhotoViewer = ({ urls, start = 0, title, caption, onClose, text, onSaveText, onDelete }: Props) => {
    const [list, setList] = useState(urls)
    const [i, setI] = useState(Math.min(start, urls.length - 1))
    const [cap, setCap] = useState(caption || '')
    const [edit, setEdit] = useState(false)
    const [draft, setDraft] = useState(text ?? '')
    const [sure, setSure] = useState(false)
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState('')
    const box = useRef<HTMLTextAreaElement>(null)
    const x0 = useRef<number | null>(null)
    const go = (d: number) => { setSure(false); setI(v => (v + d + list.length) % list.length) }
    if (!list.length) return null

    const save = async () => {
        if (!onSaveText) return
        setBusy(true); setErr('')
        const e = await onSaveText(draft.trim())
        setBusy(false)
        if (e) { setErr('Không lưu được: ' + e); return }
        setCap(draft.trim()); setEdit(false)
    }
    const del = async () => {
        if (!onDelete) return
        if (!sure) { setSure(true); return }
        setBusy(true); setErr('')
        const e = await onDelete(list[i])
        setBusy(false); setSure(false)
        if (e) { setErr(e); return }
        const next = list.filter((_, k) => k !== i)
        if (!next.length) { onClose(); return }
        setList(next); setI(Math.min(i, next.length - 1))
    }

    return (
        <div className="fixed inset-0 z-[95] bg-black flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2 px-3 pt-[max(env(safe-area-inset-top),12px)] pb-2 text-white">
                <button onClick={onClose} className="w-12 h-12 rounded-full bg-white/20 flex items-center justify-center" aria-label="Đóng"><X className="w-6 h-6" /></button>
                <div className="flex-1 min-w-0 text-center text-sm font-semibold truncate">{title}{list.length > 1 ? ` · ${i + 1}/${list.length}` : ''}</div>
                {onDelete
                    ? <button onClick={del} disabled={busy} className={`h-11 px-3 rounded-full flex items-center gap-1 text-sm font-semibold ${sure ? 'bg-rose-600' : 'bg-white/15'}`} aria-label="Xoá ảnh"><Trash2 className="w-4 h-4" />{sure ? 'Bấm lần nữa' : 'Xoá'}</button>
                    : <div className="w-11" />}
            </div>
            <div className="relative flex-1 flex items-center justify-center overflow-hidden"
                onTouchStart={e => { x0.current = e.touches[0].clientX }}
                onTouchEnd={e => { if (x0.current == null) return; const dx = e.changedTouches[0].clientX - x0.current; x0.current = null; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1) }}>
                <img src={list[i]} alt={`Ảnh ${i + 1}`} className="max-w-full max-h-full object-contain" />
                {!edit && (cap || onSaveText) && <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-4 pt-8 pb-3 text-white flex items-end gap-2">
                    <div className={`flex-1 text-base font-semibold leading-snug ${cap ? '' : 'text-white/60 italic'}`}>{cap || 'Chưa có mô tả'}</div>
                    {onSaveText && <button onClick={() => { setEdit(true); setErr('') }} className="shrink-0 h-10 px-3 rounded-full bg-white/20 flex items-center gap-1 text-sm font-semibold"><Pencil className="w-4 h-4" />Sửa</button>}
                </div>}
                {list.length > 1 && !edit && <>
                    <button onClick={() => go(-1)} className="absolute left-2 w-11 h-11 rounded-full bg-black/50 text-white flex items-center justify-center" aria-label="Ảnh trước"><ChevronLeft className="w-6 h-6" /></button>
                    <button onClick={() => go(1)} className="absolute right-2 w-11 h-11 rounded-full bg-black/50 text-white flex items-center justify-center" aria-label="Ảnh sau"><ChevronRight className="w-6 h-6" /></button>
                </>}
            </div>
            {err && <p className="px-3 py-1.5 text-sm text-rose-300">{err}</p>}
            {edit && <div className="bg-white p-3 pb-[max(env(safe-area-inset-bottom),12px)] space-y-2">
                <VoiceButton big label="Bấm để nói mô tả" onText={t => setDraft(d => appendSpoken(d, t))} onFallback={() => box.current?.focus()} />
                <textarea ref={box} value={draft} onChange={e => setDraft(e.target.value)} rows={2} placeholder="Mô tả ảnh…" className="w-full px-3 py-2 border border-slate-200 rounded-lg text-base sm:text-sm resize-none" />
                <div className="flex gap-2">
                    <button onClick={() => setDraft('')} className="px-3 py-2.5 rounded-lg border border-slate-200 text-sm text-slate-700">Xoá chữ</button>
                    <button onClick={save} disabled={busy} className="flex-1 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-50">{busy && <Loader2 className="w-4 h-4 animate-spin" />}Lưu</button>
                    <button onClick={() => { setEdit(false); setDraft(text ?? cap) }} className="px-3 py-2.5 rounded-lg border border-slate-200 text-sm text-slate-700">Huỷ</button>
                </div>
            </div>}
            {list.length > 1 && !edit && <div className="flex gap-2 overflow-x-auto px-3 pt-2 pb-[max(env(safe-area-inset-bottom),12px)]">
                {list.map((u, k) => <button key={u + k} onClick={() => { setSure(false); setI(k) }} className={`shrink-0 w-14 h-14 rounded-lg overflow-hidden border-2 ${k === i ? 'border-white' : 'border-transparent opacity-60'}`}><img src={u} alt="" className="w-full h-full object-cover" /></button>)}
            </div>}
        </div>
    )
}
