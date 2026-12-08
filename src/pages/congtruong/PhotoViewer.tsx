import { useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'

/** Xem ảnh ngay trong app: vuốt/bấm mũi tên qua lại giữa các ảnh của 1 lỗi, không nhảy ra trang ảnh gốc. */
export const PhotoViewer = ({ urls, start = 0, title, caption, onClose }: { urls: string[]; start?: number; title?: string; caption?: string; onClose: () => void }) => {
    const [i, setI] = useState(Math.min(start, urls.length - 1))
    const x0 = useRef<number | null>(null)
    const go = (d: number) => setI(v => (v + d + urls.length) % urls.length)
    if (!urls.length) return null
    return (
        <div className="fixed inset-0 z-[95] bg-black flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2 px-3 pt-[max(env(safe-area-inset-top),12px)] pb-2 text-white">
                <button onClick={onClose} className="w-11 h-11 rounded-full bg-white/15 flex items-center justify-center" aria-label="Đóng"><X className="w-5 h-5" /></button>
                <div className="flex-1 min-w-0 text-center text-sm font-semibold truncate">{title}{urls.length > 1 ? ` · ${i + 1}/${urls.length}` : ''}</div>
                <div className="w-11" />
            </div>
            <div className="relative flex-1 flex items-center justify-center overflow-hidden"
                onTouchStart={e => { x0.current = e.touches[0].clientX }}
                onTouchEnd={e => { if (x0.current == null) return; const dx = e.changedTouches[0].clientX - x0.current; x0.current = null; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1) }}>
                <img src={urls[i]} alt={`Ảnh ${i + 1}`} className="max-w-full max-h-full object-contain" />
                {caption && <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-4 pt-8 pb-3 text-white text-base font-semibold leading-snug">{caption}</div>}
                {urls.length > 1 && <>
                    <button onClick={() => go(-1)} className="absolute left-2 w-11 h-11 rounded-full bg-black/50 text-white flex items-center justify-center" aria-label="Ảnh trước"><ChevronLeft className="w-6 h-6" /></button>
                    <button onClick={() => go(1)} className="absolute right-2 w-11 h-11 rounded-full bg-black/50 text-white flex items-center justify-center" aria-label="Ảnh sau"><ChevronRight className="w-6 h-6" /></button>
                </>}
            </div>
            {urls.length > 1 && <div className="flex gap-2 overflow-x-auto px-3 pt-2 pb-[max(env(safe-area-inset-bottom),12px)]">
                {urls.map((u, k) => <button key={u + k} onClick={() => setI(k)} className={`shrink-0 w-14 h-14 rounded-lg overflow-hidden border-2 ${k === i ? 'border-white' : 'border-transparent opacity-60'}`}><img src={u} alt="" className="w-full h-full object-cover" /></button>)}
            </div>}
        </div>
    )
}
