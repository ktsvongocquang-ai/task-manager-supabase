import { useEffect, useState } from 'react'
import { supabase } from '../../services/supabase'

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
            all = ((data || []) as Team[]).map(t => ({ ...t, name: String(t.name || '').trim(), project_ids: Array.isArray(t.project_ids) ? t.project_ids : [] })).filter(t => t.name)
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
