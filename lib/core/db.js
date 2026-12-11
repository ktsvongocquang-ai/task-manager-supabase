// Kết nối Supabase phía server (service role). CHỈ import từ api/ hoặc lib/, không bao giờ từ src/.
import { createClient } from '@supabase/supabase-js';

export class CoreError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

let client;
export function db() {
  if (client) return client;
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  // Tên cũ VITE_SUPABASE_SERVICE_ROLE_KEY vẫn đọc được ở server (process.env), không lọt vào bản web vì frontend không còn tham chiếu import.meta.env tới nó.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new CoreError(500, 'Server thiếu SUPABASE_URL hoặc SUPABASE_SERVICE_ROLE_KEY');
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

// Cho phép test thay client giả.
export function _setDbForTest(fake) { client = fake; }

export function check({ data, error }, what) {
  if (error) throw new CoreError(500, `Lỗi khi ${what}: ${error.message}`, error.details || error.hint);
  return data;
}

/**
 * Báo các máy đang mở công trình này "có thay đổi" để chúng tải lại ngay (kênh phát tin Realtime, gửi qua HTTP).
 * Không bao giờ làm hỏng hay làm chậm yêu cầu chính: tối đa 1,5 giây, lỗi thì bỏ qua (app còn tự tải 20 giây/lần).
 */
export async function announceProject(projectId) {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !projectId) return;
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 1500);
  try {
    await fetch(`${url.replace(/\/$/, '')}/realtime/v1/api/broadcast`, { method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
      body: JSON.stringify({ messages: [{ topic: 'dqh-proj-' + String(projectId).slice(0, 8).toLowerCase(), event: 'changed', payload: {} }] }) });
  } catch { /* bỏ qua */ } finally { clearTimeout(tm); }
}
