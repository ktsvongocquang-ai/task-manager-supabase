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

// App lưu mỗi người 1 mã Zalo: số điện thoại (bot cũ) hoặc uid. Tin đến chỉ có uid → đổi về đúng mã app đang lưu để app nhận ra người nhắn.
const isPhone = v => /^(\+?84|0)\d{8,10}$/.test(String(v));
const uidToStored = new Map();
let mapAt = 0;
async function storedIdOf(uid) {
  uid = String(uid);
  if (uidToStored.has(uid)) return uidToStored.get(uid);
  const { data: exact } = await db.from('profiles').select('zalo_user_id').eq('zalo_user_id', uid).limit(1);
  if (exact && exact.length) { uidToStored.set(uid, uid); return uid; }
  if (Date.now() - mapAt > 10 * 60 * 1000) {          // dò lại tối đa 10 phút/lần: tránh hỏi Zalo liên tục khi người lạ nhắn
    mapAt = Date.now();
    const { data: rows } = await db.from('profiles').select('zalo_user_id').not('zalo_user_id', 'is', null);
    const known = new Set(uidToStored.values());
    for (const r of rows || []) {
      const v = String(r.zalo_user_id);
      if (!isPhone(v) || known.has(v)) continue;
      try { const u = await api.findUser(v); if (u && u.uid) uidToStored.set(String(u.uid), v); } catch (e) { /* số không có Zalo */ }
      await new Promise(ok => setTimeout(ok, 500));
    }
  }
  return uidToStored.get(uid) || uid;
}

function listen() {
  api.listener.on('message', async m => {
    if (m.type !== ThreadType.User || m.isSelf) return;       // chỉ tin nhắn riêng; không bao giờ trả lời trong nhóm
    const senderId = m.data?.uidFrom || m.threadId, text = m.data?.content;
    if (!senderId || senderId === '0' || typeof text !== 'string' || !text.trim()) return;
    try {
      const sender = await storedIdOf(senderId);
      const r = await fetch(WEBHOOK, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY }, body: JSON.stringify({ sender_id: sender, text }), signal: AbortSignal.timeout(55000) });
      const j = await r.json().catch(() => ({}));
      if (j && j.reply_message) await api.sendMessage({ msg: String(j.reply_message).slice(0, 2000) }, m.threadId, ThreadType.User);
      if (j && Array.isArray(j.reply_files) && j.reply_files.length) {
        try { const attachments = await loadFiles(j.reply_files); if (attachments.length) await api.sendMessage({ msg: '', attachments }, m.threadId, ThreadType.User); }
        catch (e) { log('[tệp trả lời]', e.message); await api.sendMessage({ msg: 'Không gửi được tệp đính kèm: ' + String(e.message).slice(0, 150) }, m.threadId, ThreadType.User).catch(() => {}); }
      }
      log('Trả lời tin đến' + (sender === String(senderId) ? ' (chưa khớp tài khoản app)' : ''));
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

/** Kích thước ảnh JPEG/PNG đọc từ phần đầu tệp (Zalo cần rộng × cao khi gửi ảnh). */
function imageSize(b) {
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return { width: 1280, height: 960 };
}
/** Tải các tệp đính kèm (ảnh, PDF) về bộ nhớ: tối đa 6 tệp, mỗi tệp ≤ 20 MB. */
async function loadFiles(files) {
  const out = [];
  for (const f of (Array.isArray(files) ? files : []).slice(0, 6)) {
    const url = typeof f === 'string' ? f : f && f.url;
    if (!/^https:\/\//.test(url || '')) throw new Error('Tệp đính kèm phải là link https');
    const r = await fetch(url, { signal: AbortSignal.timeout(45000) });
    if (!r.ok) throw new Error('Không tải được tệp đính kèm (' + r.status + ')');
    const data = Buffer.from(await r.arrayBuffer());
    if (data.length > 20 * 1024 * 1024) throw new Error('Tệp đính kèm quá 20 MB');
    const type = (r.headers.get('content-type') || '').split(';')[0];
    const ext = type === 'application/pdf' ? 'pdf' : type === 'image/png' ? 'png' : /^image\//.test(type) ? 'jpg' : (new URL(url).pathname.split('.').pop() || 'bin').toLowerCase().slice(0, 5);
    let name = String((typeof f === 'object' && f.name) || decodeURIComponent(new URL(url).pathname.split('/').pop() || 'tep')).replace(/[\\/:*?"<>|]/g, ' ').slice(0, 80);
    if (!name.toLowerCase().endsWith('.' + ext)) name = name.replace(/\.[a-z0-9]{1,5}$/i, '') + '.' + ext;
    const metadata = { totalSize: data.length };
    if (ext === 'jpg' || ext === 'png' || ext === 'jpeg') Object.assign(metadata, imageSize(data));
    out.push({ data, filename: name, metadata });
  }
  return out;
}

/** Gửi các tin đang chờ. Tin chờ quá 10 phút coi như hỏng (không gửi báo cáo cũ sau khi bot nằm lâu). */
let busy = false;
async function pump() {
  if (busy || !api || !state.logged_in) return;
  busy = true;
  try {
    const { data: rows, error } = await db.from('zalo_outbox').select('*').eq('status', 'pending').order('id').limit(10);
    if (error) throw new Error(error.message);
    for (const r of rows || []) {
      const done = (status, err) => db.from('zalo_outbox').update({ status, error: err || null, sent_at: new Date().toISOString() }).eq('id', r.id);
      if (Date.now() - Date.parse(r.created_at) > 10 * 60 * 1000) { await done('expired', 'Quá 10 phút chưa gửi được'); continue; }
      try {
        // Mã lưu là số điện thoại → tra uid; đã là uid (liên kết bằng cách nhắn email cho bot) → dùng thẳng.
        const u = isPhone(r.phone) ? await api.findUser(r.phone) : { uid: String(r.phone) };
        if (!u || !u.uid) { await done('error', 'Không tìm thấy số này trên Zalo'); continue; }
        if (isPhone(r.phone)) uidToStored.set(String(u.uid), String(r.phone));
        const attachments = await loadFiles(r.files);
        const msg = String(r.message || '').slice(0, 2000);
        // Chữ đi trước, tệp đi sau: Zalo hiện chú thích kèm ảnh không ổn định, gửi tách ra thì người nhận luôn đọc được chữ.
        if (msg.trim()) await api.sendMessage({ msg }, u.uid, ThreadType.User);
        if (attachments.length) await api.sendMessage({ msg: '', attachments }, u.uid, ThreadType.User);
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
