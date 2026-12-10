import { useCallback, useEffect, useState } from 'react'
import { authFetch } from '../../services/authFetch'
import { supabase } from '../../services/supabase'

/** Link Google Sheet tiến độ của công trình — để bấm 1 cái nhảy sang Sheet xem timeline/Gantt. Nhớ tạm trên máy để mở app là có nút ngay. */
const KEY = (pid: string) => `dqh.sheet.link.${pid}`
const read = (pid: string) => { try { return localStorage.getItem(KEY(pid)) || '' } catch { return '' } }
const keep = (pid: string, url: string) => { try { if (url) localStorage.setItem(KEY(pid), url); else localStorage.removeItem(KEY(pid)) } catch { /* máy chặn lưu: bỏ qua */ } }
const auth = async () => { const { data } = await supabase.auth.getSession(); return { Authorization: `Bearer ${data.session?.access_token || ''}` } }

export const isSheetUrl = (u: string) => /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]{20,}/.test(u.trim())

export function useSheetLink(projectId: string) {
    const [url, setUrl] = useState(() => (projectId ? read(projectId) : ''))
    useEffect(() => {
        if (!projectId) { setUrl(''); return }
        setUrl(read(projectId))
        let off = false
        ;(async () => {
            try {
                const res = await authFetch(`/api/v1/sheet/link?project=${projectId}`, { headers: await auth() })
                if (!res.ok) return
                const j = await res.json()
                if (off) return
                setUrl(j.url || ''); keep(projectId, j.url || '')
            } catch { /* mất sóng: dùng link đã nhớ */ }
        })()
        return () => { off = true }
    }, [projectId])
    const save = useCallback(async (next: string) => {
        const res = await authFetch('/api/v1/sheet/link', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await auth()) }, body: JSON.stringify({ project: projectId, url: next.trim() }) })
        const j = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(j.error || 'Không lưu được link')
        setUrl(j.url || ''); keep(projectId, j.url || '')
    }, [projectId])
    return { url, save }
}
