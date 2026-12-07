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

export const appUrl = () => (process.env.APP_URL || 'https://dqh.vercel.app').replace(/\/$/, '');

// ── Link PDF lỗi dạng ngắn: /l/<công trình 22 ký tự>.<đội 6>.<hạn>.<chữ ký 16>.pdf (~80 ký tự cả link) ──
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const teamHash = team => (team === '*' ? '0' : crypto.createHash('sha256').update('dqh-team:' + String(team)).digest('base64url').slice(0, 6));

export function signLoi(projectId, team, days = 30) {
  if (!UUID.test(projectId)) throw new CoreError(400, 'Mã công trình không hợp lệ');
  const u = Buffer.from(projectId.replace(/-/g, ''), 'hex').toString('base64url');
  const body = `${u}.${teamHash(team)}.${Math.floor(Date.now() / 3600e3 + days * 24).toString(36)}`;
  return `${body}.${mac(body).slice(0, 16)}`;
}

export function verifyLoi(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 4) throw new CoreError(400, 'Link không hợp lệ');
  const body = parts.slice(0, 3).join('.'), want = mac(body).slice(0, 16);
  if (parts[3].length !== want.length || !crypto.timingSafeEqual(Buffer.from(parts[3]), Buffer.from(want))) throw new CoreError(403, 'Link không hợp lệ');
  if (parseInt(parts[2], 36) < Date.now() / 3600e3) throw new CoreError(410, 'Link đã hết hạn, xin link mới');
  const hex = Buffer.from(parts[0], 'base64url').toString('hex');
  if (hex.length !== 32) throw new CoreError(400, 'Link không hợp lệ');
  return { projectId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`, team: parts[1] };
}
