import { useEffect, useState } from 'react'
import { supabase } from '../../services/supabase'
import { cacheGet, cacheSet } from './siteCache'

/**
 * ĐỘI THI CÔNG CỦA TỪNG CÔNG TRÌNH — lấy từ danh bạ tổ đội (construction_subcontractors), cột project_ids ghi đội đó làm ở công trình nào.
 * Đã thiết lập đội cho công trình thì mọi chỗ chọn đội (chụp lỗi, sửa lỗi, báo cáo, thêm hạng mục) chỉ bày đúng các đội này.
 */
export interface Team { id: string; name: string; trade: string | null; phone: string | null; project_ids: string[] }

const EVT = 'dqh-teams-changed'
let all: Team[] | null = null
let loading: Promise<Team[]> | null = null

export async function loadTeams(force = false): Promise<Team[]> {
    if (all && !force) return all
    if (!loading || force) {
        loading = (async () => {
            const { data } = await supabase.from('construction_subcontractors').select('id, name, trade, phone, project_ids').order('name')
            // Mất mạng: dùng danh bạ lần trước trên máy, không nhớ là "trống" để có mạng lại còn tải.
            if (!data) { loading = null; return all || (await cacheGet<Team[]>('teams')) || [] }
            all = (data as Team[]).map(t => ({ ...t, name: String(t.name || '').trim(), project_ids: Array.isArray(t.project_ids) ? t.project_ids : [] })).filter(t => t.name)
            void cacheSet('teams', all)
            return all
        })()
    }
    return loading
}
const changed = async () => { await loadTeams(true); try { window.dispatchEvent(new Event(EVT)) } catch { /* bỏ qua */ } }

export const teamsOf = (list: Team[], projectId: string) => list.filter(t => t.project_ids.includes(projectId))

/** Thêm đội vào công trình: đã có trong danh bạ (trùng tên) thì gắn công trình vào, chưa có thì tạo mới. */
export async function addTeam(projectId: string, name: string, trade = '', phone = ''): Promise<string | null> {
    const n = name.trim().replace(/\s+/g, ' ')
    if (!n) return 'Chưa nhập tên đội'
    const list = await loadTeams()
    const same = list.find(t => t.name.toLowerCase() === n.toLowerCase())
    if (same) {
        if (same.project_ids.includes(projectId)) return null
        const { error } = await supabase.from('construction_subcontractors').update({ project_ids: [...same.project_ids, projectId], ...(trade && !same.trade ? { trade } : {}), ...(phone && !same.phone ? { phone } : {}) }).eq('id', same.id)
        if (error) return error.message
    } else {
        // Cột trade và phone trong database bắt buộc có giá trị → chưa nhập nghề thì lấy từ tên ("Tổ ốp lát" → "Ốp lát"), SĐT để trống.
        const guess = n.replace(/^(Tổ|Đội|NCC|Xưởng|Cty|Công ty)\s+/i, '').trim()
        const { error } = await supabase.from('construction_subcontractors').insert({ name: n, trade: trade.trim() || guess.charAt(0).toUpperCase() + guess.slice(1), phone: phone.trim(), project_ids: [projectId] })
        if (error) return error.message
    }
    await changed()
    return null
}
/** Bỏ đội khỏi công trình (đội vẫn còn trong danh bạ và ở các công trình khác; lỗi/hạng mục đã gán giữ nguyên tên đội). */
export async function removeTeam(projectId: string, team: Team): Promise<string | null> {
    const { error } = await supabase.from('construction_subcontractors').update({ project_ids: team.project_ids.filter(p => p !== projectId) }).eq('id', team.id)
    if (error) return error.message
    await changed()
    return null
}

/**
 * Đổi tên đội (và nghề). Tên đội được ghi bằng chữ ở hạng mục và ở từng lỗi → đổi luôn ở các hạng mục / lỗi của công trình đang mở
 * để danh sách lỗi, link của đội, PDF không bị tách thành 2 đội. Các công trình khác của đội này: đổi ở cột đội phụ trách hạng mục.
 */
export async function renameTeam(projectId: string, team: Team, nextName: string, nextTrade: string,
    tasks: { id: string; subcontractor?: string | null; issues?: unknown }[]): Promise<string | null> {
    const n = nextName.trim().replace(/\s+/g, ' ')
    if (!n) return 'Chưa nhập tên đội'
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
    const list = await loadTeams()
    if (list.some(t => t.id !== team.id && same(t.name, n))) return `Đã có đội tên "${n}" trong danh bạ — chọn tên khác.`
    const patch: Record<string, string> = { name: n }
    if (nextTrade.trim()) patch.trade = nextTrade.trim()
    const { error } = await supabase.from('construction_subcontractors').update(patch).eq('id', team.id)
    if (error) return error.message
    if (!same(team.name, n) || team.name !== n) {
        for (const t of tasks) {
            const issues = Array.isArray(t.issues) ? t.issues as { team?: string | null }[] : []
            const hit = issues.some(i => i && same(String(i.team || ''), team.name))
            const sub = same(String(t.subcontractor || ''), team.name)
            if (!hit && !sub) continue
            const next: Record<string, unknown> = {}
            if (sub) next.subcontractor = n
            if (hit) next.issues = issues.map(i => (i && same(String(i.team || ''), team.name) ? { ...i, team: n } : i))
            const r = await supabase.from('construction_tasks').update(next).eq('id', t.id)
            if (r.error) { await changed(); return 'Đã đổi tên đội nhưng chưa đổi hết ở hạng mục: ' + r.error.message }
        }
        const others = team.project_ids.filter(p => p !== projectId)
        if (others.length) await supabase.from('construction_tasks').update({ subcontractor: n }).in('project_id', others).eq('subcontractor', team.name)
    }
    await changed()
    return null
}

/** Tên các đội đã thiết lập cho công trình (rỗng = chưa thiết lập). */
export function useProjectTeams(projectId: string | null | undefined) {
    const [list, setList] = useState<Team[]>(all || [])
    useEffect(() => {
        let alive = true
        const run = () => { void loadTeams().then(l => { if (alive) setList(l) }) }
        run()
        window.addEventListener(EVT, run)
        return () => { alive = false; window.removeEventListener(EVT, run) }
    }, [])
    const mine = projectId ? teamsOf(list, projectId) : []
    return { all: list, teams: mine, names: mine.map(t => t.name) }
}
