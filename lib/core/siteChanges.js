// QUÉT THAY ĐỔI MỖI 30 PHÚT → báo Zalo cho Admin / Quản lý thi công nếu có gì mới.
// Lỗi mới và ảnh đội sửa đã được báo ngay lúc xảy ra (siteNotify.js), nên bản quét này chỉ gom phần còn lại:
// hạng mục xong / đổi % / mới / đổi hạn, lỗi được đóng, ảnh–ghi chú mới. Lần quét đầu chỉ ghi mốc, không nhắn.
import { db, check } from './db.js';
import { fold, todayVN } from './text.js';
import { normStatus } from './status.js';
import { queueZalo, siteRecipients } from './siteNotify.js';
import { appUrl } from './share.js';

const ddmm = d => (d ? `${String(d).slice(8, 10)}/${String(d).slice(5, 7)}` : '—');
const GENERAL = 'loi-chung';

/** Chụp lại tình trạng công trình (thuần, nhỏ gọn để lưu). */
export function snapshotOf(tasks, logs, day) {
  const t = {};
  let open = 0, resolved = 0;
  for (const x of tasks || []) {
    if (Array.isArray(x.tags) && x.tags.includes(GENERAL)) { for (const i of Array.isArray(x.issues) ? x.issues : []) if (i?.status === 'RESOLVED') resolved++; else if (i) open++; continue; }
    t[x.id] = [String(x.name || '').slice(0, 80), Math.round(Number(x.progress || 0)), x.end_date || '', x.subcontractor || ''];
    for (const i of Array.isArray(x.issues) ? x.issues : []) { if (i?.status === 'RESOLVED') resolved++; else if (i) open++; }
  }
  const photos = (logs || []).reduce((n, l) => n + (Array.isArray(l.photo_urls) ? l.photo_urls.length : 0), 0);
  return { day, t, open, resolved, logs: (logs || []).length, photos };
}

/** So 2 lần chụp → các dòng thay đổi (thuần). Không có lần trước → []. */
export function diffSnap(prev, cur, max = 12) {
  if (!prev) return [];
  const lines = [];
  for (const [id, c] of Object.entries(cur.t)) {
    const p = prev.t?.[id];
    if (!p) { lines.push(`＋ Hạng mục mới: ${c[0]}${c[2] ? ' (hạn ' + ddmm(c[2]) + ')' : ''}`); continue; }
    if (c[1] >= 100 && p[1] < 100) lines.push(`✔ Xong: ${c[0]}`);
    else if (Math.abs(c[1] - p[1]) >= 10) lines.push(`↗ ${c[0]}: ${p[1]}% → ${c[1]}%`);
    if (c[2] !== p[2] && c[2] && p[2]) lines.push(`📅 Đổi hạn ${c[0]}: ${ddmm(p[2])} → ${ddmm(c[2])}`);
  }
  if (cur.resolved > (prev.resolved || 0)) lines.push(`🟢 Đã đóng ${cur.resolved - prev.resolved} lỗi (còn ${cur.open} mở)`);
  if (prev.day === cur.day && cur.photos > (prev.photos || 0)) lines.push(`📷 ${cur.photos - prev.photos} ảnh mới từ công trường`);
  return lines.slice(0, max).concat(lines.length > max ? [`… và ${lines.length - max} thay đổi nữa`] : []);
}

const hourVN = () => (new Date().getUTCHours() + 7) % 24;

/** Chạy mỗi 30 phút (6h–21h giờ VN). Mỗi công trình đang chạy: so với lần trước, có đổi thì nhắn. */
export async function runSiteChanges({ force } = {}) {
  const h = hourVN();
  if (!force && (h < 6 || h >= 21)) return { skipped: 'ngoài giờ làm việc' };
  const day = todayVN();
  const projects = (check(await db().from('v_projects').select('id, name, status').eq('source', 'construction'), 'đọc công trình') || [])
    .filter(p => !['done', 'cancelled', 'todo'].includes(normStatus(p.status)));
  const people = (await siteRecipients()).filter(p => /^(admin|quan ly thi cong)$/.test(fold(p.role || '')));
  const out = [];
  for (const p of projects) {
    const tasks = check(await db().from('construction_tasks').select('id, name, progress, end_date, subcontractor, tags, issues').eq('project_id', p.id), 'đọc hạng mục') || [];
    const logs = check(await db().from('daily_logs').select('photo_urls').eq('project_id', p.id).eq('date', day), 'đọc nhật ký') || [];
    const cur = snapshotOf(tasks, logs, day);
    const key = 'site_snap:' + String(p.id).slice(0, 8);
    const { data } = await db().from('system_settings').select('value').eq('id', key).maybeSingle();
    const lines = diffSnap(data?.value || null, cur);
    check(await db().from('system_settings').upsert({ id: key, value: cur }, { onConflict: 'id' }), 'lưu mốc quét');
    if (!lines.length) { out.push({ project: p.name, changes: 0 }); continue; }
    const text = [`🔔 ${p.name} — có thay đổi mới:`, ...lines, `Xem trong app: ${appUrl()}`].join('\n');
    const r = await queueZalo(people.map(x => x.zalo_user_id), text);
    out.push({ project: p.name, changes: lines.length, ...r });
  }
  return { day, projects: out };
}
