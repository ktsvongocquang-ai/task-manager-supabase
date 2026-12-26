// /api/v1/* — lớp API duy nhất cho trợ lý AI (+ /api/mcp và /api/send-telegram qua rewrites trong vercel.json).
// Logic nằm ở lib/core; file này chỉ định tuyến, xác thực, giới hạn tần suất.
//
//  GET   /api/v1/health
//  GET   /api/v1/projects                       ?q&source&include_closed
//  GET   /api/v1/projects/:source/:id/status
//  GET   /api/v1/tasks                          ?assignee&project&source&status&overdue&due_before&due_after&limit
//  POST  /api/v1/tasks                          {title, project, assignee, due_date, start_date, priority, description}
//  PATCH /api/v1/tasks/:source/:id              {status, progress_pct, assignee, due_date, title, note}
//  POST  /api/v1/logs                           {content, kind, project, title, log_date, is_issue}
//  GET   /api/v1/logs/search                    ?q&project&from&to&kind&issues_only&limit
//  GET   /api/v1/reports/daily|weekly|overdue   ?date&assignee | ?week_of
//  POST  /api/mcp                               MCP (JSON-RPC, Streamable HTTP, không trạng thái)
//  POST  /api/send-telegram                     (app nội bộ, cần đăng nhập)
//  GET   /api/v1/cron/morning-brief|diary-reminder|daily-report|weekly-report   (Vercel Cron, header Bearer CRON_SECRET)
//  POST  /api/v1/zalo/webhook        bot Zalo (Render) {sender_id,text} -> {reply_message}; Zalo OA event user_send_text
//  POST  /api/v1/telegram/webhook    Telegram Bot API (header X-Telegram-Bot-Api-Secret-Token)
//
// Xác thực AI: Authorization: Bearer dqh_...  (tạo bằng: node scripts/create-ai-key.mjs)
import { CoreError } from '../lib/core/db.js';
import { authenticateApiKey, authenticateUser, requireScope, audit } from '../lib/core/auth.js';
import { listProjects, projectStatus } from '../lib/core/projects.js';
import { listTasks, createTask, updateTask } from '../lib/core/tasks.js';
import { addLog, searchLogs } from '../lib/core/logs.js';
import { reportDaily, reportWeekly, reportOverdue } from '../lib/core/reports.js';
import { handleMcp } from '../lib/core/mcp.js';
import { sendTelegram } from '../lib/core/notify.js';
import { transcribeAudio } from '../lib/core/stt.js';
import crypto from 'node:crypto';
import { db } from '../lib/core/db.js';
import { runDiaryReminder, runDailyReport, runWeeklyReport, runMorningBrief, runClientReminder, markClientSent } from '../lib/core/cron.js';
import { handleChatMessage, chatAsPerson } from '../lib/core/chat.js';
import { syncAccounting } from '../lib/core/accounting.js';
import { sendZaloText, sendTelegramText } from '../lib/core/notify.js';
import { notifyNewDefects, notifySafe } from '../lib/core/siteNotify.js';
import { runSiteChanges } from '../lib/core/siteChanges.js';
import { verifySheet, syncFromSheet, sheetScript, getSheetLink, setSheetLink, pingSheet } from '../lib/core/sheetSync.js';
import { verifyLoi } from '../lib/core/share.js';
import { ceoBrief, runCeoBrief } from '../lib/core/ceoBrief.js';
import { notifyPerson, zaloBotState } from '../lib/core/notify.js';
import { defectBoard, reportFixedFromBoard, defectBoardUrl, defectPdfUrl } from '../lib/core/defects.js';
import { handleZaloCommand, parseCommand, runCommand, HELP_TEXT } from '../lib/core/zaloCommands.js';

// ── Giới hạn tần suất cơ bản theo khoá/IP (bộ nhớ của từng instance) ──
const WINDOW_MS = 60_000;
const LIMIT = Number(process.env.AI_API_RATE_LIMIT || 120);
const hits = new Map();
function limited(id) {
  const now = Date.now();
  const r = hits.get(id);
  if (!r || now > r.reset) { hits.set(id, { n: 1, reset: now + WINDOW_MS }); return false; }
  r.n++;
  if (hits.size > 5000) for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
  return r.n > LIMIT;
}

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(obj === undefined ? '' : JSON.stringify(obj));
}

/** Khung trang web (index.html) nhớ tạm 1 phút để chèn tiêu đề cho link lỗi của đội */
const pageShell = { html: '', at: 0 };

async function readJson(req, max = 256 * 1024) {
  if (req.body !== undefined && req.body !== null && req.body !== '') {
    if (typeof req.body === 'string') return JSON.parse(req.body);
    if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString('utf8'));
    return req.body;
  }
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new CoreError(413, 'Dữ liệu quá lớn'); chunks.push(c); }
  const t = Buffer.concat(chunks).toString('utf8');
  return t ? JSON.parse(t) : {};
}

/** Lấy đường dẫn con: hỗ trợ cả URL gốc (/api/v1/tasks) lẫn rewrite (?__path=tasks). */
export function routeOf(req) {
  const u = new URL(req.url || '/', 'http://x');
  const viaQuery = u.searchParams.get('__path');
  let p = viaQuery != null ? viaQuery : u.pathname;
  if (viaQuery == null) {
    if (p.startsWith('/api/v1')) p = p.slice('/api/v1'.length);
    else if (p === '/api/mcp') p = 'mcp';
    else if (p === '/api/send-telegram') p = 'notify/telegram';
  }
  u.searchParams.delete('__path');
  return { parts: p.split('/').filter(Boolean), query: Object.fromEntries(u.searchParams) };
}

const bool = v => v === true || v === 'true' || v === '1';

export default async function handler(req, res) {
  const method = req.method || 'GET';
  const { parts, query } = routeOf(req);
  const route = parts.join('/');
  try {
    if (method === 'OPTIONS') return send(res, 204);
    if (route === 'health' || route === '') return send(res, 200, { ok: true, service: 'dqh-ai-api', version: 1 });

    // App nội bộ: gửi Telegram (cần người dùng đăng nhập).
    if (route === 'notify/telegram') {
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      const user = await authenticateUser(req);
      if (limited('u:' + user.id)) return send(res, 429, { error: 'Gửi quá nhiều, thử lại sau 1 phút' });
      const b = await readJson(req);
      return send(res, 200, await sendTelegram({ userId: b.userId, message: b.message, taskUrl: b.taskUrl }));
    }

    // App nội bộ: gửi Zalo qua bot (cần đăng nhập; chỉ gửi tới người có trong danh sách nhân sự).
    if (route === 'notify/zalo') {
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      const user = await authenticateUser(req);
      if (limited('u:' + user.id)) return send(res, 429, { error: 'Gửi quá nhiều, thử lại sau 1 phút' });
      const b = await readJson(req);
      const to = String(b?.to || '').trim(), message = String(b?.message || '').trim();
      if (!to || !message) return send(res, 400, { error: 'Thiếu người nhận hoặc nội dung' });
      const { data: known } = await db().from('profiles').select('id').eq('zalo_user_id', to).limit(1);
      if (!known?.length) return send(res, 403, { error: 'Người nhận không có trong danh sách nhân sự' });
      await sendZaloText(to, message, 'bot');
      return send(res, 200, { success: true });
    }

    // Kênh chat: Zalo (bot Render hoặc OA) và Telegram -> cùng một "bộ não" lib/core/chat.js
    if (route === 'zalo/webhook') {
      if (method === 'GET') return send(res, 200, { ok: true });
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      const b = await readJson(req);
      if (b?.event_name) { // Zalo OA
        if (b.event_name !== 'user_send_text') return send(res, 200, { ok: true });
        const uid = b.sender?.id, text = b.message?.text;
        if (uid && text) {
          const ai = String(process.env.ZALO_AI_REPLY || '').toLowerCase() === 'on';
          const reply = await handleChatMessage({ channel: 'zalo', senderId: uid, text, ai }).catch(e => 'Lỗi: ' + e.message);
          await sendZaloText(uid, reply, 'oa').catch(e => console.error('[zalo oa reply]', e.message));
        }
        return send(res, 200, { error: 0, message: 'Success' });
      }
      const secret = process.env.ZALO_BOT_SECRET;
      // Bot trên VPS xác thực bằng khoá service của chính máy chủ dữ liệu (nó vốn giữ khoá đó), bot cũ dùng x-bot-secret.
      const svc = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_SERVICE_ROLE_KEY || '';
      const got = String(req.headers?.authorization || '');
      const fromVps = !!svc && got.length === svc.length + 7 && crypto.timingSafeEqual(Buffer.from(got), Buffer.from('Bearer ' + svc));
      if (!fromVps && secret && req.headers?.['x-bot-secret'] !== secret) return send(res, 401, { error: 'Sai ZALO_BOT_SECRET' });
      const senderId = b?.sender_id ?? b?.senderId ?? b?.phone, text = b?.text ?? b?.message;
      if (!senderId || !text) return send(res, 400, { error: 'Thiếu sender_id hoặc text' });
      // Trả lời bằng AI đã chuyển sang Javis. Bot Zalo (Render) chỉ còn gửi nhắc việc/báo cáo;
      // tin nhắn tới chỉ dùng để liên kết tài khoản (gửi email). Bật lại AI: ZALO_AI_REPLY=on.
      const ai = String(process.env.ZALO_AI_REPLY || '').toLowerCase() === 'on';
      // Lệnh ngắn (bc, trễ, lỗi, tuần, ảnh): trả số liệu ngay, không qua AI. AI tắt thì câu lạ cũng trả bảng lệnh.
      const cmd = await handleZaloCommand({ senderId: String(senderId), text: String(text), helpFallback: !ai });
      if (cmd) return send(res, 200, { reply_message: cmd.text, reply_files: cmd.files || [] });
      const reply = await handleChatMessage({ channel: 'zalo', senderId: String(senderId), text: String(text), ai });
      return send(res, 200, { reply_message: reply });
    }
    if (route === 'telegram/webhook') {
      const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
      if (!secret || req.headers?.['x-telegram-bot-api-secret-token'] !== secret) return send(res, 401, { error: 'Sai TELEGRAM_WEBHOOK_SECRET' });
      const b = await readJson(req);
      const m = b?.message;
      if (m?.chat?.type === 'private' && m.text) {
        const reply = await handleChatMessage({ channel: 'telegram', senderId: String(m.chat.id), text: m.text }).catch(e => 'Lỗi: ' + e.message);
        await sendTelegramText(m.chat.id, reply).catch(e => console.error('[tg reply]', e.message));
      }
      return send(res, 200, { ok: true });
    }

    // Vercel Cron: Authorization: Bearer <CRON_SECRET>
    if (parts[0] === 'cron') {
      const secret = process.env.CRON_SECRET;
      const got = String(req.headers?.authorization || '');
      const ok = secret && got.length === `Bearer ${secret}`.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(`Bearer ${secret}`));
      if (!ok) return send(res, 401, { error: 'Sai CRON_SECRET' });
      const q = { ...query, force: bool(query.force) };
      if (parts[1] === 'morning-brief') return send(res, 200, await runMorningBrief(q));
      if (parts[1] === 'sync-accounting') return send(res, 200, await syncAccounting({ projectId: query.project }));
      if (parts[1] === 'diary-reminder') return send(res, 200, await runDiaryReminder(q));
      if (parts[1] === 'daily-report') return send(res, 200, await runDailyReport(q));
      if (parts[1] === 'weekly-report') return send(res, 200, await runWeeklyReport(q));
      if (parts[1] === 'client-reminder') return send(res, 200, await runClientReminder(q));
      if (parts[1] === 'site-changes') return send(res, 200, await runSiteChanges(q));
      if (parts[1] === 'ceo-brief') return send(res, 200, await runCeoBrief(q));
      return send(res, 404, { error: 'Không có job này' });
    }

    // Trạng thái bot Zalo (VPS) + mã QR để Admin / Quản lý quét ngay trong app.
    if (route === 'bot/zalo-state') {
      const user = await authenticateUser(req);
      const { data: prof } = await db().from('profiles').select('role').eq('id', user.id).maybeSingle();
      if (!/^(Admin|Quản lý)/.test(prof?.role || '')) return send(res, 403, { error: 'Chỉ Admin/Quản lý xem được' });
      const st = await zaloBotState();
      return send(res, 200, st || { alive: false, status: 'Bot Zalo trên máy chủ chưa chạy', logged_in: false, qr: null });
    }

    // Trợ lý trong app: lệnh ngắn (bc, trễ, tuần, lỗi, ảnh) trả ngay không qua AI; câu tự do → AI đọc dữ liệu app.
    if (route === 'chat/ask') {
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      const user = await authenticateUser(req);
      if (limited('u:' + user.id)) return send(res, 429, { error: 'Hỏi nhanh quá, đợi 1 phút rồi thử lại' });
      const b = await readJson(req);
      const text = String(b?.text || '').trim().slice(0, 1000);
      if (!text) return send(res, 400, { error: 'Thiếu câu hỏi' });
      const { data: person } = await db().from('profiles').select('id, full_name, role, position, email').eq('id', user.id).maybeSingle();
      if (!person) return send(res, 403, { error: 'Tài khoản chưa có hồ sơ nhân sự' });
      const parsed = parseCommand(text);
      if (parsed) return send(res, 200, { via: 'lenh', ...(await runCommand(parsed)) });
      if (!(process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY)) return send(res, 200, { via: 'lenh', text: 'Phần hỏi tự do chưa bật (máy chủ chưa có khoá AI).\n\n' + HELP_TEXT });
      try { return send(res, 200, { via: 'ai', text: await chatAsPerson({ person, text }) }); }
      catch (e) {
        const m = String(e?.message || e);
        const why = /402|Payment Required|credits/i.test(m) ? 'tài khoản Google AI đã hết tiền nạp' : /429|quota/i.test(m) ? 'đã hết lượt gọi AI, thử lại sau' : m.slice(0, 160);
        return send(res, 200, { via: 'ai', text: `Phần hỏi tự do chưa trả lời được: ${why}.\n\nVẫn dùng được các lệnh ngắn:\n${HELP_TEXT}` });
      }
    }

    // Thử lệnh Zalo ngay trong app (không gửi tin): GET ?text=trễ → đúng nội dung bot sẽ trả lời.
    if (route === 'bot/zalo-cmd') {
      const user = await authenticateUser(req);
      const { data: prof } = await db().from('profiles').select('role').eq('id', user.id).maybeSingle();
      if (!/^(Admin|Quản lý)/.test(prof?.role || '')) return send(res, 403, { error: 'Chỉ Admin/Quản lý xem được' });
      const parsed = parseCommand(String(query.text || ''));
      return send(res, 200, parsed ? { lenh: parsed, ...(await runCommand(parsed)) } : { lenh: null, text: 'Không phải lệnh' });
    }

    // Báo cáo tối cho CEO: Admin / Quản lý thi công xem trước (GET), gửi cho chính mình (POST) hoặc gửi ngay cho các Admin như lịch 18:30 (POST ?all=1).
    if (route === 'report/ceo-brief') {
      const user = await authenticateUser(req);
      const { data: prof } = await db().from('profiles').select('role').eq('id', user.id).maybeSingle();
      if (!['Admin', 'Quản lý thi công'].includes(prof?.role)) return send(res, 403, { error: 'Chỉ Admin và Quản lý thi công xem được báo cáo này' });
      const b = await ceoBrief({ date: query.date });
      if (method !== 'POST') return send(res, 200, b);
      if (limited('brief:' + user.id)) return send(res, 429, { error: 'Gửi quá nhiều, thử lại sau 1 phút' });
      if (bool(query.all)) { const r = await runCeoBrief({ force: true }); return send(res, 200, { ...b, gui: { ok: r.sent.length > 0, toi: r.sent, kenh: 'zalo', ly_do: r.sent.length ? undefined : 'Không Admin nào nhận được: ' + (r.ly_do || 'chưa liên kết Zalo') } }); }
      const r = await notifyPerson(user.id, b.text);
      return send(res, 200, { ...b, gui: r.skipped ? { ok: false, ly_do: r.reason || 'Tài khoản chưa liên kết Zalo' } : { ok: true, kenh: r.channel } });
    }

    // App báo đã gửi báo cáo chủ nhà cho 1 buổi (để lịch nhắc không nhắn nữa).
    if (route === 'report/client-sent') {
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      await authenticateUser(req);
      const b = await readJson(req);
      if (!/^[0-9a-f-]{36}$/i.test(String(b?.projectId || ''))) return send(res, 400, { error: 'Thiếu projectId' });
      return send(res, 200, await markClientSent(String(b.projectId), String(b?.session || '')));
    }

    // Google Sheet tiến độ <-> app (Apps Script trong Sheet gọi vào bằng mã kết nối riêng của công trình).
    if (route === 'sheet/sync') {
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      const projectId = verifySheet(query.t);
      if (limited('sheet:' + projectId)) return send(res, 429, { error: 'Đồng bộ quá dày, thử lại sau 1 phút' });
      const b = await readJson(req);
      return send(res, 200, await syncFromSheet(projectId, b?.rows, b?.url, b?.hook));
    }
    // Nút "Đồng bộ ngay" trong app: bảo Sheet chạy đồng bộ liền (người đăng nhập bấm).
    if (route === 'sheet/ping') {
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      const user = await authenticateUser(req);
      if (limited('ping:' + user.id)) return send(res, 429, { error: 'Bấm quá dày, đợi vài giây' });
      const b = await readJson(req);
      return send(res, 200, await pingSheet(String(b?.project || '')));
    }
    // Link mở Google Sheet tiến độ: ai đăng nhập cũng xem được, chỉ Admin/Quản lý được đổi.
    if (route === 'sheet/link') {
      const user = await authenticateUser(req);
      if (method === 'GET') return send(res, 200, await getSheetLink(String(query.project || '')));
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận GET/POST' });
      const { data: prof } = await db().from('profiles').select('role').eq('id', user.id).maybeSingle();
      if (!/^(Admin|Quản lý)/.test(prof?.role || '')) return send(res, 403, { error: 'Chỉ Admin/Quản lý được đổi link Google Sheet' });
      const b = await readJson(req);
      return send(res, 200, await setSheetLink(String(b?.project || ''), b?.url));
    }
    // App vừa lưu lỗi mới → báo Zalo cho Admin / Quản lý thi công (không chặn, lỗi thì bỏ qua).
    if (route === 'loi/notice') {
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      const user = await authenticateUser(req);
      if (limited('notice:' + user.id)) return send(res, 429, { error: 'Quá dày' });
      const b = await readJson(req);
      if (!/^[0-9a-f-]{36}$/i.test(String(b?.project || ''))) return send(res, 400, { error: 'Thiếu công trình' });
      const teams = (Array.isArray(b?.teams) ? b.teams : []).slice(0, 40).map(x => String(x || '').slice(0, 60));
      const { data: prof } = await db().from('profiles').select('full_name').eq('id', user.id).maybeSingle();
      await notifySafe(() => notifyNewDefects({ projectId: String(b.project), actorId: user.id, actorName: prof?.full_name || '', teams }));
      return send(res, 200, { ok: true });
    }
    // Giữ nút mic ở màn Chụp lỗi: app gửi đoạn ghi âm (base64) → trả chữ tiếng Việt.
    if (route === 'stt') {
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      const user = await authenticateUser(req);
      if (limited('stt:' + user.id)) return send(res, 429, { error: 'Quá dày' });
      const b = await readJson(req, 4 * 1024 * 1024);
      const text = await transcribeAudio(b?.audio, b?.mime);
      return send(res, 200, { text });
    }
    // Người quản lý đăng nhập lấy đoạn Apps Script để dán vào Sheet.
    if (route === 'sheet/script') {
      const user = await authenticateUser(req);
      const { data: prof } = await db().from('profiles').select('role').eq('id', user.id).maybeSingle();
      if (!/^(Admin|Quản lý)/.test(prof?.role || '')) return send(res, 403, { error: 'Chỉ Admin/Quản lý được kết nối Google Sheet' });
      return send(res, 200, { script: sheetScript(String(query.project || ''), query.sheet ? String(query.sheet) : undefined) });
    }

    // Mở link /d/<mã>: trả đúng trang web của app nhưng ĐỔI TIÊU ĐỀ + MÔ TẢ thành tên công trình, tên đội, số lỗi
    // → khung xem trước trong Zalo hiện "Lỗi cần sửa – MS trang · Đội cảnh quan" thay vì dòng giới thiệu công ty.
    if (route === 'loi/page') {
      const esc = x => String(x ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      let html = '';
      try {
        const now = Date.now();
        if (!pageShell.html || now - pageShell.at > 60000) {
          const r = await fetch(`https://${req.headers.host}/index.html`, { headers: { 'cache-control': 'no-cache' } });
          if (r.ok) { pageShell.html = await r.text(); pageShell.at = now; }
        }
        html = pageShell.html;
      } catch { html = pageShell.html; }
      if (!html) return send(res, 503, { error: 'Chưa tải được trang, thử lại' });
      try {
        const t = verifyLoi(query.t);
        const b = await defectBoard({ idPrefix: t.idPrefix, teamH: t.team });
        const title = `Lỗi cần sửa – ${b.cong_trinh} · ${b.doi}`;
        const desc = `${b.tong.mo} lỗi đang mở${b.tong.qua_han ? ` · ${b.tong.qua_han} quá hạn` : ''}${b.tong.cho_kiem ? ` · ${b.tong.cho_kiem} chờ kiểm` : ''}. Bấm để xem ảnh từng lỗi và gửi ảnh đã sửa.`;
        const img = (b.loi.find(x => x.anh_loi) || {}).anh_loi || '';     // ảnh lỗi đầu tiên làm ảnh xem trước
        html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(title)}</title>`)
          .replace(/<meta\s+name="description"[^>]*>/i, `<meta name="description" content="${esc(desc)}" />`)
          .replace(/<meta\s+property="og:(title|description|url|image)"[^>]*>\s*/gi, '')
          .replace(/<\/head>/i, `<meta property="og:title" content="${esc(title)}" /><meta property="og:description" content="${esc(desc)}" /><meta property="og:type" content="website" />${img ? `<meta property="og:image" content="${esc(img)}" />` : ''}</head>`);
      } catch { /* link sai / lỗi đọc dữ liệu: vẫn trả trang, trang tự báo "Link không hợp lệ" */ }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.end(html);
    }
    // Trang lỗi cho đội thầu (không đăng nhập): link có ký, chỉ xem đúng đội/công trình đã ký.
    if (route === 'loi/board') {
      if (method !== 'GET') return send(res, 405, { error: 'Chỉ mở bằng GET' });
      const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || 'x').split(',')[0].trim();
      if (limited('board:' + ip)) return send(res, 429, { error: 'Mở quá nhiều lần, thử lại sau 1 phút' });
      const t = verifyLoi(query.t);
      return send(res, 200, await defectBoard({ idPrefix: t.idPrefix, teamH: t.team }));
    }
    // Người trong công ty (đã đăng nhập) lấy link trang lỗi + PDF cho 1 đội hoặc cả công trình.
    // Đội thầu báo đã sửa ngay trên trang lỗi của đội: gửi ảnh sau khi sửa (link có ký, không đăng nhập).
    if (route === 'loi/fix') {
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || 'x').split(',')[0].trim();
      if (limited('fix:' + ip)) return send(res, 429, { error: 'Gửi quá nhiều, thử lại sau 1 phút' });
      const t = verifyLoi(query.t);
      const b = await readJson(req, 4.4 * 1024 * 1024);
      return send(res, 200, await reportFixedFromBoard({ idPrefix: t.idPrefix, teamH: t.team, issueId: b?.id, taskId: b?.tid, image: b?.image, note: b?.note }));
    }
    if (route === 'loi/link') {
      await authenticateUser(req);
      const project = String(query.project || ''), team = query.team ? String(query.team) : '*';
      return send(res, 200, { url: defectBoardUrl(project, team), pdf: defectPdfUrl(project, team) });
    }

    // Từ đây trở đi: khoá API của trợ lý AI.
    const ctx = await authenticateApiKey(req);
    if (limited('k:' + ctx.key_id)) return send(res, 429, { error: 'Quá nhiều yêu cầu, thử lại sau 1 phút' });

    if (route === 'mcp') {
      if (method === 'GET') { res.setHeader('Allow', 'POST'); return send(res, 405, { error: 'Máy chủ MCP này không mở luồng SSE; dùng POST' }); }
      if (method === 'DELETE') return send(res, 405, { error: 'Không có phiên để xoá' });
      if (method !== 'POST') return send(res, 405, { error: 'Chỉ nhận POST' });
      let body;
      try { body = await readJson(req); } catch { return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
      const out = await handleMcp(body, ctx);
      if (out === null) return send(res, 202);
      return send(res, 200, out);
    }

    const [a, b, c, d] = parts;
    if (a === 'projects' && !b && method === 'GET') {
      requireScope(ctx, 'read');
      return send(res, 200, { data: await listProjects({ q: query.q, source: query.source, include_closed: bool(query.include_closed) }) });
    }
    if (a === 'projects' && b && c && d === 'status' && method === 'GET') {
      requireScope(ctx, 'read');
      return send(res, 200, { data: await projectStatus(c, b) });
    }
    if (a === 'tasks' && !b && method === 'GET') {
      requireScope(ctx, 'read');
      return send(res, 200, { data: await listTasks({ ...query, overdue: bool(query.overdue) }) });
    }
    if (a === 'tasks' && !b && method === 'POST') {
      requireScope(ctx, 'write');
      const body = await readJson(req);
      const r = await createTask(body, ctx.actor);
      await audit(ctx, 'POST /v1/tasks', body, true, r.id);
      return send(res, 201, { data: r });
    }
    if (a === 'tasks' && b && c && method === 'PATCH') {
      requireScope(ctx, 'write');
      const body = await readJson(req);
      const r = await updateTask(b, c, body);
      await audit(ctx, 'PATCH /v1/tasks', { source: b, id: c, ...body }, true, JSON.stringify(r.thay_doi));
      return send(res, 200, { data: r });
    }
    if (a === 'logs' && !b && method === 'POST') {
      requireScope(ctx, 'write');
      const body = await readJson(req);
      const r = await addLog(body, ctx.actor);
      await audit(ctx, 'POST /v1/logs', body, true, r.id);
      return send(res, 201, { data: r });
    }
    if (a === 'accounting' && b === 'sync' && method === 'POST') {
      requireScope(ctx, 'write');
      return send(res, 200, { data: await syncAccounting({ projectId: query.project }) });
    }
    if (a === 'logs' && b === 'search' && method === 'GET') {
      requireScope(ctx, 'read');
      return send(res, 200, { data: await searchLogs({ ...query, issues_only: bool(query.issues_only) }) });
    }
    if (a === 'reports' && method === 'GET') {
      requireScope(ctx, 'read');
      if (b === 'daily') return send(res, 200, { data: await reportDaily(query) });
      if (b === 'weekly') return send(res, 200, { data: await reportWeekly(query) });
      if (b === 'overdue') return send(res, 200, { data: await reportOverdue(query) });
    }
    return send(res, 404, { error: `Không có đường dẫn ${method} /api/v1/${route}` });
  } catch (e) {
    if (e instanceof CoreError) return send(res, e.status, { error: e.message, ...(e.details ? { details: e.details } : {}) });
    if (e instanceof SyntaxError) return send(res, 400, { error: 'JSON không hợp lệ' });
    console.error('[api/v1]', route, e);
    return send(res, 500, { error: 'Lỗi máy chủ' });
  }
}
