// Lỗi thi công (construction_tasks.issues) cho trợ lý AI / bot Zalo trong nhóm thợ.
// Bot được: xem lỗi theo đội, ghi lỗi mới từ ảnh giám sát gửi, nhận "<mã> xong" + ảnh sau khi sửa (chuyển sang chờ kiểm),
// trả lỗi về "chưa đạt" khi giám sát yêu cầu.
// Bot KHÔNG được đóng lỗi: lỗi chỉ đóng khi giám sát DQH kiểm tại chỗ và bấm trong app.
import { randomUUID } from 'node:crypto';
import { db, check, CoreError, announceProject } from './db.js';
import { fold, todayVN, addDays, isIsoDate } from './text.js';
import { resolveProject, listProjects } from './projects.js';
import { signLoi, teamHash, appUrl } from './share.js';
import { notifyFixReported, notifySafe } from './siteNotify.js';

/**
 * Mã lỗi. Lỗi mới có mã có nghĩa lưu sẵn trong lỗi (issue.code, VD "SN1012-3" = sơn nước, ngày 10/12, lỗi thứ 3).
 * Lỗi cũ chưa có code: mã ngắn tính từ id (VD "L7K2Q"). Nhận cả issue lẫn id. Giống hệt defectCode() bên app (hangMucLogic.ts).
 */
export function defectCode(x) {
  if (x && typeof x === 'object') { if (x.code) return String(x.code); x = x.id; }
  let h = 5381;
  for (const ch of String(x || '')) h = (Math.imul(h, 33) ^ ch.charCodeAt(0)) >>> 0;
  return 'L' + h.toString(36).toUpperCase().padStart(4, '0').slice(-4);
}

/** Chữ tắt của nghề / đội để làm đầu mã lỗi: "Sơn nước" → "SN", "Tổ ốp lát" → "OL", "Tổ sơn" → "SO", "NCC thang máy" → "TM". Không có → "L". */
export function codeAbbr(s) {
  const words = String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/\(.*?\)/g, ' ').replace(/^\s*(to|doi|ncc|xuong|cty|cong ty|nha thau|thau)\s+/i, '')
    .toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  if (!words.length) return 'L';
  return (words.length === 1 ? words[0].slice(0, 2) : words.slice(0, 3).map(w => w[0]).join('')) || 'L';
}
/** Mã lỗi mới, ngắn: <nghề><ngày tháng>-<thứ tự trong ngày>, VD "SN1012-3" = lỗi sơn nước thứ 3 ghi ngày 10/12. isoDate dạng YYYY-MM-DD. */
export function newDefectCode(existing, abbr, isoDate) {
  const prefix = `${abbr || 'L'}${String(isoDate).slice(8, 10)}${String(isoDate).slice(5, 7)}-`;
  let max = 0;
  for (const c of existing || []) { const s = String(c || ''); if (s.startsWith(prefix)) max = Math.max(max, parseInt(s.slice(prefix.length), 10) || 0); }
  return prefix + String(max + 1);
}

/** Chuẩn hoá mã người dùng gõ để so khớp: bỏ dấu gạch, khoảng trắng, viết hoa. "sn 1012 03" → "SN101203"; "7k2q" → "L7K2Q" (mã cũ thiếu chữ L). */
export function normCode(s) {
  const c = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 4 ? 'L' + c : c;
}

const STATUS_LABEL = { OPEN: 'Chưa sửa', FIXING: 'Tổ báo đã sửa, chờ giám sát kiểm', RESOLVED: 'Đã đóng' };
const DUE_DAYS = { HIGH: 5, MEDIUM: 2, LOW: 2 };
const locOf = i => [i.floor, i.area].filter(Boolean).join(' · ');
const ddmm = d => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '');
const photosOf = i => [...new Set([...(Array.isArray(i.photos) ? i.photos : []), i.photoBefore].filter(Boolean))];

async function ctProject(ref) {
  const p = await resolveProject(ref, 'construction');
  if (!p || p.source !== 'construction') throw new CoreError(400, 'Lỗi thi công chỉ có ở công trình thi công');
  return p;
}

async function loadRows(project) {
  let q = db().from('construction_tasks').select('id,name,project_id,subcontractor,status,issues').limit(3000);
  let names;
  if (project) {
    const p = await ctProject(project);
    q = q.eq('project_id', p.id);
    names = new Map([[p.id, p.name]]);
  } else {
    const open = await listProjects({ source: 'construction' });
    names = new Map(open.map(p => [p.id, p.name]));
  }
  const tasks = (check(await q, 'đọc hạng mục') || []).filter(t => names.has(t.project_id));
  const rows = [];
  for (const t of tasks) {
    for (const i of Array.isArray(t.issues) ? t.issues : []) {
      if (!i || !i.id) continue;
      rows.push({ code: defectCode(i), issue: i, task: t, project: { id: t.project_id, name: names.get(t.project_id) } });
    }
  }
  return { rows, tasks, names };
}

const NO_TEAM = 'Chưa gán đội';
const teamOf = r => String(r.issue.team || r.task.subcontractor || '').trim() || NO_TEAM;

/** Link PDF lỗi (luôn là danh sách mới nhất) cho 1 đội, hoặc '*' = tất cả đội của công trình. Hết hạn sau 30 ngày. */
export function defectBoardUrl(projectId, team) {
  return `${appUrl()}/d/${signLoi(projectId, team || '*')}`;
}
export function defectPdfUrl(projectId, team) {
  return `${appUrl()}/l/${signLoi(projectId, team || '*')}.pdf`;
}

/** Ngày (giờ Việt Nam) của 1 mốc thời gian ISO → yyyy-mm-dd; không đọc được thì null. */
const vnDay = iso => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? new Date(t + 7 * 3600 * 1000).toISOString().slice(0, 10) : null; };

function view(r, today) {
  const i = r.issue;
  const overdue = i.status !== 'RESOLVED' && !!i.dueDate && i.dueDate < today;
  return {
    ma: r.code, mo_ta: i.title || '(chưa mô tả)', vi_tri: locOf(i) || null, doi: teamOf(r),
    hang_muc: r.task.name, cong_trinh: r.project.name, han: i.dueDate || null, qua_han: overdue,
    trang_thai: STATUS_LABEL[i.status] || i.status, status: i.status,
    anh_loi: photosOf(i)[0] || null, anh_sua: i.photoAfter || null,
  };
}

/** Danh sách lỗi; status: open (chưa đóng, mặc định) | waiting (chờ giám sát kiểm) | overdue | all. */
export async function listDefects({ project, team, task, status = 'open', limit = 60 } = {}) {
  const today = todayVN();
  const { rows } = await loadRows(project);
  let list = rows;
  if (status === 'open') list = list.filter(r => r.issue.status !== 'RESOLVED');
  else if (status === 'waiting') list = list.filter(r => r.issue.status === 'FIXING');
  else if (status === 'overdue') list = list.filter(r => r.issue.status !== 'RESOLVED' && r.issue.dueDate && r.issue.dueDate < today);
  else if (status !== 'all') throw new CoreError(400, 'status phải là: open, waiting, overdue, all');
  if (team) { const f = fold(team); list = list.filter(r => fold(teamOf(r)).includes(f)); }
  if (task) { const f = fold(task); list = list.filter(r => fold(r.task.name).includes(f)); }
  list.sort((a, b) => (a.issue.dueDate || '9') < (b.issue.dueDate || '9') ? -1 : 1);
  const shown = list.slice(0, Math.min(Number(limit) || 60, 200));
  const items = shown.map(r => view(r, today));

  // Gom theo công trình + đội. Mỗi đội 1 đoạn tin ngắn + link PDF (ảnh lớn) — không dán link ảnh dài.
  const groups = new Map();
  shown.forEach((r, k) => {
    const key = r.project.id + '|' + teamOf(r);
    if (!groups.has(key)) groups.set(key, { project: r.project, team: teamOf(r), items: [] });
    groups.get(key).items.push(items[k]);
  });
  const projects = new Set([...groups.values()].map(g => g.project.id));
  const doi = [...groups.values()].map(g => {
    const pdf = defectPdfUrl(g.project.id, g.team);
    const lines = [`🔧 ${g.team} — ${g.items.length} lỗi${projects.size > 1 || !project ? ' · ' + g.project.name : ''}`];
    for (const it of g.items) {
      const due = it.han ? ` — hạn ${ddmm(it.han)}${it.qua_han ? ' (QUÁ HẠN)' : ''}` : '';
      lines.push(`• ${it.ma} ${it.mo_ta}${it.vi_tri ? ' — ' + it.vi_tri : ''}${due}${it.status === 'FIXING' ? ' — đã báo sửa, chờ kiểm' : ''}`);
    }
    lines.push(`📄 Ảnh + PDF: ${pdf}`);
    lines.push(`Sửa xong nhắn "<mã lỗi> xong" kèm ảnh (VD "${g.items[0].ma} xong").`);
    return { doi: g.team, cong_trinh: g.project.name, so_loi: g.items.length, pdf, text: lines.join('\n') };
  });
  const tong = [...projects].map(id => ({ cong_trinh: [...groups.values()].find(g => g.project.id === id).project.name, pdf: defectPdfUrl(id, '*') }));
  const text = !items.length ? 'Không có lỗi nào khớp.'
    : [...doi.map(d => d.text), ...(doi.length > 1 ? tong.map(t => `📄 Tổng hợp mọi đội${tong.length > 1 ? ' · ' + t.cong_trinh : ''}: ${t.pdf}`) : [])].join('\n\n');
  return { so_loi: list.length, items, doi, pdf_tong: tong, text,
    huong_dan: 'Gửi cho từng đội đúng đoạn "doi[i].text" của đội đó (mỗi đội 1 tin). Gửi anh Quang / công ty thì gửi "text" hoặc link pdf_tong.' };
}

/** Dữ liệu cho PDF dựng ở server: lỗi đang mở của 1 công trình. teamH = mã băm tên đội ('0' = mọi đội). */
export async function defectRowsForPdf({ projectId, idPrefix, teamH = '00000' }) {
  const today = todayVN();
  if (!projectId) {
    const all = await listProjects({ source: 'construction', include_closed: true });
    const hit = all.filter(p => String(p.id).startsWith(idPrefix));
    if (hit.length !== 1) throw new CoreError(404, 'Không tìm thấy công trình của link này');
    projectId = hit[0].id;
  }
  const { rows, names } = await loadRows(projectId);
  let list = rows.filter(r => r.issue.status !== 'RESOLVED');
  let team = '*';
  if (teamH !== '00000') {
    const all = rows.filter(r => teamHash(teamOf(r)) === teamH);
    team = all.length ? teamOf(all[0]) : 'Đội';
    list = list.filter(r => teamHash(teamOf(r)) === teamH);
  }
  list.sort((a, b) => (a.issue.dueDate || '9') < (b.issue.dueDate || '9') ? -1 : 1);
  return { projectName: names.get(projectId) || '', team, today, items: list.map(r => view(r, today)) };
}

/** Trang web cho đội thầu (/d/<token>): lỗi đang mở kèm mọi ảnh + số tổng hợp. teamH '00000' = cả công trình. */
export async function defectBoard({ idPrefix, teamH = '00000' }) {
  const today = todayVN();
  const all = await listProjects({ source: 'construction', include_closed: true });
  const hit = all.filter(p => String(p.id).startsWith(idPrefix));
  if (hit.length !== 1) throw new CoreError(404, 'Không tìm thấy công trình của link này');
  const projectId = hit[0].id;
  const { rows, names } = await loadRows(projectId);
  let mine = rows, team = '*';
  if (teamH !== '00000') {
    mine = rows.filter(r => teamHash(teamOf(r)) === teamH);
    team = mine.length ? teamOf(mine[0]) : 'Đội';
  }
  const open = mine.filter(r => r.issue.status !== 'RESOLVED');
  open.sort((a, b) => (a.issue.dueDate || '9') < (b.issue.dueDate || '9') ? -1 : 1);
  const late = r => !!r.issue.dueDate && r.issue.dueDate < today;
  const count = list => ({
    mo: list.filter(r => r.issue.status !== 'RESOLVED').length,
    qua_han: list.filter(r => r.issue.status !== 'RESOLVED' && late(r)).length,
    cho_kiem: list.filter(r => r.issue.status === 'FIXING').length,
    da_dong: list.filter(r => r.issue.status === 'RESOLVED').length,
  });
  const byTeam = new Map();
  for (const r of mine) { const k = teamOf(r); if (!byTeam.has(k)) byTeam.set(k, []); byTeam.get(k).push(r); }
  return {
    cong_trinh: names.get(projectId) || '', doi: team, ngay: today, tong: count(mine),
    theo_doi: team === '*' ? [...byTeam.entries()].map(([doi, list]) => ({ doi, ...count(list) })).filter(x => x.mo || x.da_dong).sort((a, b) => b.qua_han - a.qua_han || b.mo - a.mo) : [],
    loi: open.slice(0, 200).map(r => ({ ...view(r, today), iid: r.issue.id, tid: r.task.id, ngay_tao: vnDay(r.issue.createdAt), anh: photosOf(r.issue).slice(0, 6), muc_do: r.issue.severity || null, bao_sua_luc: r.issue.fixReportedAt || null })),
  };
}

async function findOne(code, project) {
  const c = normCode(code);
  if (c.length < 5 || c.length > 14) throw new CoreError(400, 'Mã lỗi không hợp lệ. VD "SN1012-3" hoặc mã cũ "L7K2Q"');
  const { rows } = await loadRows(project);
  const hits = rows.filter(r => normCode(r.code) === c);
  if (!hits.length) throw new CoreError(404, `Không thấy lỗi ${c}${project ? ' ở công trình này' : ' ở công trình đang chạy'}`);
  if (hits.length > 1) throw new CoreError(409, `Mã ${c} trùng ở ${hits.length} lỗi, cần nói rõ công trình`, hits.map(h => ({ cong_trinh: h.project.name, mo_ta: h.issue.title })));
  return hits[0];
}

const missingFn = m => /function|does not exist|schema cache|PGRST202/i.test(m || '');

async function patchIssue(taskId, issueId, patch) {
  const d = db();
  if (typeof d.rpc === 'function') {
    const r = await d.rpc('dqh_patch_issue', { p_task_id: taskId, p_issue_id: issueId, p_patch: patch });
    if (!r.error) { if (r.data === false) throw new CoreError(404, 'Lỗi không còn trên hạng mục'); return; }
    if (!missingFn(r.error.message)) throw new CoreError(500, 'Không lưu được lỗi: ' + r.error.message);
  }
  const rows = check(await d.from('construction_tasks').select('issues').eq('id', taskId), 'đọc lỗi') || [];
  const cur = Array.isArray(rows[0]?.issues) ? rows[0].issues : [];
  if (!cur.some(x => x?.id === issueId)) throw new CoreError(404, 'Lỗi không còn trên hạng mục');
  check(await d.from('construction_tasks').update({ issues: cur.map(x => (x?.id === issueId ? { ...x, ...patch } : x)) }).eq('id', taskId), 'lưu lỗi');
}

async function appendIssue(taskId, issue) {
  const d = db();
  if (typeof d.rpc === 'function') {
    const r = await d.rpc('dqh_append_issue', { p_task_id: taskId, p_issue: issue });
    if (!r.error) return;
    if (!missingFn(r.error.message)) throw new CoreError(500, 'Không lưu được lỗi: ' + r.error.message);
  }
  const rows = check(await d.from('construction_tasks').select('issues').eq('id', taskId), 'đọc lỗi') || [];
  const cur = Array.isArray(rows[0]?.issues) ? rows[0].issues : [];
  check(await d.from('construction_tasks').update({ issues: [issue, ...cur] }).eq('id', taskId), 'thêm lỗi');
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[)/i;

/** Ảnh từ Zalo/Telegram có link hết hạn sau vài ngày → tải về và lưu lại vào kho ảnh của app. */
export async function keepPhoto(url, projectId, kind) {
  let u;
  try { u = new URL(String(url)); } catch { throw new CoreError(400, 'Link ảnh không hợp lệ'); }
  if (u.protocol !== 'https:' || PRIVATE_HOST.test(u.hostname)) throw new CoreError(400, 'Link ảnh phải là https công khai');
  if (u.pathname.includes('/storage/v1/object/public/project-media/')) return u.toString();
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 15000);
  let res;
  try { res = await fetch(u, { signal: ctl.signal, redirect: 'follow' }); } catch { throw new CoreError(502, 'Không tải được ảnh từ link'); } finally { clearTimeout(tm); }
  const type = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!res.ok || !type.startsWith('image/')) throw new CoreError(400, 'Link không phải ảnh hoặc đã hết hạn');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 10 * 1024 * 1024) throw new CoreError(400, 'Ảnh lớn hơn 10MB');
  const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
  const path = `hang-muc/${projectId}/${kind}-bot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`;
  const st = db().storage.from('project-media');
  const up = await st.upload(path, buf, { contentType: type, upsert: false });
  if (up.error) throw new CoreError(500, 'Không lưu được ảnh: ' + up.error.message);
  return st.getPublicUrl(path).data.publicUrl;
}

/**
 * Đội thầu báo đã sửa NGAY TRÊN TRANG LỖI CỦA ĐỘI (link có ký, không đăng nhập): gửi ảnh sau khi sửa.
 * Chỉ sửa được lỗi thuộc đúng công trình + đội của link. Lỗi chuyển sang "chờ giám sát kiểm", KHÔNG tự đóng.
 */
export async function reportFixedFromBoard({ idPrefix, teamH = '00000', issueId, taskId, image, note }) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(image || ''));
  if (!m) throw new CoreError(400, 'Cần 1 ảnh chụp chỗ đã sửa (JPG/PNG).');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 2000) throw new CoreError(400, 'Ảnh hỏng, chụp lại giúp.');
  if (buf.length > 3 * 1024 * 1024) throw new CoreError(413, 'Ảnh lớn hơn 3MB.');
  // Kiểm tra đúng là file ảnh (chữ ký đầu file), không tin theo khai báo
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8, isPng = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isWebp = buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
  if (!isJpg && !isPng && !isWebp) throw new CoreError(400, 'File không phải ảnh.');

  // Tìm lỗi: trang gửi kèm mã hạng mục → chỉ đọc đúng 1 hạng mục (nhanh). Trang bản cũ không gửi → dò cả công trình như trước.
  const find = async () => {
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (UUID.test(String(taskId || ''))) {
      const rows = check(await db().from('construction_tasks').select('id,name,project_id,subcontractor,status,issues').eq('id', taskId).limit(1), 'đọc hạng mục') || [];
      const t = rows[0];
      if (!t || !String(t.project_id).startsWith(idPrefix)) return null;
      const i = (Array.isArray(t.issues) ? t.issues : []).find(x => x && x.id === String(issueId || ''));
      return i ? { code: defectCode(i), issue: i, task: t, project: { id: t.project_id } } : null;
    }
    const all = await listProjects({ source: 'construction', include_closed: true });
    const hit = all.filter(p => String(p.id).startsWith(idPrefix));
    if (hit.length !== 1) throw new CoreError(404, 'Không tìm thấy công trình của link này');
    const { rows } = await loadRows(hit[0].id);
    return rows.find(x => x.issue.id === String(issueId || '')) || null;
  };
  // Tìm lỗi và đẩy ảnh lên kho CÙNG LÚC (đỡ 1 lượt chờ); lỗi không hợp lệ thì gỡ ảnh vừa đẩy.
  const type = isPng ? 'image/png' : isWebp ? 'image/webp' : 'image/jpeg';
  const path = `hang-muc/doi-sua-${idPrefix}/loi-sau-doi-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${isPng ? 'png' : isWebp ? 'webp' : 'jpg'}`;
  const st = db().storage.from('project-media');
  const [found, up] = await Promise.allSettled([find(), st.upload(path, buf, { contentType: type, upsert: false })]);
  const uploaded = up.status === 'fulfilled' && !up.value.error;
  const drop = () => { if (uploaded && typeof st.remove === 'function') return st.remove([path]).catch(() => {}); };
  if (found.status === 'rejected') { await drop(); throw found.reason; }
  const r = found.value;
  if (!r || !(teamH === '00000' || teamHash(teamOf(r)) === teamH)) { await drop(); throw new CoreError(404, 'Không thấy lỗi này trong danh sách của đội'); }
  if (r.issue.status === 'RESOLVED') { await drop(); throw new CoreError(409, `${r.code} đã được giám sát đóng rồi.`); }
  if (!uploaded) throw new CoreError(500, 'Không lưu được ảnh: ' + (up.status === 'fulfilled' ? up.value.error.message : (up.reason?.message || 'lỗi kho ảnh')));
  const url = st.getPublicUrl(path).data.publicUrl;
  await patchIssue(r.task.id, r.issue.id, { status: 'FIXING', photoAfter: url, fixNote: note ? String(note).slice(0, 300) : null,
    fixReportedAt: new Date().toISOString(), fixReportedBy: `${teamOf(r)} (trang lỗi của đội)` });
  await announceProject(r.project.id);     // giám sát đang mở app thấy "chờ kiểm" ngay
  await notifySafe(() => notifyFixReported({ projectId: r.project.id, team: teamOf(r), code: r.code, title: r.issue.title }));   // Zalo cho giám sát
  return { ok: true, ma: r.code, anh_sua: url, trang_thai: STATUS_LABEL.FIXING };
}

/** Tổ báo đã sửa: bắt buộc có ảnh sau khi sửa. Chuyển sang "chờ giám sát kiểm", KHÔNG đóng lỗi. */
export async function reportFixed({ code, project, photo_url, note } = {}, actor) {
  const r = await findOne(code, project);
  if (r.issue.status === 'RESOLVED') return { ma: r.code, trang_thai: STATUS_LABEL.RESOLVED, text: `${r.code} đã được giám sát đóng rồi.` };
  if (!photo_url) throw new CoreError(400, `Cần ảnh sau khi sửa cho ${r.code}. Nhắn lại kèm ảnh chụp chỗ đã sửa.`);
  const url = await keepPhoto(photo_url, r.project.id, 'loi-sau');
  await patchIssue(r.task.id, r.issue.id, { status: 'FIXING', photoAfter: url, fixNote: note ? String(note).slice(0, 500) : null, fixReportedAt: new Date().toISOString(), fixReportedBy: actor?.full_name || actor?.name || null });
  await announceProject(r.project.id);
  await notifySafe(() => notifyFixReported({ projectId: r.project.id, team: r.team || r.task.subcontractor, code: r.code, title: r.issue.title }));
  return { ma: r.code, cong_trinh: r.project.name, hang_muc: r.task.name, trang_thai: STATUS_LABEL.FIXING, anh_sua: url,
    text: `Đã ghi nhận ${r.code} (${r.issue.title || 'lỗi'}) sửa xong, chờ giám sát DQH kiểm tại chỗ rồi mới đóng.` };
}

/** Giám sát kiểm thấy chưa đạt: trả lỗi về "chưa sửa", bỏ ảnh sửa cũ. */
export async function reopenDefect({ code, project, note } = {}) {
  const r = await findOne(code, project);
  await patchIssue(r.task.id, r.issue.id, { status: 'OPEN', photoAfter: null, reopenNote: note ? String(note).slice(0, 500) : null, reopenedAt: new Date().toISOString() });
  return { ma: r.code, trang_thai: STATUS_LABEL.OPEN, text: `${r.code} chưa đạt, đã trả về cho tổ sửa lại.${note ? ' Ghi chú: ' + note : ''}` };
}

/** Ghi lỗi mới từ ảnh giám sát gửi vào nhóm. Bắt buộc: công trình, mô tả, ảnh. Hạng mục tự chọn nếu đội chỉ có 1 hạng mục đang chạy. */
export async function addDefect({ project, title, photo_url, floor, area, team, task, severity, due_date } = {}, actor) {
  if (!project || !title || !photo_url) throw new CoreError(400, 'Cần công trình (project), mô tả lỗi (title) và ảnh (photo_url)');
  if (due_date && !isIsoDate(due_date)) throw new CoreError(400, 'due_date phải dạng YYYY-MM-DD');
  const p = await ctProject(project);
  const { tasks, rows } = await loadRows(p);
  const notDone = tasks.filter(t => !/done|xong|hoàn thành/i.test(String(t.status || '')));
  let pickT;
  if (task) {
    const f = fold(task);
    const m = tasks.filter(t => fold(t.name).includes(f));
    if (m.length !== 1) throw new CoreError(m.length ? 409 : 404, m.length ? 'Nhiều hạng mục khớp, chọn 1' : `Không có hạng mục "${task}"`, (m.length ? m : notDone).slice(0, 15).map(t => t.name));
    pickT = m[0];
  } else {
    const byTeam = team ? notDone.filter(t => fold(t.subcontractor) && (fold(t.subcontractor).includes(fold(team)) || fold(team).includes(fold(t.subcontractor)))) : [];
    const doing = notDone.filter(t => /doing|đang/i.test(String(t.status || '')));
    pickT = byTeam.length === 1 ? byTeam[0] : (!team && doing.length === 1 ? doing[0] : null);
    if (!pickT) throw new CoreError(409, 'Lỗi này thuộc hạng mục nào? Hỏi lại người gửi.', (byTeam.length ? byTeam : doing.length ? doing : notDone).slice(0, 15).map(t => t.name));
  }
  const url = await keepPhoto(photo_url, p.id, 'loi');
  const sev = severity === 'HIGH' ? 'HIGH' : 'MEDIUM';
  const issue = {
    id: randomUUID(), title: String(title).trim().slice(0, 300), description: '', status: 'OPEN', severity: sev,
    photoBefore: url, photos: [url], photoAfter: null, createdAt: new Date().toISOString(),
    dueDate: due_date || addDays(todayVN(), DUE_DAYS[sev]), team: team ? String(team).trim() : (pickT.subcontractor || null),
    floor: floor || null, area: area || null, source: 'bot', createdBy: actor?.full_name || null,
  };
  // Mã có nghĩa: nghề của đội (tra danh bạ tổ đội, không có thì lấy theo tên đội) - ngày tháng - thứ tự
  let trade = '';
  if (issue.team) {
    const { data: subs } = await db().from('construction_subcontractors').select('name, trade');
    trade = (subs || []).find(x => fold(x.name) === fold(issue.team))?.trade || '';
  }
  issue.code = newDefectCode(rows.map(r => r.code), codeAbbr(trade || issue.team), todayVN());
  await appendIssue(pickT.id, issue);
  const code = issue.code;
  return { ma: code, cong_trinh: p.name, hang_muc: pickT.name, doi: issue.team, han: issue.dueDate,
    text: `Đã ghi lỗi ${code}: ${issue.title}${locOf(issue) ? ' — ' + locOf(issue) : ''}. Đội ${issue.team || '(chưa gán)'} sửa trước ${ddmm(issue.dueDate)}.` };
}
