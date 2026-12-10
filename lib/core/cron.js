// Việc chạy theo lịch (Vercel Cron): nhắc nhật ký, đẩy báo cáo ngày/tuần vào nhóm Telegram.
// Giờ trong vercel.json là UTC (giờ VN = UTC+7).
import { db, check } from './db.js';
import { todayVN, isIsoDate } from './text.js';
import { normStatus } from './status.js';
import { reportDaily, reportWeekly } from './reports.js';
import { listTasks } from './tasks.js';
import { sendTelegramText, notifyPerson } from './notify.js';
import { listPeople, peopleById, matchPeople } from './people.js';

/** Công trình thi công đang chạy nhưng chưa có nhật ký trong ngày. */
export async function missingDiaries(day = todayVN()) {
  const projects = check(await db().from('v_projects').select('id, source, name, status, owner_id, owner_name').eq('source', 'construction'), 'đọc công trình') || [];
  const active = projects.filter(p => !['done', 'cancelled', 'todo'].includes(normStatus(p.status)));
  if (!active.length) return [];
  // Chỉ tính nhật ký đầy đủ (bản gom cuối ngày). Ảnh nhanh / ghi chú chụp trong ngày chưa phải nhật ký.
  const logs = check(await db().from('daily_logs').select('project_id, entry_mode').eq('date', day), 'đọc nhật ký') || [];
  const done = new Set(logs.filter(l => !l.entry_mode || l.entry_mode === 'full').map(l => l.project_id));
  return active.filter(p => !done.has(p.id));
}

const group = () => process.env.TELEGRAM_GROUP_CHAT_ID;

/** Gửi báo cáo: vào nhóm Telegram nếu có; nếu không, nhắn riêng từng người có vai trò trong REPORT_TO_ROLES (Telegram hoặc Zalo). */
async function deliverReport(text) {
  if (group()) { await sendTelegramText(group(), text); return { group: true, people: [] }; }
  const roles = (process.env.REPORT_TO_ROLES || 'Admin,Quản lý thiết kế,Quản lý thi công').split(',').map(r => r.trim());
  const people = (await listPeople()).filter(p => roles.includes(p.role));
  const sent = [];
  for (const p of people) {
    try { const r = await notifyPerson(p.id, text); if (!r.skipped) sent.push(p.full_name); } catch { /* từng người */ }
  }
  return { group: false, people: sent };
}

/** Giữ chỗ (job, ngày). Trả false nếu hôm nay job này đã chạy rồi. */
export async function claimRun(job, day, force) {
  if (force) return true;
  const { error } = await db().from('ai_cron_runs').insert({ job, run_date: day });
  if (!error) return true;
  if (error.code === '23505') return false; // đã có
  throw new Error('ai_cron_runs: ' + error.message);
}

export async function runDiaryReminder({ date, force } = {}) {
  const day = isIsoDate(date) ? date : todayVN();
  if (!(await claimRun('diary-reminder', day, force))) return { date: day, skipped: 'đã chạy hôm nay' };
  const all = await listPeople();
  const people = peopleById(all);
  const missing = (await missingDiaries(day)).map(p => {
    if (p.owner_id || !p.owner_name) return p;
    const m = matchPeople(all, p.owner_name);
    return m.length === 1 ? { ...p, owner_id: m[0].id } : p;
  });
  const sent = [];
  for (const p of missing) {
    if (!p.owner_id) continue;
    try {
      const r = await notifyPerson(p.owner_id, `⏰ Nhắc nộp nhật ký hôm nay: ${p.name}.\nChỉ cần nhắn trợ lý 1 câu: khu vực, đội/số công, hạng mục, % xong, vướng mắc, mai làm gì.`);
      if (!r.skipped) sent.push(people.get(p.owner_id)?.full_name || p.owner_id);
    } catch { /* bỏ qua từng người */ }
  }
  let groupSent = false;
  if (missing.length && group()) {
    const lines = missing.map(p => `- ${p.name}${p.owner_id && people.get(p.owner_id) ? ' (' + people.get(p.owner_id).full_name + ')' : ''}`);
    await sendTelegramText(group(), `⏰ ${missing.length} công trình chưa nộp nhật ký hôm nay:\n${lines.join('\n')}`);
    groupSent = true;
  }
  return { date: day, missing: missing.map(p => p.name), reminded: sent, group_sent: groupSent };
}

export async function runDailyReport({ date, force } = {}) {
  if (!(await claimRun('daily-report', isIsoDate(date) ? date : todayVN(), force))) return { skipped: 'đã chạy hôm nay' };
  const r = await reportDaily({ date: isIsoDate(date) ? date : undefined });
  return { date: r.date, counts: r.counts, sent: await deliverReport(r.text) };
}

export async function runWeeklyReport({ week_of, force } = {}) {
  if (!(await claimRun('weekly-report', isIsoDate(week_of) ? week_of : todayVN(), force))) return { skipped: 'đã chạy hôm nay' };
  const r = await reportWeekly({ week_of: isIsoDate(week_of) ? week_of : undefined });
  return { week_start: r.week_start, projects: r.projects.length, sent: await deliverReport(r.text) };
}

/** 07:00: nhắn riêng từng người việc đến hạn hôm nay + việc trễ (Telegram, không có thì Zalo). */
export async function runMorningBrief({ date, force } = {}) {
  const day = isIsoDate(date) ? date : todayVN();
  if (!(await claimRun('morning-brief', day, force))) return { skipped: 'đã chạy hôm nay' };
  const people = await listPeople();
  const sent = [];
  for (const p of people) {
    let tasks;
    try { tasks = await listTasks({ assignee: p.id, status: 'open', due_before: day, limit: 30 }); } catch { continue; }
    if (!tasks.length) continue;
    const overdue = tasks.filter(t => t.overdue), today = tasks.filter(t => !t.overdue);
    const line = t => `- ${t.title}${t.project ? ' [' + t.project.name + ']' : ''}${t.overdue ? ' (trễ từ ' + t.due_date.slice(8, 10) + '/' + t.due_date.slice(5, 7) + ')' : ''}`;
    const msg = [`☀️ Chào ${p.full_name.split(' ').pop()}, việc hôm nay:`, ...today.map(line), ...(overdue.length ? ['', `Trễ hạn (${overdue.length}):`, ...overdue.slice(0, 10).map(line)] : []),
      '', 'Xong việc nào thì nhắn: "xong <tên việc>".'].join('\n');
    try { const r = await notifyPerson(p.id, msg); if (!r.skipped) sent.push(p.full_name); } catch { /* từng người */ }
  }
  return { date: day, sent };
}

const SESSION_LABEL = { sang: 'buổi sáng', chieu: 'buổi chiều' };
/** Giờ VN (0–23) của 1 mốc thời gian ISO. */
const hourVN = iso => (new Date(iso).getUTCHours() + 7) % 24;
export const clientSentJob = (projectId, session) => `client-sent:${projectId}:${session}`;

/** App báo "đã gửi báo cáo chủ nhà" cho 1 buổi → cron không nhắc nữa. */
export async function markClientSent(projectId, session, day = todayVN()) {
  if (!SESSION_LABEL[session]) return { ok: false };
  await claimRun(clientSentJob(projectId, session), day, false);
  return { ok: true };
}

/**
 * 11:15 và 17:00: nhắc gửi báo cáo chủ nhà cho công trình đang chạy mà buổi đó CHƯA gửi.
 * Nhắn người phụ trách công trình + người đã chụp ghi nhanh trong buổi (Telegram, không có thì Zalo).
 */
export async function runClientReminder({ session, date, force } = {}) {
  const s = SESSION_LABEL[session] ? session : (hourVN(new Date().toISOString()) < 14 ? 'sang' : 'chieu');
  const day = isIsoDate(date) ? date : todayVN();
  if (!(await claimRun('client-reminder-' + s, day, force))) return { date: day, session: s, skipped: 'đã chạy hôm nay' };
  const projects = check(await db().from('v_projects').select('id, source, name, status, owner_id, owner_name').eq('source', 'construction'), 'đọc công trình') || [];
  const active = projects.filter(p => !['done', 'cancelled', 'todo'].includes(normStatus(p.status)));
  if (!active.length) return { date: day, session: s, reminded: [] };
  const logs = check(await db().from('daily_logs').select('project_id, entry_mode, created_at, engineer_id, photo_urls').eq('date', day), 'đọc nhật ký') || [];
  const sentRows = check(await db().from('ai_cron_runs').select('job, run_date').eq('run_date', day), 'đọc đã gửi') || [];
  const sent = new Set(sentRows.map(r => r.job).filter(j => String(j).startsWith('client-sent:')));
  const all = await listPeople();
  const people = peopleById(all);
  const out = [];
  for (const p of active) {
    if (sent.has(clientSentJob(p.id, s))) continue;
    const quick = logs.filter(l => l.project_id === p.id && (l.entry_mode === 'photo' || l.entry_mode === 'note') && (s === 'sang' ? hourVN(l.created_at) < 13 : hourVN(l.created_at) >= 13));
    const photos = quick.reduce((n, l) => n + (Array.isArray(l.photo_urls) ? l.photo_urls.length : 0), 0);
    let owner = p.owner_id;
    if (!owner && p.owner_name) { const m = matchPeople(all, p.owner_name); if (m.length === 1) owner = m[0].id; }
    const to = [...new Set([owner, ...quick.map(l => l.engineer_id)].filter(Boolean))];
    const text = quick.length
      ? `📣 ${p.name}: chưa gửi báo cáo chủ nhà ${SESSION_LABEL[s]} (đã có ${quick.length} ghi nhanh, ${photos} ảnh).\nMở app → Báo cáo → Khách → Gửi.`
      : `📣 ${p.name}: ${SESSION_LABEL[s]} chưa có ghi nhanh nào và chưa gửi báo cáo chủ nhà.\nMở app → Ghi nhanh chụp vài ảnh, rồi Báo cáo → Khách.`;
    const names = [];
    for (const id of to) {
      try { const r = await notifyPerson(id, text); if (!r.skipped) names.push(people.get(id)?.full_name || id); } catch { /* từng người */ }
    }
    out.push({ cong_trinh: p.name, ghi_nhanh: quick.length, da_nhac: names });
  }
  return { date: day, session: s, reminded: out };
}
