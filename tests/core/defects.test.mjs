// Lỗi thi công qua trợ lý/bot Zalo: mã lỗi, xem theo đội, thợ báo "<mã> xong" + ảnh, giám sát trả "chưa đạt", ghi lỗi mới.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { _setDbForTest } from '../../lib/core/db.js';
import { defectCode, normCode, codeAbbr, newDefectCode, listDefects, reportFixed, reopenDefect, addDefect, keepPhoto } from '../../lib/core/defects.js';
import { callTool, TOOLS } from '../../lib/core/mcp.js';
import { todayVN } from '../../lib/core/text.js';
import { fakeDb, seed, PR, P } from './fake-db.mjs';

process.env.SHARE_SECRET ??= 'test-secret';
const today = todayVN();
let F;
const writer = () => ({ key_id: 'k1', name: 'test', scopes: ['read', 'write'], actor: { id: P.quang, full_name: 'Võ Ngọc Quang' } });
const reader = () => ({ key_id: 'k2', name: 'chỉ đọc', scopes: ['read'], actor: null });

const issue = (id, o = {}) => ({ id, title: 'Lỗi ' + id, status: 'OPEN', severity: 'MEDIUM', photoBefore: 'https://x.supabase.co/storage/v1/object/public/project-media/a.jpg', photos: [], photoAfter: null, createdAt: today, dueDate: '2000-01-05', team: 'Tổ sơn', floor: 'Lầu 2', area: 'sảnh', ...o });

beforeEach(() => {
  const s = seed(today);
  s.construction_tasks = [
    { id: 'ct1', project_id: PR.ct, name: 'Thi công sơn bả', subcontractor: 'Tổ sơn', status: 'DOING', issues: [issue('i-1'), issue('i-2', { status: 'FIXING', photoAfter: 'https://x/after.jpg' }), issue('i-3', { status: 'RESOLVED' })] },
    { id: 'ct2', project_id: PR.ct, name: 'Điện hoàn thiện', subcontractor: 'Cty Điện Minh Phát', status: 'TODO', issues: [issue('i-4', { team: 'Cty Điện Minh Phát', dueDate: '2999-01-01' })] },
    { id: 'ct3', project_id: PR.core, name: 'không phải thi công', issues: [issue('i-9')] },
  ];
  F = fakeDb(s);
  const uploads = [];
  F.storage = { from: () => ({ upload: async (path, buf, o) => { uploads.push({ path, size: buf.length, type: o.contentType }); return { data: { path }, error: null }; },
    getPublicUrl: path => ({ data: { publicUrl: 'https://x.supabase.co/storage/v1/object/public/project-media/' + path } }) }) };
  F.uploads = uploads;
  _setDbForTest(F);
  globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } });
});

const issuesOf = id => F.tables.construction_tasks.find(t => t.id === id).issues;

test('mã lỗi: cố định, dạng L + 4 ký tự, app và server ra cùng mã', () => {
  const ids = ['i-1', '0b7e8f2c-1d2e-4f00-9abc-1234567890ab', 'x'];
  const out = buildSync({ entryPoints: ['src/pages/congtruong/hangMucLogic.ts'], bundle: true, write: false, format: 'cjs', platform: 'node' });
  const m = { exports: {} }; new Function('module', 'exports', out.outputFiles[0].text)(m, m.exports);
  for (const id of ids) {
    assert.match(defectCode(id), /^L[0-9A-Z]{4}$/);
    assert.equal(defectCode(id), defectCode(id));
    assert.equal(m.exports.defectCode(id), defectCode(id), 'app và server lệch mã');
  }
  assert.equal(normCode('l-' + defectCode('i-1').slice(1).toLowerCase()), defectCode('i-1'));
  assert.equal(normCode(defectCode('i-1').slice(1)), defectCode('i-1'));
});

test('mã lỗi có nghĩa: nghề - ngày tháng - thứ tự; app và server ra cùng mã; gõ kiểu nào cũng khớp', () => {
  const out = buildSync({ entryPoints: ['src/pages/congtruong/hangMucLogic.ts'], bundle: true, write: false, format: 'cjs', platform: 'node' });
  const m = { exports: {} }; new Function('module', 'exports', out.outputFiles[0].text)(m, m.exports);
  const cases = [['Sơn nước', 'SN'], ['Tổ ốp lát', 'OL'], ['Tổ sơn', 'SO'], ['Tổ điện nước', 'DN'], ['NCC thang máy', 'TM'], ['Đội Poli (đá mài)', 'PO'], ['Tổ xây – tô', 'XT'], ['Xưởng gỗ DQH', 'GD'], ['Tổ sơn hiệu ứng', 'SHU'], ['', 'L'], [null, 'L']];
  for (const [name, want] of cases) { assert.equal(codeAbbr(name), want, String(name)); assert.equal(m.exports.codeAbbr(name), want, 'app lệch: ' + name); }
  assert.equal(newDefectCode([], 'SN', '2026-12-10'), 'SN1012-1');
  assert.equal(newDefectCode(['SN1012-1', 'SN1012-2', 'OL1012-7', 'SN0912-9', 'L7K2Q'], 'SN', '2026-12-10'), 'SN1012-3');
  assert.equal(newDefectCode(['SN1012-9', 'SN1012-10'], 'SN', '2026-12-10'), 'SN1012-11');
  assert.equal(m.exports.newDefectCode(['SN1012-1'], 'SN', '2026-12-10'), 'SN1012-2');
  assert.equal(defectCode({ id: 'i-1', code: 'SN1012-3' }), 'SN1012-3');
  assert.equal(defectCode({ id: 'i-1' }), defectCode('i-1'));
  assert.equal(m.exports.defectCode({ id: 'i-1', code: 'SN1012-3' }), 'SN1012-3');
  for (const typed of ['SN1012-3', 'sn1012-3', 'sn 1012 3', 'sn10123', 'SN-1012-3']) assert.equal(normCode(typed), normCode('SN1012-3'), typed);
});

test('xem lỗi đang mở theo đội, có text đăng nhóm Zalo, không lẫn công trình thiết kế', async () => {
  const r = await listDefects({ team: 'tổ sơn' });
  assert.deepEqual(r.items.map(i => i.ma).sort(), [defectCode('i-1'), defectCode('i-2')].sort());
  assert.match(r.text, /Tổ sơn — 2 lỗi/);
  assert.match(r.text, /QUÁ HẠN/);
  assert.match(r.text, /xong/);
  const all = await listDefects({ status: 'all' });
  assert.equal(all.so_loi, 4, 'lỗi ở dự án thiết kế không được tính');
  assert.equal((await listDefects({ status: 'waiting' })).items[0].ma, defectCode('i-2'));
  assert.equal((await listDefects({ status: 'overdue' })).so_loi, 2);
});

test('thợ báo xong: bắt buộc ảnh, ảnh được lưu lại vào kho app, lỗi chờ kiểm chứ không đóng', async () => {
  const code = defectCode('i-1');
  await assert.rejects(reportFixed({ code }), /Cần ảnh sau khi sửa/);
  const r = await reportFixed({ code: code.toLowerCase(), photo_url: 'https://zalo-cdn.example.com/p.jpg', note: 'đã dời đế âm' }, { full_name: 'Tổ sơn' });
  const i = issuesOf('ct1').find(x => x.id === 'i-1');
  assert.equal(i.status, 'FIXING');
  assert.match(i.photoAfter, /project-media\/hang-muc\//);
  assert.equal(F.uploads.length, 1);
  assert.equal(i.fixNote, 'đã dời đế âm');
  assert.match(r.text, /chờ giám sát/);
  assert.equal(issuesOf('ct1').length, 3, 'không được làm mất lỗi khác');
});

test('giám sát trả "chưa đạt": về Chưa sửa, xoá ảnh sửa cũ', async () => {
  await reopenDefect({ code: defectCode('i-2'), note: 'còn lệch 5mm' });
  const i = issuesOf('ct1').find(x => x.id === 'i-2');
  assert.equal(i.status, 'OPEN'); assert.equal(i.photoAfter, null); assert.equal(i.reopenNote, 'còn lệch 5mm');
});

test('ghi lỗi mới: tự chọn hạng mục theo đội, hỏi lại khi không rõ, có hạn sửa', async () => {
  const r = await addDefect({ project: 'Sunrise', title: 'Ổ cắm lệch tim', photo_url: 'https://zalo-cdn.example.com/a.jpg', team: 'Minh Phát', floor: 'Lầu 1', area: 'P.ngủ 1' }, { full_name: 'Thắng' });
  assert.equal(r.hang_muc, 'Điện hoàn thiện');
  const added = issuesOf('ct2')[0];
  assert.equal(added.title, 'Ổ cắm lệch tim'); assert.equal(added.status, 'OPEN'); assert.equal(added.source, 'bot');
  assert.match(r.ma, /^[A-Z0-9]{1,3}\d{4}-1$/);            // mã có nghĩa: nghề - ngày tháng - thứ tự
  assert.equal(added.code, r.ma); assert.equal(defectCode(added), r.ma);
  const again = await reportFixed({ code: r.ma.toLowerCase().replace(/-/g, ' '), photo_url: 'https://a.example.com/fixed.jpg' });
  assert.equal(again.ma, r.ma, 'gõ mã không gạch, chữ thường vẫn phải tìm ra');
  assert.ok(added.dueDate > today);
  await assert.rejects(addDefect({ project: 'Sunrise', title: 'x', photo_url: 'https://a.example.com/b.jpg', team: 'Tổ đá' }), e => e.status === 409);
  await assert.rejects(addDefect({ project: 'Sunrise', title: 'x' }), /ảnh/);
});

test('link ảnh: chặn http và mạng nội bộ, ảnh đã ở kho app thì giữ nguyên', async () => {
  await assert.rejects(keepPhoto('http://a.example.com/x.jpg', PR.ct, 'loi'), /https/);
  await assert.rejects(keepPhoto('https://127.0.0.1/x.jpg', PR.ct, 'loi'), /https/);
  const own = 'https://x.supabase.co/storage/v1/object/public/project-media/hang-muc/a.webp';
  assert.equal(await keepPhoto(own, PR.ct, 'loi'), own);
  globalThis.fetch = async () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } });
  await assert.rejects(keepPhoto('https://a.example.com/x', PR.ct, 'loi'), /không phải ảnh/);
});

test('MCP: tool defects có mặt; khoá chỉ đọc không ghi được; bot không có cách đóng lỗi', async () => {
  const t = TOOLS.find(x => x.name === 'defects');
  assert.ok(t);
  assert.ok(!t.inputSchema.properties.action.enum.some(a => /resolve|close|dong/i.test(a)));
  const r = await callTool('defects', { action: 'list', team: 'sơn' }, reader());
  assert.equal(r.items.length, 2);
  await assert.rejects(callTool('defects', { action: 'report_fixed', code: defectCode('i-1'), photo_url: 'https://a.example.com/p.jpg' }, reader()), /quyền|scope|write/i);
  await callTool('defects', { action: 'report_fixed', code: defectCode('i-1'), photo_url: 'https://a.example.com/p.jpg' }, writer());
  assert.equal(issuesOf('ct1').find(x => x.id === 'i-1').status, 'FIXING');
  assert.ok(F.tables.ai_audit_log.length >= 1, 'lệnh ghi phải vào nhật ký kiểm toán');
});

test('tin cho đội: mỗi đội 1 đoạn ngắn + link PDF, không dán link ảnh dài; có link tổng', async () => {
  process.env.SHARE_SECRET = 'test-secret';
  const r = await listDefects({ project: 'Sunrise' });
  assert.equal(r.doi.length, 2);
  const son = r.doi.find(d => d.doi === 'Tổ sơn');
  assert.equal(son.so_loi, 2);
  assert.match(son.text, /📄 Ảnh \+ PDF: https:\/\/sdqh\.vercel\.app\/l\/[\w.-]+\.pdf/);
  assert.doesNotMatch(r.text, /storage\/v1\/object/, 'không dán link ảnh dài vào tin');
  assert.match(r.text, /Tổng hợp mọi đội/);
  assert.equal(r.pdf_tong.length, 1);
});

test('link PDF ngắn có ký: đúng công trình + đội, sửa token là bị chặn, hết hạn báo rõ', async () => {
  const { signLoi, verifyLoi, teamHash } = await import('../../lib/core/share.js');
  const { defectPdfUrl, defectRowsForPdf } = await import('../../lib/core/defects.js');
  const url = defectPdfUrl(PR.ct, 'Tổ sơn');
  assert.ok(url.length <= 55, 'link phải ngắn: ' + url.length + ' ' + url);
  const tok = url.match(/\/l\/(.+)\.pdf$/)[1];
  assert.deepEqual(verifyLoi(tok), { idPrefix: PR.ct.slice(0, 8), team: teamHash('Tổ sơn') });
  assert.throws(() => verifyLoi(tok.slice(0, -2) + 'xx'), /không hợp lệ/);
  assert.throws(() => verifyLoi(tok.slice(0, 8) + '00000' + tok.slice(13)), /không hợp lệ/, 'không đổi được đội thành "mọi đội"');
  assert.equal(verifyLoi(signLoi(PR.ct, '*')).team, '00000');
  const d = await defectRowsForPdf({ idPrefix: PR.ct.slice(0, 8), teamH: teamHash('Tổ sơn') });
  assert.equal(d.projectName, 'Căn hộ Sunrise Q7'); assert.equal(d.team, 'Tổ sơn');
  assert.deepEqual(d.items.map(i => i.ma).sort(), [defectCode('i-1'), defectCode('i-2')].sort());
  assert.equal((await defectRowsForPdf({ projectId: PR.ct })).items.length, 3);
  await assert.rejects(defectRowsForPdf({ idPrefix: 'ffffffff' }), /Không tìm thấy/);
});

test('HTML PDF lỗi: có mã, vị trí, ảnh sau khi đã báo sửa; không có lỗi thì báo cảm ơn', async () => {
  const { buildDefectsHtml } = await import('../../lib/core/defectsPdf.js');
  const html = buildDefectsHtml({ projectName: 'Q7 <x>', team: 'Tổ sơn', today: '2026-12-08', items: [
    { ma: 'L7K2Q', mo_ta: 'Bộp', vi_tri: 'Lầu 2 · sảnh', hang_muc: 'Sơn', han: '2026-12-10', qua_han: false, status: 'FIXING', img: 'data:image/jpeg;base64,AA', imgAfter: 'data:image/jpeg;base64,BB' }] });
  assert.match(html, /L7K2Q/); assert.match(html, /Lầu 2 · sảnh/); assert.match(html, /class="after"/);
  assert.match(html, /Q7 &lt;x&gt;/, 'phải escape tên');
  assert.match(buildDefectsHtml({ projectName: 'Q7', team: '*', today: '2026-12-08', items: [] }), /Không còn lỗi/);
});

test('đội báo đã sửa trên trang lỗi của đội: đúng đội mới gửi được, ảnh thật mới nhận, lỗi sang chờ kiểm chứ không đóng', async () => {
  const { reportFixedFromBoard } = await import('../../lib/core/defects.js');
  const { teamHash } = await import('../../lib/core/share.js');
  const jpg = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7)]).toString('base64');
  const idPrefix = PR.ct.slice(0, 8);
  // sai đội
  await assert.rejects(() => reportFixedFromBoard({ idPrefix, teamH: teamHash('Cty Điện Minh Phát'), issueId: 'i-1', image: jpg }), /Không thấy lỗi/);
  // không phải ảnh
  await assert.rejects(() => reportFixedFromBoard({ idPrefix, teamH: teamHash('Tổ sơn'), issueId: 'i-1', image: 'data:image/jpeg;base64,' + Buffer.alloc(3000, 65).toString('base64') }), /không phải ảnh/);
  await assert.rejects(() => reportFixedFromBoard({ idPrefix, teamH: teamHash('Tổ sơn'), issueId: 'i-1', image: 'https://x/a.jpg' }), /Cần 1 ảnh/);
  assert.equal(issuesOf('ct1').find(i => i.id === 'i-1').status, 'OPEN');
  // đúng đội + ảnh thật
  const r = await reportFixedFromBoard({ idPrefix, teamH: teamHash('Tổ sơn'), issueId: 'i-1', image: jpg });
  const i1 = issuesOf('ct1').find(i => i.id === 'i-1');
  assert.equal(i1.status, 'FIXING'); assert.equal(i1.photoAfter, r.anh_sua); assert.match(i1.photoAfter, /loi-sau-doi-/); assert.ok(i1.fixReportedAt);
  assert.equal(F.uploads.at(-1).type, 'image/jpeg');
  // link cả công trình cũng gửi được; lỗi của công trình khác thì không
  await reportFixedFromBoard({ idPrefix, teamH: '00000', issueId: 'i-4', image: jpg });
  assert.equal(issuesOf('ct2').find(i => i.id === 'i-4').status, 'FIXING');
  await assert.rejects(() => reportFixedFromBoard({ idPrefix, teamH: '00000', issueId: 'i-9', image: jpg }), /Không thấy lỗi/);
});

test('đội báo đã sửa — đường nhanh theo mã hạng mục: đúng hạng mục/đội mới nhận, hạng mục của công trình khác bị từ chối', async () => {
  const { reportFixedFromBoard } = await import('../../lib/core/defects.js');
  const { teamHash } = await import('../../lib/core/share.js');
  const jpg = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7)]).toString('base64');
  const idPrefix = PR.ct.slice(0, 8);
  const tid = id => F.tables.construction_tasks.find(t => t.id === id);
  // fake-db dùng id ngắn → gán UUID thật cho hạng mục để đi đường nhanh
  tid('ct1').id = '11111111-1111-4111-8111-111111111111'; tid('ct3').id = '33333333-3333-4333-8333-333333333333';
  await assert.rejects(() => reportFixedFromBoard({ idPrefix, teamH: '00000', taskId: '33333333-3333-4333-8333-333333333333', issueId: 'i-9', image: jpg }), /Không thấy lỗi/);
  await assert.rejects(() => reportFixedFromBoard({ idPrefix, teamH: teamHash('Cty Điện Minh Phát'), taskId: '11111111-1111-4111-8111-111111111111', issueId: 'i-1', image: jpg }), /Không thấy lỗi/);
  await reportFixedFromBoard({ idPrefix, teamH: teamHash('Tổ sơn'), taskId: '11111111-1111-4111-8111-111111111111', issueId: 'i-1', image: jpg });
  const t = F.tables.construction_tasks.find(x => x.id === '11111111-1111-4111-8111-111111111111');
  assert.equal(t.issues.find(i => i.id === 'i-1').status, 'FIXING');
  assert.equal(t.issues.find(i => i.id === 'i-2').photoAfter, 'https://x/after.jpg');   // lỗi khác trong cùng hạng mục không bị đụng
});

test('báo Zalo khi đội gửi ảnh sửa: tin riêng cho 2 lỗi đầu, từ lỗi thứ 3 gom 1 tin', async () => {
  const { fixText } = await import('../../lib/core/siteNotify.js');
  const one = fixText({ team: 'Tổ xây – tô', code: 'XT1212-2', title: 'Líp cạnh hốc', project: 'MS trang', n: 1, link: 'https://app' });
  assert.match(one, /Tổ xây – tô báo đã sửa XT1212-2/);
  assert.match(one, /MS trang/);
  const many = fixText({ team: 'Tổ xây – tô', code: 'XT1212-4', title: 'x', project: 'MS trang', n: 3, link: 'https://app' });
  assert.match(many, /gửi thêm ảnh sửa/);
  assert.doesNotMatch(many, /XT1212-4/);
});

test('tin báo lỗi mới: nêu người ghi, số lỗi theo đội; ghi liên tục thì gom', async () => {
  const { newDefectText } = await import('../../lib/core/siteNotify.js');
  const a = newDefectText({ actor: 'Thắng', teams: ['Tổ xây – tô', 'Tổ xây – tô', 'Điện'], project: 'MS trang', n: 1, link: 'https://app' });
  assert.match(a, /Thắng vừa ghi 3 lỗi mới — MS trang/);
  assert.match(a, /Tổ xây – tô \(2\), Điện \(1\)/);
  assert.match(newDefectText({ actor: 'Thắng', teams: ['Điện'], project: 'P', n: 3, link: 'x' }), /liên tục/);
});

test('quét thay đổi 30 phút: nêu hạng mục xong/đổi %, lỗi đóng, ảnh mới; lần đầu thì im lặng', async () => {
  const { snapshotOf, diffSnap } = await import('../../lib/core/siteChanges.js');
  const t = (id, name, progress, end, issues = []) => ({ id, name, progress, end_date: end, subcontractor: 'A', tags: [], issues });
  const a = snapshotOf([t('1', 'Ốp lát', 40, '2026-12-20', [{ status: 'OPEN' }]), t('2', 'Sơn', 0, '2026-12-25')], [{ photo_urls: ['x'] }], '2026-12-17');
  assert.deepEqual(diffSnap(null, a), []);
  const b = snapshotOf([t('1', 'Ốp lát', 100, '2026-12-22', [{ status: 'RESOLVED' }]), t('2', 'Sơn', 30, '2026-12-25'), t('3', 'Điện', 0, '2026-12-30')], [{ photo_urls: ['x', 'y', 'z'] }], '2026-12-17');
  const d = diffSnap(a, b).join('\n');
  assert.match(d, /✔ Xong: Ốp lát/);
  assert.match(d, /Sơn: 0% → 30%/);
  assert.match(d, /Hạng mục mới: Điện/);
  assert.match(d, /Đổi hạn Ốp lát: 20\/12 → 22\/12/);
  assert.match(d, /Đã đóng 1 lỗi/);
  assert.match(d, /2 ảnh mới/);
  assert.deepEqual(diffSnap(b, b), []);
});

test('quét 30 phút: lỗi mới theo đội + chờ kiểm; mốc cũ không có số lỗi thì không báo nhầm', async () => {
  const { snapshotOf, diffSnap } = await import('../../lib/core/siteChanges.js');
  const task = (issues) => ({ id: '1', name: 'Ốp lát', progress: 0, end_date: '2026-12-20', subcontractor: 'Tổ xây', tags: [], issues });
  const a = snapshotOf([task([{ team: 'Tổ xây', status: 'OPEN' }])], [], 'd');
  const b = snapshotOf([task([{ team: 'Tổ xây', status: 'FIXING' }, { team: 'Tổ xây', status: 'OPEN' }, { team: 'Điện', status: 'OPEN' }])], [], 'd');
  const d = diffSnap(a, b).join('\n');
  assert.match(d, /2 lỗi mới: Tổ xây \(1\), Điện \(1\)/);
  assert.match(d, /1 lỗi đội đã sửa, chờ giám sát kiểm/);
  const { all, fixing, ...old } = a;
  assert.doesNotMatch(diffSnap(old, b).join('\n'), /lỗi mới/);
});

test('quét 30 phút: nói rõ ai ghi lỗi và ai chụp ảnh', async () => {
  const { snapshotOf, diffSnap } = await import('../../lib/core/siteChanges.js');
  const task = issues => ({ id: '1', name: 'Ốp lát', progress: 0, end_date: '2026-12-20', subcontractor: 'Tổ xây', tags: [], issues });
  const a = snapshotOf([task([])], [{ engineer_id: 'u1', photo_urls: ['x'] }], 'd');
  const b = snapshotOf([task([{ team: 'Tổ xây', status: 'OPEN', createdBy: 'Ngô Hữu Thắng' }, { team: 'Điện', status: 'OPEN', createdBy: 'Nguyễn Toàn' }, { team: 'Điện', status: 'OPEN', createdBy: 'Nguyễn Toàn' }])],
    [{ engineer_id: 'u1', photo_urls: ['x'] }, { engineer_id: 'u2', photo_urls: ['y', 'z'] }], 'd');
  const d = diffSnap(a, b, { names: { u2: 'Toàn' } }).join('\n');
  assert.match(d, /3 lỗi mới — Ngô Hữu Thắng 1, Nguyễn Toàn 2 ghi/);
  assert.match(d, /2 ảnh mới từ công trường \(Toàn 2\)/);
});
