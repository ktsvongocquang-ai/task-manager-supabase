// ĐỒNG BỘ 2 CHIỀU VỚI GOOGLE SHEET TIẾN ĐỘ
// Sheet là bản gốc của tiến độ (tên hạng mục, ngày, % xong). App nhận về để ghi nhanh/lỗi gắn đúng hạng mục,
// và trả ngược lại cho Sheet: mã hạng mục trong app, số lỗi đang mở / quá hạn / chờ kiểm của từng hạng mục.
// Sheet gọi vào bằng 1 đoạn Apps Script (xem sheetScript bên dưới) kèm mã kết nối riêng của công trình.
import crypto from 'node:crypto';
import { db, check, CoreError, announceProject } from './db.js';
import { appUrl } from './share.js';
import { todayVN } from './text.js';
import { defectCode } from './defects.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const secret = () => {
  const s = process.env.SHARE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_SERVICE_ROLE_KEY;
  if (!s) throw new CoreError(500, 'Server thiếu SHARE_SECRET');
  return s;
};
const mac = pid => crypto.createHmac('sha256', secret()).update('dqh-sheet:' + pid.toLowerCase()).digest('base64url').slice(0, 20);

/** Mã kết nối của 1 công trình: <id công trình>.<chữ ký>. Chỉ dùng được cho đúng công trình đó. */
export function signSheet(projectId) {
  if (!UUID.test(projectId)) throw new CoreError(400, 'Mã công trình không hợp lệ');
  return `${projectId.toLowerCase()}.${mac(projectId)}`;
}
export function verifySheet(token) {
  const [pid, sig] = String(token || '').split('.');
  if (!pid || !sig || !UUID.test(pid)) throw new CoreError(400, 'Mã kết nối không hợp lệ');
  const want = mac(pid);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) throw new CoreError(403, 'Mã kết nối không hợp lệ');
  return pid;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const fold = s => clean(s).toLowerCase();
const WHOLE = /^toàn\s*(ct|công trình)$/i;
/** Tên hạng mục trong app = "mô tả (khu vực)", trừ khi khu vực là "Toàn CT" hoặc trống. */
export const taskName = (name, area) => { const n = clean(name), a = clean(area); return a && !WHOLE.test(a) ? `${n} (${a})` : n; };
const pct = v => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0; };
const dayDiff = (a, b) => Math.max(1, Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1);
const issuesOf = t => (Array.isArray(t.issues) ? t.issues.filter(i => i && i.id) : []);

/**
 * Tính việc cần làm (không đụng DB) — để test được.
 * rows: [{ row, id?, group?, name, area?, start?, end?, progress? }]  (ngày dạng YYYY-MM-DD)
 * Trả { updates:[{id, patch}], inserts:[{row, values}], results:[{row, id|null, ...đếm lỗi}], errors:[{row, error}], orphans }
 */
export function planSync(existing, rows, today = todayVN()) {
  const byId = new Map(existing.map(t => [t.id, t]));
  const used = new Set();
  const byName = new Map();
  for (const t of existing) { const k = fold(t.name); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(t); }
  const updates = [], inserts = [], results = [], errors = [];
  const seenRow = new Set();

  for (const r of rows || []) {
    const row = Number(r?.row);
    if (!Number.isInteger(row) || seenRow.has(row)) continue;
    seenRow.add(row);
    const name = taskName(r.name, r.area);
    if (!name) continue;
    const start = ISO.test(r.start || '') ? r.start : null;
    const end = ISO.test(r.end || '') ? r.end : null;
    if ((r.start && !start) || (r.end && !end)) { errors.push({ row, error: 'Ngày không đọc được (cần dd/mm/yyyy)' }); continue; }
    if (start && end && end < start) { errors.push({ row, error: 'Ngày kết thúc trước ngày bắt đầu' }); continue; }

    let t = r.id && byId.get(String(r.id)) && !used.has(String(r.id)) ? byId.get(String(r.id)) : null;
    if (!t) t = (byName.get(fold(name)) || []).find(x => !used.has(x.id)) || null;   // lần đầu: khớp theo tên
    let progress = pct(r.progress);
    // Giám sát bấm % trong app (nhãn app_pct:N): app thắng 1 lần, trả tien_do để Sheet ghi lại; khi Sheet đã khớp thì bỏ nhãn.
    const tTags = t && Array.isArray(t.tags) ? t.tags : [];
    const appTag = tTags.find(x => typeof x === 'string' && x.startsWith('app_pct:'));
    let writeBack = null, dropApp = false;
    if (appTag) { const ap = pct(appTag.slice(8)); if (ap !== progress) { progress = ap; writeBack = ap; } else dropApp = true; }
    // ĐỘI PHỤ TRÁCH (cột PHỤ TRÁCH) đồng bộ 2 chiều. Nhãn sheet_team:<tên> nhớ giá trị đã khớp lần trước để biết bên nào vừa sửa:
    // Sheet sửa → app theo (Sheet thắng nếu cả 2 cùng sửa); chỉ app sửa → trả `doi` để Sheet ghi lại. Sheet không có cột này thì bỏ qua.
    const TEAM = 'sheet_team:';
    const teamTag = tTags.find(x => typeof x === 'string' && x.startsWith(TEAM));
    const hasTeamCol = r.team !== undefined && r.team !== null;
    const sheetTeam = hasTeamCol ? clean(r.team) : '';
    const appTeam = t ? clean(t.subcontractor) : '';
    let team = appTeam, teamBack = null, nextTeamTag = teamTag || null;
    if (hasTeamCol) {
      const last = teamTag === undefined ? undefined : teamTag.slice(TEAM.length);
      if (last === undefined) { if (sheetTeam) team = sheetTeam; else if (appTeam) teamBack = appTeam; }   // lần đầu: Sheet là gốc; Sheet trống thì lấy đội đã gán trong app
      else if (fold(sheetTeam) !== fold(last)) team = sheetTeam;
      else if (fold(appTeam) !== fold(last)) teamBack = appTeam;
      nextTeamTag = TEAM + team;
    }
    const open = t ? issuesOf(t).filter(i => i.status !== 'RESOLVED') : [];
    // 100% mà còn lỗi mở → giữ "Đang làm" (quy tắc của app: đóng hết lỗi mới được Xong)
    const status = progress >= 100 ? (open.length ? 'DOING' : 'DONE') : progress > 0 ? 'DOING' : 'TODO';
    const values = {
      name, category: clean(r.group) || null, progress, status,
      ...(start ? { start_date: start } : {}), ...(end ? { end_date: end } : {}),
      ...(start && end ? { days: dayDiff(start, end) } : {}),
      ...(hasTeamCol && fold(team) !== fold(appTeam) ? { subcontractor: team } : {}),
    };
    if (t) {
      used.add(t.id);
      const patch = {};
      for (const [k, v] of Object.entries(values)) if ((t[k] ?? null) !== (v ?? null)) patch[k] = v;
      let tags = dropApp ? tTags.filter(x => x !== appTag) : tTags;
      if (!tags.includes('sheet')) tags = [...tags, 'sheet'];
      if (hasTeamCol && nextTeamTag !== (teamTag || null)) tags = [...tags.filter(x => x !== teamTag), nextTeamTag];
      if (tags.length !== tTags.length || tags.some((x, i) => x !== tTags[i])) patch.tags = tags;
      // Hạng mục đổi đội theo Sheet → lỗi đang ghi cho đội cũ của hạng mục đi theo đội mới (khỏi tách 2 đội trong danh sách lỗi)
      if (patch.subcontractor !== undefined && appTeam) {
        const all = issuesOf(t);
        if (all.some(i => fold(i.team) === fold(appTeam))) patch.issues = (Array.isArray(t.issues) ? t.issues : []).map(i => (i && i.id && fold(i.team) === fold(appTeam) ? { ...i, team } : i));
      }
      if (Object.keys(patch).length) updates.push({ id: t.id, patch });
      results.push({
        row, id: t.id,
        loi_mo: open.length,
        qua_han: open.filter(i => i.dueDate && i.dueDate < today).length,
        cho_kiem: open.filter(i => i.status === 'FIXING').length,
        ...(writeBack !== null ? { tien_do: writeBack } : {}),
        ...(teamBack !== null ? { doi: teamBack } : {}),
        // Cột GHI CHÚ APP: mã các lỗi đang mở của hạng mục (tối đa 6) để nhìn Sheet là biết lỗi nào, kèm lý do app giữ "Đang làm"
        ...(open.length ? { ghi_chu: [`Lỗi mở: ${open.slice(0, 6).map(i => defectCode(i)).join(', ')}${open.length > 6 ? ` +${open.length - 6}` : ''}`, progress >= 100 ? 'app giữ "Đang làm" tới khi đóng hết lỗi' : ''].filter(Boolean).join(' — ') } : {}),
      });
    } else {
      inserts.push({ row, values: { ...values, ...(hasTeamCol ? { subcontractor: team, tags: ['sheet', TEAM + team] } : {}) } });
      results.push({ row, id: null, loi_mo: 0, qua_han: 0, cho_kiem: 0 });
    }
  }
  const orphans = existing.filter(t => !used.has(t.id));
  return { updates, inserts, results, errors, orphans };
}

/** Sheet gửi các dòng lên; app cập nhật hạng mục và trả số liệu để Sheet ghi lại. Không bao giờ tự xoá hạng mục. */
const SHEET_URL = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]{20,}(?:[\/?#][^\s<>"']*)?$/;
const linkKey = pid => 'sheet_link:' + String(pid).toLowerCase();
/** Link Google Sheet tiến độ của công trình (để bấm từ app nhảy sang xem Gantt). */
export async function getSheetLink(projectId) {
  if (!UUID.test(String(projectId))) throw new CoreError(400, 'Mã công trình không hợp lệ');
  const { data } = await db().from('system_settings').select('value').eq('id', linkKey(projectId)).maybeSingle();
  const url = data?.value?.url;
  return { url: typeof url === 'string' && SHEET_URL.test(url) ? url : null };
}
export async function setSheetLink(projectId, url) {
  if (!UUID.test(String(projectId))) throw new CoreError(400, 'Mã công trình không hợp lệ');
  const u = clean(url);
  if (!u) { check(await db().from('system_settings').delete().eq('id', linkKey(projectId)), 'xoá link Sheet'); return { url: null }; }
  if (!SHEET_URL.test(u)) throw new CoreError(400, 'Link phải có dạng https://docs.google.com/spreadsheets/d/…');
  check(await db().from('system_settings').upsert({ id: linkKey(projectId), value: { url: u } }, { onConflict: 'id' }), 'lưu link Sheet');
  return { url: u };
}

const HOOK_URL = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]{10,}\/exec$/;
const hookKey = pid => 'sheet_hook:' + String(pid).toLowerCase();
/** Nút "Đồng bộ ngay" trong app: gọi vào địa chỉ web app của Apps Script (Sheet tự báo về khi chạy dqhSync) để Sheet chạy đồng bộ liền. */
export async function pingSheet(projectId) {
  if (!UUID.test(String(projectId))) throw new CoreError(400, 'Mã công trình không hợp lệ');
  const { data } = await db().from('system_settings').select('value').eq('id', hookKey(projectId)).maybeSingle();
  const hook = data?.value?.url;
  if (typeof hook !== 'string' || !HOOK_URL.test(hook)) return { ok: false, need: 'hook' };
  try {
    const r = await fetch(`${hook}?k=${encodeURIComponent(signSheet(projectId))}`, { redirect: 'follow', signal: AbortSignal.timeout(8500) });
    const t = (await r.text()).trim();
    if (r.ok && t === 'ok') return { ok: true };
    return { ok: false, need: /^no$/i.test(t) ? 'hook' : 'script', detail: t.slice(0, 120) };
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return { ok: true, pending: true };   // Sheet đang chạy lâu: vẫn tính là đã gửi lệnh
    return { ok: false, need: 'script', detail: String(e?.message || e).slice(0, 120) };
  }
}

export async function syncFromSheet(projectId, rows, sheetUrl, hook) {
  if (!Array.isArray(rows)) throw new CoreError(400, 'Thiếu rows');
  if (rows.length > 600) throw new CoreError(413, 'Quá 600 dòng');
  const project = check(await db().from('construction_projects').select('id, name').eq('id', projectId).maybeSingle(), 'đọc công trình');
  if (!project) throw new CoreError(404, 'Không tìm thấy công trình');
  const existing = check(await db().from('construction_tasks').select('id, name, category, progress, status, start_date, end_date, days, tags, issues, subcontractor').eq('project_id', projectId), 'đọc hạng mục') || [];
  const plan = planSync(existing, rows);
  // Sheet tự báo địa chỉ của nó: lưu lại để app có nút mở Sheet. Lỗi lưu link không được làm hỏng đồng bộ.
  if (typeof sheetUrl === 'string' && SHEET_URL.test(sheetUrl)) { try { const cur = await getSheetLink(projectId); if (cur.url !== sheetUrl) await setSheetLink(projectId, sheetUrl); } catch { /* bỏ qua */ } }

  if (typeof hook === 'string' && HOOK_URL.test(hook)) { try { await db().from('system_settings').upsert({ id: hookKey(projectId), value: { url: hook } }, { onConflict: 'id' }); } catch { /* bỏ qua */ } }

  for (const u of plan.updates) check(await db().from('construction_tasks').update(u.patch).eq('id', u.id), 'cập nhật hạng mục');
  if (plan.inserts.length) {
    const today = todayVN();
    const records = plan.inserts.map(i => ({
      id: crypto.randomUUID(), project_id: projectId, budget: 0, spent: 0, approved: false, subcontractor: '',
      checklist: [], dependencies: [], issues: [], tags: ['sheet'], days: 1, start_date: today, end_date: today, ...i.values,
    }));
    check(await db().from('construction_tasks').insert(records), 'thêm hạng mục');
    plan.inserts.forEach((i, k) => { const r = plan.results.find(x => x.row === i.row); if (r) r.id = records[k].id; });
  }
  // Đội mới xuất hiện trên Sheet → tự thêm vào danh sách đội của công trình (để chụp lỗi / báo cáo chọn được ngay)
  let doiMoi = 0;
  try {
    const names = [...new Map((rows || []).filter(r => r && r.team !== undefined && clean(r.team)).map(r => [fold(r.team), clean(r.team)])).values()];
    if (names.length) {
      const subs = check(await db().from('construction_subcontractors').select('id, name, project_ids'), 'đọc danh bạ đội') || [];
      for (const n of names) {
        const hit = subs.find(x => fold(x.name) === fold(n));
        const ids = hit && Array.isArray(hit.project_ids) ? hit.project_ids : [];
        if (hit && ids.includes(projectId)) continue;
        if (hit) check(await db().from('construction_subcontractors').update({ project_ids: [...ids, projectId] }).eq('id', hit.id), 'gắn đội vào công trình');
        else { const g = n.replace(/^(Tổ|Đội|NCC|Xưởng|Cty|Công ty)\s+/i, '').trim(); check(await db().from('construction_subcontractors').insert({ name: n, trade: g.charAt(0).toUpperCase() + g.slice(1), phone: '', project_ids: [projectId] }), 'thêm đội'); }
        doiMoi++;
      }
    }
  } catch { /* danh bạ đội lỗi không được làm hỏng đồng bộ tiến độ */ }
  if (plan.updates.length || plan.inserts.length || doiMoi) await announceProject(projectId);
  return {
    ok: true, cong_trinh: project.name, luc: new Date().toISOString(),
    cap_nhat: plan.updates.length, them_moi: plan.inserts.length, doi_moi: doiMoi,
    rows: plan.results, loi: plan.errors,
    // Hạng mục có trong app nhưng không có trong Sheet: giữ nguyên, chỉ báo để người dùng tự quyết.
    khong_co_trong_sheet: plan.orphans.map(t => ({ id: t.id, ten: t.name, so_loi: issuesOf(t).length })),
    // Hạng mục THÊM TRONG APP (thẻ 'app') chưa có trên Sheet → Sheet tự chép xuống cuối bảng, lần đồng bộ sau khớp theo ID APP.
    them_tu_app: plan.orphans.filter(t => Array.isArray(t.tags) && t.tags.includes('app') && !t.tags.includes('loi-chung')).slice(0, 60)
      .map(t => ({ id: t.id, ten: t.name, doi: clean(t.subcontractor), bat_dau: t.start_date || null, ket_thuc: t.end_date || null, tien_do: pct(t.progress) })),
  };
}

/** Đoạn Apps Script dán vào Google Sheet (Tiện ích mở rộng → Apps Script). */
export function sheetScript(projectId, sheetName = 'Tiến độ Thi công') {
  const url = `${appUrl()}/api/v1/sheet/sync?t=${signSheet(projectId)}`;
  return `// DQH — đồng bộ tiến độ Google Sheet <-> app Sdqh. KHÔNG chia sẻ đoạn mã này: nó chứa mã kết nối của công trình.
var DQH_URL = '${url}';
var DQH_SHEET = '${sheetName.replace(/'/g, "\\'")}';
var DQH_COLS = ['ID APP', 'LỖI MỞ', 'QUÁ HẠN', 'CHỜ KIỂM', 'GHI CHÚ APP'];
var DQH_KEY = '${url.split('t=')[1]}';
var DQH_WEEK = 'MỤC TIÊU TUẦN';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('DQH')
    .addItem('Đồng bộ với app ngay', 'dqhSync')
    .addItem('Bật tự đồng bộ (5 phút + mỗi khi sửa)', 'dqhAuto')
    .addItem('Tắt tự đồng bộ', 'dqhAutoOff').addToUi();
}
function dqhAuto() {
  dqhAutoOff();
  ScriptApp.newTrigger('dqhSync').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('dqhOnEdit').forSpreadsheet(SpreadsheetApp.getActive()).onEdit().create();
  SpreadsheetApp.getActive().toast('Đã bật: tự đồng bộ 5 phút/lần và ngay sau khi sửa.');
}
function dqhAutoOff() { ScriptApp.getProjectTriggers().forEach(function (t) { var f = t.getHandlerFunction(); if (f === 'dqhSync' || f === 'dqhOnEdit') ScriptApp.deleteTrigger(t); }); }
// Sửa trên Sheet -> đợi 20 giây không sửa nữa rồi mới đồng bộ (gom nhiều lần sửa làm 1)
function dqhOnEdit() {
  var p = PropertiesService.getScriptProperties(), now = Date.now();
  p.setProperty('dqhEdit', String(now));
  Utilities.sleep(20000);
  if (p.getProperty('dqhEdit') !== String(now)) return;
  dqhSync({ triggerUid: 'edit' });
}
// Nút "Đồng bộ ngay" trong app gọi vào đây (Triển khai -> Ứng dụng web)
function doGet(e) {
  var out = function (t) { return ContentService.createTextOutput(t); };
  if (!e || !e.parameter || e.parameter.k !== DQH_KEY) return out('no');
  try { dqhSync({ triggerUid: 'web' }); return out('ok'); } catch (err) { return out('loi: ' + err.message); }
}
// Trạng thái ở tab MỤC TIÊU TUẦN (Xong / Đang hoàn thiện / Đang làm / Chưa bắt đầu) -> % xong
function dqhStatusPct_(s) {
  var n = dqhNorm_(s);
  if (!n || n.indexOf('CHƯA') === 0) return 0;
  if (n.indexOf('XONG') >= 0) return 100;
  if (n.indexOf('HOÀN THIỆN') >= 0) return 90;
  return 50;
}
function dqhPctStatus_(p) { return p >= 100 ? 'Xong' : p >= 90 ? 'Đang hoàn thiện' : p > 0 ? 'Đang làm' : 'Chưa bắt đầu'; }
function dqhWeek_(ss) {
  var sh = ss.getSheetByName(DQH_WEEK); if (!sh) return null;
  var data = sh.getDataRange().getValues();
  for (var r = 0; r < Math.min(data.length, 15); r++) {
    var nm = data[r].map(dqhNorm_), cn = nm.indexOf('VIỆC PHẢI XONG'), cs = -1;
    nm.forEach(function (x, c) { if (cs < 0 && x.indexOf('TÌNH TRẠNG') === 0) cs = c; });
    if (cn >= 0 && cs >= 0) {
      var pct = {}, rows = {};
      for (var i = r + 1; i < data.length; i++) {
        var k = dqhNorm_(data[i][cn]); if (!k) continue;
        var v = dqhStatusPct_(data[i][cs]);
        if (!(k in pct) || v > pct[k]) pct[k] = v;
        (rows[k] = rows[k] || []).push(i + 1);
      }
      return { sh: sh, cs: cs, pct: pct, rows: rows };
    }
  }
  return null;
}

function dqhToast_(m) { try { SpreadsheetApp.getActive().toast(m, 'DQH', 8); } catch (e) {} }
function dqhNorm_(s) { return String(s == null ? '' : s).replace(/\\s+/g, ' ').trim().toUpperCase(); }
function dqhDate_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var m = String(v == null ? '' : v).trim().match(/^(\\d{1,2})\\/(\\d{1,2})\\/(\\d{4})$/);
  return m ? m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) : (String(v || '').trim() ? 'x' : '');
}
function dqhPct_(v) {
  if (typeof v === 'number') return Math.round(v <= 1 ? v * 100 : v);
  var n = parseFloat(String(v || '').replace('%', '').replace(',', '.')); return isNaN(n) ? 0 : Math.round(n);
}

function dqhSync(ev) {
  var quiet = !!(ev && (ev.triggerUid || ev.range));
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(DQH_SHEET) || ss.getActiveSheet();
  var data = sh.getDataRange().getValues();
  var h = -1, col = {};
  for (var r = 0; r < Math.min(data.length, 15); r++) {
    var names = data[r].map(dqhNorm_);
    if (names.indexOf('MÔ TẢ') >= 0) { h = r; names.forEach(function (n, c) { if (n && !(n in col)) col[n] = c; }); break; }
  }
  if (h < 0) throw new Error('Không thấy dòng tiêu đề có cột "MÔ TẢ"');
  // Thêm các cột của app ở cuối nếu chưa có
  DQH_COLS.forEach(function (name) {
    if (!(name in col)) { var c = sh.getLastColumn(); sh.getRange(h + 1, c + 1).setValue(name).setFontWeight('bold'); col[name] = c; }
  });
  data = sh.getDataRange().getValues();
  var rows = [], group = '', wk = dqhWeek_(ss), rowKey = {};
  for (var i = h + 1; i < data.length; i++) {
    var d = data[i], name = String(d[col['MÔ TẢ']] || '').trim();
    if (!name) continue;
    var start = dqhDate_(d[col['BẮT ĐẦU']]), end = dqhDate_(d[col['KẾT THÚC']]);
    if (!start && !end) { group = name; continue; }   // dòng nhóm (I, II, III…)
    var prog = 'TIẾN ĐỘ' in col ? dqhPct_(d[col['TIẾN ĐỘ']]) : 0, key = dqhNorm_(name);
    rowKey[i + 1] = key;
    if (wk && wk.pct[key] != null && wk.pct[key] > prog) prog = wk.pct[key];   // tab MỤC TIÊU TUẦN ghi Xong thì tính là Xong, dù ô TIẾN ĐỘ chưa nhảy
    rows.push({ row: i + 1, id: String(d[col['ID APP']] || '').trim(), group: group, name: name,
      area: 'KHU VỰC' in col ? String(d[col['KHU VỰC']] || '').trim() : '',
      start: start, end: end, progress: prog,
      team: 'PHỤ TRÁCH' in col ? String(d[col['PHỤ TRÁCH']] || '').trim() : undefined });
  }
  var res = UrlFetchApp.fetch(DQH_URL, { method: 'post', contentType: 'application/json', payload: JSON.stringify({ rows: rows, url: ss.getUrl().split('#')[0] + '#gid=' + sh.getSheetId(), hook: (function () { try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; } })() }), muteHttpExceptions: true });
  var out = JSON.parse(res.getContentText() || '{}');
  if (res.getResponseCode() === 429 && quiet) return;
  if (res.getResponseCode() !== 200) throw new Error('App báo lỗi: ' + (out.error || res.getResponseCode()));
  var first = h + 2, n = sh.getLastRow() - h - 1;
  if (n < 1) return;
  var cols = DQH_COLS.map(function (c) { return sh.getRange(first, col[c] + 1, n, 1).getValues(); });
  var note = {}; (out.loi || []).forEach(function (e) { note[e.row] = 'LỖI: ' + e.error; });
  (out.rows || []).forEach(function (x) {
    var k = x.row - first; if (k < 0 || k >= n) return;
    cols[0][k][0] = x.id || ''; cols[1][k][0] = x.loi_mo || ''; cols[2][k][0] = x.qua_han || ''; cols[3][k][0] = x.cho_kiem || '';
    cols[4][k][0] = x.ghi_chu || '';
  });
  Object.keys(note).forEach(function (r) { var k = r - first; if (k >= 0 && k < n) cols[4][k][0] = note[r]; });
  // % giám sát bấm trong app -> ghi ngược về cột TIẾN ĐỘ
  var back = 0;
  if ('TIẾN ĐỘ' in col) (out.rows || []).forEach(function (x) {
    if (x.tien_do == null) return;
    var key = rowKey[x.row];
    if (wk && key && wk.rows[key]) { wk.rows[key].forEach(function (r) { wk.sh.getRange(r, wk.cs + 1).setValue(dqhPctStatus_(x.tien_do)); }); back++; }   // ghi về TÌNH TRẠNG ở tab MỤC TIÊU TUẦN
    var cell = sh.getRange(x.row, col['TIẾN ĐỘ'] + 1), cur = cell.getValue(), fmt = String(cell.getNumberFormat() || '');
    if (cell.getFormula()) return;   // ô TIẾN ĐỘ là công thức: không ghi đè
    if (fmt.indexOf('%') >= 0) cell.setValue(x.tien_do / 100);
    else if (typeof cur === 'string' && cur.indexOf('%') >= 0) cell.setValue(x.tien_do + '%');
    else if (typeof cur === 'number' && cur > 0 && cur < 1) cell.setValue(x.tien_do / 100);
    else cell.setValue(x.tien_do);
    back++;
  });
  // Đội phụ trách gán / đổi tên trong app -> ghi ngược về cột PHỤ TRÁCH
  var backTeam = 0;
  if ('PHỤ TRÁCH' in col) (out.rows || []).forEach(function (x) { if (x.doi == null) return; sh.getRange(x.row, col['PHỤ TRÁCH'] + 1).setValue(x.doi); backTeam++; });
  DQH_COLS.forEach(function (c, j) { sh.getRange(first, col[c] + 1, n, 1).setValues(cols[j]); });
  // Hạng mục thêm trong app -> chép xuống cuối bảng (dưới dòng nhóm "PHÁT SINH TỪ APP"), giữ định dạng của dòng cuối
  var added = 0, extra = out.them_tu_app || [];
  if (extra.length && 'BẮT ĐẦU' in col && 'KẾT THÚC' in col) {
    var names = sh.getRange(1, col['MÔ TẢ'] + 1, sh.getLastRow(), 1).getValues().map(function (v) { return dqhNorm_(v[0]); });
    var lastCol = sh.getLastColumn(), tpl = sh.getLastRow();
    if (names.indexOf('PHÁT SINH TỪ APP') < 0) { sh.getRange(sh.getLastRow() + 1, col['MÔ TẢ'] + 1).setValue('PHÁT SINH TỪ APP').setFontWeight('bold'); }
    var toDate = function (iso) { if (!iso) return ''; var p = String(iso).split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); };
    extra.forEach(function (t) {
      var r = sh.getLastRow() + 1;
      try { sh.getRange(tpl, 1, 1, lastCol).copyTo(sh.getRange(r, 1, 1, lastCol), { formatOnly: true }); } catch (e) {}
      sh.getRange(r, col['MÔ TẢ'] + 1).setValue(t.ten);
      sh.getRange(r, col['BẮT ĐẦU'] + 1).setValue(toDate(t.bat_dau || t.ket_thuc));
      sh.getRange(r, col['KẾT THÚC'] + 1).setValue(toDate(t.ket_thuc || t.bat_dau));
      if ('PHỤ TRÁCH' in col) sh.getRange(r, col['PHỤ TRÁCH'] + 1).setValue(t.doi || '');
      if ('TIẾN ĐỘ' in col) sh.getRange(r, col['TIẾN ĐỘ'] + 1).setValue((t.tien_do || 0) / 100).setNumberFormat('0%');
      sh.getRange(r, col['ID APP'] + 1).setValue(t.id);
      added++;
    });
  }
  dqhToast_('Đã đồng bộ: cập nhật ' + out.cap_nhat + ', thêm ' + out.them_moi + (back ? ', ' + back + ' dòng lấy % từ app' : '') + (backTeam ? ', ' + backTeam + ' dòng lấy đội từ app' : '') + (out.doi_moi ? ', ' + out.doi_moi + ' đội mới vào app' : '') + (added ? ', ' + added + ' hạng mục từ app chép xuống Sheet' : '') + ((out.loi || []).length ? ', ' + out.loi.length + ' dòng lỗi' : '') +
    ((out.khong_co_trong_sheet || []).length ? '. App còn ' + out.khong_co_trong_sheet.length + ' hạng mục không có trong Sheet.' : ''));
}
`;
}
