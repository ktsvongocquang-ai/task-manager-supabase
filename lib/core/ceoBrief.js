// BÁO CÁO TỐI CHO CEO: mỗi công trình thi công đang chạy 1 khối ngắn — hôm nay ghi gì, lỗi, tiến độ, mục tiêu tuần.
// Chỉ đọc số liệu có sẵn trong app, không tự viết thêm. Gửi riêng cho Admin (Telegram, không có thì Zalo).
import { db, check } from './db.js';
import { todayVN, addDays, isIsoDate } from './text.js';
import { normStatus } from './status.js';
import { listPeople } from './people.js';
import { notifyPerson } from './notify.js';
import { claimRun, clientSentJob } from './cron.js';

const THU = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
const ddmm = d => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const fullDay = d => `${THU[new Date(d + 'T00:00:00Z').getUTCDay()]}, ${ddmm(d)}/${d.slice(0, 4)}`;
const RULE = '━━━━━━━━━━━━';
const isDone = t => normStatus(t.status) === 'done' || Number(t.progress || 0) >= 100;
const issuesOf = t => (Array.isArray(t.issues) ? t.issues.filter(i => i && i.id) : []);
const daysLate = (end, today) => Math.round((Date.parse(today) - Date.parse(end)) / 86400000);
const noteBody = s => String(s || '').replace(/^(\[[^\]]+\]\s*)+/, '').trim();

/** Tính 1 công trình (thuần, test được). tasks/logs đã lọc theo công trình. */
export function projectBrief({ name, tasks, logs, sent, today }) {
  // Công trình đã nối Sheet: tiến độ chỉ tính hạng mục của Sheet (giống màn Tiến độ trong app)
  const sheet = tasks.filter(t => Array.isArray(t.tags) && (t.tags.includes('sheet') || t.tags.includes('app')));   // 'app' = hạng mục thêm tay trong app
  const plan = sheet.length ? sheet : tasks;
  const todayLogs = logs.filter(l => String(l.date).slice(0, 10) === today);
  const quick = todayLogs.filter(l => l.entry_mode === 'photo' || l.entry_mode === 'note');
  const diary = todayLogs.find(l => !l.entry_mode || l.entry_mode === 'full');
  const photos = quick.reduce((n, l) => n + (Array.isArray(l.photo_urls) ? l.photo_urls.length : 0), 0);
  const work = diary?.today_summary
    ? String(diary.today_summary).split('\n').map(s => s.trim()).filter(Boolean)
    : quick.map(l => { const b = noteBody(l.notes); return b ? `• ${l.work_item ? l.work_item + ': ' : ''}${b}` : ''; }).filter(Boolean);

  const all = tasks.flatMap(t => issuesOf(t).map(i => ({ i, team: String(i.team || t.subcontractor || '').trim() || 'Chưa gán đội' })));
  const open = all.filter(x => x.i.status !== 'RESOLVED');
  const overdue = open.filter(x => x.i.dueDate && x.i.dueDate < today);
  const isNew = x => x.i.createdAt && todayVN(new Date(x.i.createdAt)) === today;
  const byTeam = new Map();
  for (const x of overdue) byTeam.set(x.team, (byTeam.get(x.team) || 0) + 1);
  const worstTeam = [...byTeam.entries()].sort((a, b) => b[1] - a[1])[0];

  const late = plan.filter(t => t.end_date && t.end_date < today && !isDone(t)).sort((a, b) => String(a.end_date).localeCompare(String(b.end_date)));
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const from = addDays(today, -dow), to = addDays(from, 6);
  const due = plan.filter(t => t.end_date && t.end_date >= from && t.end_date <= to);
  const carried = plan.filter(t => t.end_date && t.end_date < from && !isDone(t));

  const c = {
    ghi_nhanh: quick.length, anh: photos, nhat_ky: !!diary, gui_khach_sang: sent.has('sang'), gui_khach_chieu: sent.has('chieu'),
    tho_chinh: diary?.main_workers ?? null, tho_phu: diary?.sub_workers ?? null,
    loi_moi: all.filter(isNew).length, loi_mo: open.length, loi_qua_han: overdue.length, loi_cho_kiem: open.filter(x => x.i.status === 'FIXING').length,
    tre: late.length, tuan_xong: due.filter(isDone).length, tuan_tong: due.length + carried.length,
  };
  const lines = [`🏗 ${name}`];
  lines.push(`• Hôm nay: ${c.ghi_nhanh} ghi nhanh, ${c.anh} ảnh · nhật ký ${c.nhat_ky ? 'đã nộp' : 'CHƯA nộp'} · gửi chủ nhà: sáng ${c.gui_khach_sang ? '✓' : '✗'}, chiều ${c.gui_khach_chieu ? '✓' : '✗'}`);
  if (c.tho_chinh != null || c.tho_phu != null) lines.push(`• Nhân công: thợ chính ${c.tho_chinh || 0} · thợ phụ ${c.tho_phu || 0}`);
  if (work.length) { lines.push('• Việc đã làm:'); for (const w of work.slice(0, 4)) lines.push('   ' + (w.startsWith('•') ? w : '• ' + w).slice(0, 160)); if (work.length > 4) lines.push(`   … còn ${work.length - 4} dòng`); }
  lines.push(`• Lỗi: ${c.loi_moi} mới · ${c.loi_mo} đang mở · ${c.loi_qua_han} quá hạn · ${c.loi_cho_kiem} chờ kiểm${worstTeam ? ` (quá hạn nhiều nhất: ${worstTeam[0]}, ${worstTeam[1]} lỗi)` : ''}`);
  if (late.length) lines.push(`• Tiến độ: ${late.length} hạng mục trễ — lâu nhất: ${late.slice(0, 2).map(t => `${t.name} (${daysLate(t.end_date, today)} ngày)`).join('; ')}`);
  else lines.push('• Tiến độ: không có hạng mục trễ');
  if (c.tuan_tong) lines.push(`• Mục tiêu tuần ${ddmm(from)}–${ddmm(to)}: ${c.tuan_xong}/${c.tuan_tong} xong`);

  const watch = [];
  if (!c.ghi_nhanh && !c.nhat_ky) watch.push(`${name}: hôm nay không có ghi nhận nào`);
  if (c.loi_qua_han) watch.push(`${name}: ${c.loi_qua_han} lỗi quá hạn`);
  if (c.tre >= 5) watch.push(`${name}: ${c.tre} hạng mục trễ`);
  return { name, counts: c, text: lines.join('\n'), watch };
}

export async function ceoBrief({ date } = {}) {
  const today = isIsoDate(date) ? date : todayVN();
  const projects = check(await db().from('v_projects').select('id, source, name, status').eq('source', 'construction'), 'đọc công trình') || [];
  const active = projects.filter(p => !['done', 'cancelled'].includes(normStatus(p.status)));
  const ids = active.map(p => p.id);
  if (!ids.length) return { date: today, projects: [], text: `🌙 BÁO CÁO TỐI — ${fullDay(today)}\nKhông có công trình đang chạy.` };
  const tasks = check(await db().from('construction_tasks').select('id, name, project_id, status, progress, end_date, tags, issues, subcontractor').in('project_id', ids).limit(5000), 'đọc hạng mục') || [];
  const logs = check(await db().from('daily_logs').select('project_id, date, entry_mode, notes, work_item, today_summary, photo_urls, main_workers, sub_workers').in('project_id', ids).gte('date', addDays(today, -7)).limit(3000), 'đọc nhật ký') || [];
  const sentRows = check(await db().from('ai_cron_runs').select('job').eq('run_date', today), 'đọc đã gửi') || [];
  const jobs = new Set(sentRows.map(r => r.job));
  const out = [];
  for (const p of active) {
    const t = tasks.filter(x => x.project_id === p.id), l = logs.filter(x => x.project_id === p.id);
    // Bỏ công trình "ngủ": không nối Sheet, 7 ngày không ghi gì, không còn lỗi mở → khỏi làm loãng báo cáo
    const alive = l.length > 0 || t.some(x => Array.isArray(x.tags) && x.tags.includes('sheet')) || t.some(x => issuesOf(x).some(i => i.status !== 'RESOLVED'));
    if (!alive) continue;
    const sent = new Set(['sang', 'chieu'].filter(s => jobs.has(clientSentJob(p.id, s))));
    out.push(projectBrief({ name: p.name, tasks: t, logs: l, sent, today }));
  }
  const watch = out.flatMap(x => x.watch);
  const text = [`🌙 BÁO CÁO TỐI — ${fullDay(today)}`, RULE, out.length ? out.map(x => x.text).join('\n' + RULE + '\n') : 'Hôm nay không có công trình nào có hoạt động.',
    ...(watch.length ? [RULE, '⚠️ Cần anh để ý:', ...watch.map(w => '• ' + w)] : [RULE, '✅ Không có việc cần anh xử lý gấp.'])].join('\n');
  return { date: today, projects: out.map(x => ({ name: x.name, ...x.counts })), text };
}

/** Lịch 18:30: gửi cho Admin (hoặc người có email trong CEO_BRIEF_TO). */
export async function runCeoBrief({ date, force } = {}) {
  const day = isIsoDate(date) ? date : todayVN();
  if (!(await claimRun('ceo-brief', day, force))) return { date: day, skipped: 'đã chạy hôm nay' };
  const b = await ceoBrief({ date: day });
  const only = String(process.env.CEO_BRIEF_TO || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const people = (await listPeople()).filter(p => only.length ? only.includes(String(p.email || '').toLowerCase()) : p.role === 'Admin');
  const sent = [], noChannel = [], why = [];
  for (const p of people) {
    try { const r = await notifyPerson(p.id, b.text); if (r.skipped) { noChannel.push(p.full_name); if (r.reason) why.push(`${p.full_name}: ${r.reason}`); } else sent.push(p.full_name); }
    catch (e) { noChannel.push(p.full_name); why.push(`${p.full_name}: ${String(e?.message || e).slice(0, 120)}`); }
  }
  return { date: day, projects: b.projects, sent, khong_co_kenh: noChannel, ly_do: why.join(' | ') };
}
