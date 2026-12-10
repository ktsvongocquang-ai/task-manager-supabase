// BOT ZALO CỦA DQH — chạy trên VPS Hostinger, cạnh Supabase (không cần mở cổng ra Internet).
//  - App ghi tin cần gửi vào bảng zalo_outbox  → bot gửi qua Zalo, ghi lại kết quả.
//  - Bot ghi trạng thái + mã QR vào zalo_bot_state → Admin xem và quét QR ngay trong app (trang /bot-zalo).
//  - Mã QR hết hạn thì tự xin mã mới. Phiên đăng nhập lưu trong system_settings (id = zalo_session).
//  - Tin nhắn riêng gửi tới bot được chuyển cho app (liên kết tài khoản), xác thực bằng khoá service của chính máy chủ.
// Biến môi trường: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (bắt buộc), APP_WEBHOOK (tuỳ chọn).
const { Zalo, ThreadType } = require('zca-js');
const { createClient } = require('@supabase/supabase-js');

const URL_ = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_ || !KEY) { console.error('Thiếu SUPABASE_URL hoặc SUPABASE_SERVICE_ROLE_KEY'); process.exit(1); }
const WEBHOOK = process.env.APP_WEBHOOK || 'https://sdqh.vercel.app/api/v1/zalo/webhook';
const db = createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });

let api = null;
const state = { status: 'Đang khởi động…', qr: null, logged_in: false, account: null };
async function publish(patch = {}) {
  Object.assign(state, patch);
  const { error } = await db.from('zalo_bot_state').upsert({ id: 1, ...state, updated_at: new Date().toISOString() });
  if (error) console.error('[state]', error.message);
}
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function loadSession() {
  const { data } = await db.from('system_settings').select('value').eq('id', 'zalo_session').maybeSingle();
  return data?.value || null;
}
const saveSession = v => db.from('system_settings').upsert({ id: 'zalo_session', value: v });
const clearSession = () => db.from('system_settings').delete().eq('id', 'zalo_session');

function listen() {
  api.listener.on('message', async m => {
    if (m.isGroup) return;
    const senderId = m.senderId, text = m.data?.content;
    if (!senderId || typeof text !== 'string' || !text) return;
    try {
      const r = await fetch(WEBHOOK, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY }, body: JSON.stringify({ sender_id: senderId, text }) });
      const j = await r.json().catch(() => ({}));
      if (j && j.reply_message) await api.sendMessage({ msg: j.reply_message }, senderId, ThreadType.User);
    } catch (e) { log('[webhook]', e.message); }
  });
  // Mất kết nối / bị đăng xuất → thoát để Docker khởi động lại, đăng nhập lại bằng phiên đã lưu (hoặc ra QR mới).
  for (const ev of ['closed', 'error']) api.listener.on(ev, e => { log('[listener ' + ev + ']', e?.message || e || ''); setTimeout(() => process.exit(1), 1500); });
  api.listener.start();
}

async function login() {
  const zalo = new Zalo();
  const session = await loadSession();
  if (session) {
    try {
      api = await zalo.login(session);
      await publish({ status: 'Đã đăng nhập', qr: null, logged_in: true });
      log('Đăng nhập bằng phiên đã lưu.'); listen(); return;
    } catch (e) {
      log('Phiên cũ hết hạn:', e.message);
      await clearSession();
    }
  }
  await publish({ status: 'Đang tạo mã QR…', qr: null, logged_in: false });
  api = await zalo.loginQR({}, async ev => {
    try {
      if (ev.type === 0) { await publish({ status: 'Chờ quét mã QR', qr: ev.data?.image || null, logged_in: false }); log('Có mã QR mới.'); }
      else if (ev.type === 1 || ev.type === 3) {      // hết hạn / bị từ chối → xin mã mới
        await publish({ status: ev.type === 1 ? 'Mã QR hết hạn, đang lấy mã mới…' : 'Bị từ chối trên điện thoại, đang lấy mã mới…', qr: null });
        setTimeout(() => process.exit(1), 300);   // thoát để Docker chạy lại → mã QR mới sau vài giây (gọn hơn retry của thư viện)
      }
      else if (ev.type === 2) await publish({ status: `Đã quét bởi ${ev.data?.display_name || 'tài khoản Zalo'} — bấm xác nhận trên điện thoại`, account: ev.data?.display_name || null });
      else if (ev.type === 4) { await saveSession(ev.data); log('Đã lưu phiên đăng nhập.'); }
    } catch (e) { log('[qr]', e.message); }
  });
  await publish({ status: 'Đã đăng nhập', qr: null, logged_in: true });
  log('Đăng nhập bằng QR xong.'); listen();
}

/** Gửi các tin đang chờ. Tin chờ quá 10 phút coi như hỏng (không gửi báo cáo cũ sau khi bot nằm lâu). */
let busy = false;
async function pump() {
  if (busy || !api || !state.logged_in) return;
  busy = true;
  try {
    const { data: rows, error } = await db.from('zalo_outbox').select('id, phone, message, created_at').eq('status', 'pending').order('id').limit(10);
    if (error) throw new Error(error.message);
    for (const r of rows || []) {
      const done = (status, err) => db.from('zalo_outbox').update({ status, error: err || null, sent_at: new Date().toISOString() }).eq('id', r.id);
      if (Date.now() - Date.parse(r.created_at) > 10 * 60 * 1000) { await done('expired', 'Quá 10 phút chưa gửi được'); continue; }
      try {
        const u = await api.findUser(r.phone);
        if (!u || !u.uid) { await done('error', 'Không tìm thấy số này trên Zalo'); continue; }
        await api.sendMessage({ msg: String(r.message).slice(0, 2000) }, u.uid, ThreadType.User);
        await done('sent'); log('Đã gửi tin #' + r.id);
      } catch (e) { await done('error', String(e.message || e).slice(0, 300)); log('[gửi #' + r.id + ']', e.message); }
      await new Promise(ok => setTimeout(ok, 1200));     // giãn nhịp, tránh bị Zalo coi là spam
    }
  } catch (e) { log('[pump]', e.message); }
  busy = false;
}

(async () => {
  await publish();
  setInterval(() => publish().catch(() => {}), 30_000);   // nhịp tim: app biết bot còn sống
  setInterval(pump, 2000);
  try { await login(); } catch (e) { log('Đăng nhập lỗi:', e.message); await publish({ status: 'Lỗi đăng nhập: ' + String(e.message).slice(0, 120), logged_in: false }); setTimeout(() => process.exit(1), 5000); }
})();
