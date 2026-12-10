// LỆNH NHẮN CHO BOT ZALO (không qua AI): nhắn 1 từ ngắn → bot trả số liệu công trình ngay.
//   bc · trễ · lỗi · tuần · ảnh · ?      — thêm tên công trình phía sau để lọc, ví dụ "trễ trang".
// Chỉ trả lời tài khoản Zalo đã liên kết với app và thuộc khối thi công (hoặc Admin).
import { db, check } from './db.js';
import { fold, todayVN, addDays } from './text.js';
import { normStatus } from './status.js';
import { resolveSender } from './people.js';
import { ceoBrief } from './ceoBrief.js';
import { listDefects, defectPdfUrl } from './defects.js';

const ddmm = d => `${String(d).slice(8, 10)}/${String(d).slice(5, 7)}`;
const isDone = t => normStatus(t.status) === 'done' || Number(t.progress || 0) >= 100;
const daysLate = (end, today) => Math.round((Date.parse(today) - Date.parse(end)) / 86400000);
const planOf = tasks => { const s = tasks.filter(t => Array.isArray(t.tags) && (t.tags.includes('sheet') || t.tags.includes('app'))); return s.length ? s : tasks; };

export const HELP_TEXT = [
  'Trợ lý công trường DQH — nhắn 1 từ:',
  '• bc — báo cáo hôm nay',
  '• trễ — hạng mục đang trễ',
  '• tuần — mục tiêu tuần này',
  '• lỗi — lỗi đang mở theo đội (kèm PDF)',
  '• ảnh — ảnh công trường hôm nay',
  'Thêm tên công trình để lọc, ví dụ: "trễ trang".',
].join('\n');

const WORDS = [
  ['help', /^(\?|help|menu|lenh|huong dan|hd|hi|hello|chao|alo)$/],
  ['bc', /^(bc|bao cao|bao cao (hom nay|toi|ngay))$/],
  ['tre', /^(tre|tre han|cham|cham tien do)$/],
  ['tuan', /^(tuan|muc tieu|muc tieu tuan|tuan nay)$/],
  ['loi', /^(loi|defect|loi mo|ds loi|danh sach loi)$/],
  ['anh', /^(anh|hinh|hinh anh|anh hom nay|hinh hom nay)$/],
];

/** "Trễ Trang" → { cmd: 'tre', q: 'trang' }. Không phải lệnh → null. */
export function parseCommand(text) {
  if (/[?？]/.test(String(text || '')) && String(text).trim() !== '?') return null;     // câu hỏi → để AI trả lời, không ép thành lệnh
  const s = fold(String(text || '')).replace(/[.!,;:]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 60) return null;
  for (const [cmd, re] of WORDS) if (re.test(s)) return { cmd, q: '' };
  // lệnh + tên công trình: thử cắt dần từ cuối
  const parts = s.split(' ');
  for (let k = Math.min(3, parts.length - 1); k >= 1; k--) {
    const head = parts.slice(0, k).join(' '), q = parts.slice(k).join(' ');
    for (const [cmd, re] of WORDS) if (cmd !== 'help' && re.test(head) && q.length <= 30 && q.split(' ').length <= 3) return { cmd, q };
  }
  return null;
}

/** Hạng mục trễ của 1 công trình (thuần). */
export function lateText(name, tasks, today, max = 12) {
  const late = planOf(tasks).filter(t => t.end_date && t.end_date < today && !isDone(t)).sort((a, b) => String(a.end_date).localeCompare(String(b.end_date)));
  if (!late.length) return `🏗 ${name}: không có hạng mục trễ.`;
  const lines = [`🏗 ${name} — ${late.length} hạng mục trễ`];
  for (const t of late.slice(0, max)) lines.push(`• ${t.name} — trễ ${daysLate(t.end_date, today)} ngày (hạn ${ddmm(t.end_date)}), xong ${Number(t.progress || 0)}%${t.subcontractor ? ' · ' + t.subcontractor : ''}`);
  if (late.length > max) lines.push(`… và ${late.length - max} hạng mục nữa (xem tab Tiến độ trong app).`);
  return lines.join('\n');
}

/** Mục tiêu tuần của 1 công trình (thuần): việc đến hạn trong tuần + việc trễ dồn sang. */
export function weekText(name, tasks, today, max = 12) {
  const plan = planOf(tasks);
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const from = addDays(today, -dow), to = addDays(from, 6);
  const due = plan.filter(t => t.end_date && t.end_date >= from && t.end_date <= to);
  const carried = plan.filter(t => t.end_date && t.end_date < from && !isDone(t));
  const done = due.filter(isDone), todo = [...carried, ...due.filter(t => !isDone(t))].sort((a, b) => String(a.end_date).localeCompare(String(b.end_date)));
  const lines = [`🏗 ${name} — tuần ${ddmm(from)}–${ddmm(to)}: ${done.length}/${due.length + carried.length} xong`];
  for (const t of todo.slice(0, max)) lines.push(`• ${t.name} — ${Number(t.progress || 0)}%, hạn ${ddmm(t.end_date)}${t.end_date < today ? ' (trễ)' : ''}`);
  if (todo.length > max) lines.push(`… còn ${todo.length - max} việc nữa.`);
  if (!todo.length && due.length) lines.push('Tuần này đã xong hết.');
  return lines.join('\n');
}

async function sites(q) {
  const projects = check(await db().from('v_projects').select('id, source, name, status').eq('source', 'construction'), 'đọc công trình') || [];
  let active = projects.filter(p => !['done', 'cancelled'].includes(normStatus(p.status)));
  if (q) { const hit = active.filter(p => fold(p.name).includes(q)); if (!hit.length) return { none: active.map(p => p.name) }; active = hit; }
  return { active };
}
async function tasksOf(ids) {
  return check(await db().from('construction_tasks').select('id, name, project_id, status, progress, end_date, tags, subcontractor').in('project_id', ids).limit(5000), 'đọc hạng mục') || [];
}
/** Người hỏi không nêu tên → chỉ lấy công trình đã nối Sheet (đang theo dõi tiến độ); không có cái nào nối thì lấy hết. */
function aliveOnly(active, tasks, q) {
  if (q) return active;
  const linked = active.filter(p => tasks.some(t => t.project_id === p.id && Array.isArray(t.tags) && t.tags.includes('sheet')));
  return linked.length ? linked : active;
}

const SITE_ROLES = /^(admin|quan ly thi cong|giam sat|thi cong)$/;

/** Chạy lệnh. Trả { text, files? } (files: [{url,name}] để bot gửi kèm). */
export async function runCommand({ cmd, q }, today = todayVN()) {
  if (cmd === 'help') return { text: HELP_TEXT };
  if (cmd === 'bc') { const r = await ceoBrief({ date: today }); return { text: r.text.replace('🌙 BÁO CÁO TỐI', '📋 BÁO CÁO LÚC NÀY') }; }
  const s = await sites(q);
  if (s.none) return { text: `Không thấy công trình nào tên "${q}". Đang chạy: ${s.none.join(', ') || '(không có)'}.` };
  if (!s.active.length) return { text: 'Không có công trình đang chạy.' };
  const ids = s.active.map(p => p.id);

  if (cmd === 'tre' || cmd === 'tuan') {
    const tasks = await tasksOf(ids);
    const list = aliveOnly(s.active, tasks, q);
    const fn = cmd === 'tre' ? lateText : weekText;
    return { text: list.map(p => fn(p.name, tasks.filter(t => t.project_id === p.id), today)).join('\n\n') };
  }
  if (cmd === 'loi') {
    const parts = [], files = [];
    for (const p of s.active) {
      const r = await listDefects({ project: p.id, status: 'open' }).catch(() => null);
      if (!r || !r.so_loi) continue;
      parts.push(r.text);
      if (files.length < 3) files.push({ url: defectPdfUrl(p.id, '*'), name: `Loi ${p.name}.pdf` });
    }
    return parts.length ? { text: parts.join('\n\n').slice(0, 1900), files } : { text: 'Không có lỗi nào đang mở.' };
  }
  if (cmd === 'anh') {
    const logs = check(await db().from('daily_logs').select('project_id, date, notes, work_item, photo_urls, created_at').in('project_id', ids).eq('date', today).limit(500), 'đọc ảnh hôm nay') || [];
    const name = new Map(s.active.map(p => [p.id, p.name]));
    const all = logs.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .flatMap(l => (Array.isArray(l.photo_urls) ? l.photo_urls : []).filter(u => /^https:\/\//.test(u)).map(u => ({ url: u, name: `${name.get(l.project_id) || 'Cong trinh'} ${ddmm(today).replace('/', '-')}.jpg`, pid: l.project_id })));
    if (!all.length) return { text: 'Hôm nay chưa có ảnh nào được ghi.' };
    const per = new Map(); for (const a of all) per.set(a.pid, (per.get(a.pid) || 0) + 1);
    return { text: `📷 Ảnh hôm nay ${ddmm(today)}: ${[...per].map(([id, n]) => `${name.get(id)} ${n} ảnh`).join(', ')}.${all.length > 6 ? ' Gửi 6 ảnh mới nhất, còn lại xem trong app.' : ''}`,
      files: all.slice(0, 6).map(({ url, name: n }) => ({ url, name: n })) };
  }
  return { text: HELP_TEXT };
}

/**
 * Tin nhắn riêng gửi tới bot Zalo. Trả { text, files? } nếu xử lý được bằng lệnh, null nếu không (để phần liên kết tài khoản / AI xử lý).
 * helpFallback: người đã liên kết nhắn câu không phải lệnh → trả bảng lệnh (dùng khi AI đang tắt).
 */
export async function handleZaloCommand({ senderId, text, helpFallback = false }) {
  const msg = String(text || '').trim();
  if (!senderId || !msg || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(msg)) return null;      // email = liên kết tài khoản
  const parsed = parseCommand(msg);
  if (!parsed && !helpFallback) return null;
  let person;
  try { person = await resolveSender(`zalo:${senderId}`); } catch (e) { if (e?.status === 403 || e?.status === 404) return null; throw e; }
  if (!SITE_ROLES.test(fold(person.role || ''))) return parsed ? { text: 'Các lệnh công trường chỉ dành cho Admin và khối thi công.' } : null;
  if (!parsed) return { text: 'Mình chưa hiểu câu này.\n\n' + HELP_TEXT };
  try { return await runCommand(parsed); } catch (e) { return { text: 'Không lấy được số liệu: ' + (e?.message || e) }; }
}
