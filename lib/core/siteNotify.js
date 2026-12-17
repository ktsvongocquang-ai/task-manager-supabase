// BÁO ZALO CHO KHỐI THI CÔNG khi có việc cần xử lý (không đợi trả lời, không chặn người dùng).
//   · Đội gửi ảnh đã sửa → giám sát + Admin nhận tin "chờ kiểm".
// Tin nằm trong hàng chờ zalo_outbox, bot Zalo trên VPS gửi. Bot tắt / chưa đăng nhập thì bỏ qua, không lỗi.
import { db } from './db.js';
import { fold } from './text.js';
import { appUrl } from './share.js';
import { zaloBotState } from './notify.js';

const SITE_ROLES = /^(admin|quan ly thi cong|giam sat|thi cong)$/;
const WINDOW_MS = 10 * 60_000;     // cùng 1 đội gửi dồn dập: 2 tin đầu báo riêng, từ tin thứ 3 gom thành 1 tin
const MAX_SINGLE = 2;

/** Người nhận: Admin + khối thi công đã liên kết Zalo (số điện thoại ở hồ sơ). */
export async function siteRecipients() {
  const { data } = await db().from('profiles').select('id, full_name, role, zalo_user_id');
  return (data || []).filter(p => p.zalo_user_id && SITE_ROLES.test(fold(p.role || '')));
}

/** Đưa tin vào hàng chờ, không đợi bot gửi xong. */
export async function queueZalo(phones, text) {
  const st = await zaloBotState().catch(() => null);
  if (!st || !st.alive || !st.logged_in) return { queued: 0, reason: 'bot Zalo chưa sẵn sàng' };
  const uniq = [...new Set(phones.map(String))];
  if (!uniq.length) return { queued: 0 };
  const { error } = await db().from('zalo_outbox').insert(uniq.map(phone => ({ phone, message: String(text).slice(0, 1900) })));
  return error ? { queued: 0, reason: error.message } : { queued: uniq.length };
}

/** Đếm số lần 1 đội báo sửa trong cửa sổ 10 phút để biết gửi tin riêng hay gom. */
async function bump(key, now = Date.now()) {
  const { data } = await db().from('system_settings').select('value').eq('id', key).maybeSingle();
  const v = data?.value;
  const fresh = !v || now - Number(v.at || 0) > WINDOW_MS;
  const n = fresh ? 1 : Number(v.n || 0) + 1;
  await db().from('system_settings').upsert({ id: key, value: { at: fresh ? now : v.at, n } }, { onConflict: 'id' });
  return n;
}

/** Nội dung tin (thuần, có test). */
export function fixText({ team, code, title, project, n, link }) {
  if (n > MAX_SINGLE) return `✅ ${team || 'Đội'} vừa gửi thêm ảnh sửa lỗi (đã ${n} lỗi trong ít phút)${project ? ' — ' + project : ''}.\nMở app → Lỗi để kiểm: ${link}`;
  return `✅ ${team || 'Đội'} báo đã sửa ${code}${title ? ' «' + String(title).slice(0, 60) + '»' : ''}${project ? ' — ' + project : ''}.\nChờ giám sát kiểm tại chỗ. Mở app → Lỗi: ${link}`;
}

export async function notifyFixReported({ projectId, team, code, title }) {
  const n = await bump(`notify_fix:${String(projectId).slice(0, 8)}:${fold(team || '')}`);
  if (n > MAX_SINGLE + 1) return { skipped: 'đã gom' };               // sau tin gom đầu tiên thì im lặng tới hết cửa sổ
  const { data: pr } = await db().from('construction_projects').select('name').eq('id', projectId).maybeSingle();
  let people = await siteRecipients();
  // Admin chỉ nhận bản gom 30 phút (siteChanges.js), không nhận tin lẻ. Riêng đội tên "Test…": chỉ báo Admin để thử luồng.
  const isTest = /^test/i.test(String(team || '').trim());
  people = people.filter(p => (fold(p.role || '') === 'admin') === isTest);
  return queueZalo(people.map(p => p.zalo_user_id), fixText({ team, code, title, project: pr?.name || '', n, link: appUrl() }));
}

/** Nội dung tin "có người ghi lỗi mới" (thuần, có test). teams: tên đội của từng lỗi vừa lưu. */
export function newDefectText({ actor, teams, project, n, link }) {
  const count = {};
  for (const t of teams) { const k = String(t || '').trim() || 'chưa rõ đội'; count[k] = (count[k] || 0) + 1; }
  const parts = Object.entries(count).map(([k, v]) => `${k} (${v})`).join(', ');
  const total = teams.length;
  if (n > MAX_SINGLE) return `🔴 ${actor || 'Giám sát'} vừa ghi thêm lỗi mới liên tục${project ? ' — ' + project : ''}.\nMở app → Lỗi để xem: ${link}`;
  return `🔴 ${actor || 'Giám sát'} vừa ghi ${total} lỗi mới${project ? ' — ' + project : ''}.\nĐội: ${parts}.\nMở app → Lỗi: ${link}`;
}

/** Có người ghi lỗi mới → báo Admin + Quản lý thi công (trừ chính người ghi). Đội tên "Test…" thì báo cả người ghi để thử. */
export async function notifyNewDefects({ projectId, actorId, actorName, teams }) {
  if (!Array.isArray(teams) || !teams.length) return { skipped: 'không có lỗi' };
  if (!teams.some(t => /^test/i.test(String(t || '').trim()))) return { skipped: 'lỗi mới nằm trong bản gom 30 phút' };   // tin ngay chỉ dùng để thử với đội Test
  const n = await bump(`notify_new:${String(projectId).slice(0, 8)}:${String(actorId || '').slice(0, 8)}`);
  if (n > MAX_SINGLE + 1) return { skipped: 'đã gom' };
  const { data: pr } = await db().from('construction_projects').select('name').eq('id', projectId).maybeSingle();
  const test = teams.some(t => /^test/i.test(String(t || '').trim()));
  const people = (await siteRecipients()).filter(p => /^(admin|quan ly thi cong)$/.test(fold(p.role || '')) && (test || p.id !== actorId));
  return queueZalo(people.map(p => p.zalo_user_id), newDefectText({ actor: actorName, teams, project: pr?.name || '', n, link: appUrl() }));
}

/** Gọi trong luồng chính nhưng tối đa ~3 giây, lỗi nuốt hết: báo tin không bao giờ làm hỏng việc chính. */
export async function notifySafe(fn) {
  try { await Promise.race([fn(), new Promise(ok => setTimeout(ok, 3000))]); } catch { /* bỏ qua */ }
}
