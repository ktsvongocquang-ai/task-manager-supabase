// Link chia sẻ có ký (không cần đăng nhập): người có link xem được đúng phần được ký, trong thời hạn.
import crypto from 'node:crypto';
import { CoreError } from './db.js';

const secret = () => {
  const s = process.env.SHARE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_SERVICE_ROLE_KEY;
  if (!s) throw new CoreError(500, 'Server thiếu SHARE_SECRET');
  return s;
};
const b64 = buf => Buffer.from(buf).toString('base64url');
const mac = body => crypto.createHmac('sha256', secret()).update('dqh-share:' + body).digest('base64url').slice(0, 22);

/** payload nhỏ gọn, VD { k: 'loi', p: projectId, t: 'Tổ sơn' }. Hết hạn sau `days` ngày. */
export function signShare(payload, days = 30) {
  const body = b64(JSON.stringify({ ...payload, e: Math.floor(Date.now() / 1000) + days * 86400 }));
  return `${body}.${mac(body)}`;
}

export function verifyShare(token, kind) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) throw new CoreError(400, 'Link không hợp lệ');
  const want = mac(body);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) throw new CoreError(403, 'Link không hợp lệ');
  let p;
  try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { throw new CoreError(400, 'Link không hợp lệ'); }
  if (kind && p.k !== kind) throw new CoreError(403, 'Link không hợp lệ');
  if (!p.e || p.e < Date.now() / 1000) throw new CoreError(410, 'Link đã hết hạn, xin link mới');
  return p;
}

export const appUrl = () => (process.env.APP_URL || 'https://sdqh.vercel.app').replace(/\/$/, '');

// ── Link PDF lỗi siêu ngắn: /l/<8 ký tự công trình><5 ký tự đội><10 ký tự chữ ký>.pdf (~52 ký tự cả link) ──
// Không ghi hạn để link gọn và dùng lâu dài; muốn thu hồi mọi link thì đổi SHARE_SECRET.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const teamHash = team => (team === '*' ? '00000' : crypto.createHash('sha256').update('dqh-team:' + String(team)).digest('base64url').slice(0, 5));

export function signLoi(projectId, team) {
  if (!UUID.test(projectId)) throw new CoreError(400, 'Mã công trình không hợp lệ');
  const body = projectId.slice(0, 8).toLowerCase() + teamHash(team);
  return body + mac(body).slice(0, 10);
}

/** Trả { idPrefix (8 ký tự đầu id công trình), team (mã băm đội, '00000' = mọi đội) }. */
export function verifyLoi(token) {
  const t = String(token || '');
  if (!/^[0-9a-f]{8}[\w-]{15}$/.test(t)) throw new CoreError(400, 'Link không hợp lệ');
  const body = t.slice(0, 13), sig = t.slice(13), want = mac(body).slice(0, 10);
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) throw new CoreError(403, 'Link không hợp lệ');
  return { idPrefix: body.slice(0, 8), team: body.slice(8) };
}
