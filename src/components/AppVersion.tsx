import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { BUILD, forceUpdate, latestBuild } from '../services/appVersion'

/** Dòng nhỏ "Bản 11/12 18:56": ai cũng thấy mình đang dùng bản nào; có bản mới thì hiện nút Cập nhật ngay tại đây. */
export const AppVersion = () => {
    const [latest, setLatest] = useState<{ id: string; label: string } | null>(null)
    const [state, setState] = useState<'' | 'checking' | 'same' | 'offline' | 'updating'>('')
    const check = async (manual: boolean) => {
        if (manual) setState('checking')
        const l = await latestBuild()
        setLatest(l)
        if (manual) { setState(!l ? 'offline' : l.id === BUILD.id ? 'same' : ''); if (l && l.id === BUILD.id) setTimeout(() => setState(''), 2500) }
    }
    useEffect(() => {
        void check(false)
        const t = setInterval(() => { if (document.visibilityState === 'visible') void check(false) }, 60000)
        const onShow = () => { if (document.visibilityState === 'visible') void check(false) }
        document.addEventListener('visibilitychange', onShow)
        return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow) }
    }, [])
    const old = !!latest && latest.id !== BUILD.id
    if (old) return (
        <button type="button" onClick={() => { setState('updating'); void forceUpdate() }} disabled={state === 'updating'}
            className="w-full min-h-[44px] px-3 rounded-xl bg-amber-100 border border-amber-300 text-amber-900 text-[13px] font-bold flex items-center justify-center gap-2">
            <RefreshCw className={`w-4 h-4 ${state === 'updating' ? 'animate-spin' : ''}`} />
            {state === 'updating' ? 'Đang cập nhật…' : `Đang dùng bản cũ ${BUILD.label} · Chạm để lên bản mới ${latest!.label}`}
        </button>
    )
    return (
        <button type="button" onClick={() => void check(true)} className="px-1 text-[12px] text-slate-400 flex items-center gap-1.5">
            <RefreshCw className={`w-3.5 h-3.5 ${state === 'checking' ? 'animate-spin' : ''}`} />
            Bản {BUILD.label}{state === 'same' ? ' · mới nhất ✓' : state === 'offline' ? ' · mất sóng, chưa kiểm tra được' : state === 'checking' ? ' · đang kiểm tra…' : ' · chạm để kiểm tra cập nhật'}
        </button>
    )
}
