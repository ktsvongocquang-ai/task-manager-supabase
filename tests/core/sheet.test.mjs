// Đồng bộ Google Sheet tiến độ <-> app: khớp dòng với hạng mục, không xoá gì, trả số lỗi cho Sheet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSync, signSheet, verifySheet, taskName, sheetScript } from '../../lib/core/sheetSync.js';

process.env.SHARE_SECRET ??= 'test-secret';
const PID = '2c3b62b2-3771-4685-86d4-20a6efd8a6d1';
const iss = (id, o = {}) => ({ id, status: 'OPEN', dueDate: '2026-12-01', ...o });

test('mã kết nối chỉ đúng cho công trình của nó', () => {
  const t = signSheet(PID);
  assert.equal(verifySheet(t), PID);
  assert.throws(() => verifySheet(t.replace('2c3b', '2c3c')), /không hợp lệ/);
  assert.throws(() => verifySheet('abc'), /không hợp lệ/);
});

test('tên hạng mục = mô tả (khu vực), bỏ "Toàn CT"', () => {
  assert.equal(taskName('Chà bả tầng trệt', 'Tầng 1'), 'Chà bả tầng trệt (Tầng 1)');
  assert.equal(taskName('Vệ sinh', 'Toàn CT'), 'Vệ sinh');
  assert.equal(taskName(' Sơn  nước ', ''), 'Sơn nước');
});

test('lần đầu khớp theo tên, lần sau theo ID kể cả khi đổi tên; dòng mới thì thêm', () => {
  const existing = [
    { id: 'a', name: 'Chà bả tầng trệt (Tầng 1)', progress: 0, status: 'TODO', tags: [], issues: [iss('i1'), iss('i2', { status: 'FIXING', dueDate: '2999-01-01' }), iss('i3', { status: 'RESOLVED' })] },
    { id: 'b', name: 'Hạng mục mẫu cũ', issues: [] },
  ];
  const p = planSync(existing, [
    { row: 3, id: '', group: 'TẦNG TRỆT', name: 'Chà bả tầng trệt', area: 'Tầng 1', start: '2026-11-26', end: '2026-12-02', progress: 70 },
    { row: 4, id: '', group: 'TẦNG TRỆT', name: 'Trần thạch cao', area: 'Tầng 1', start: '2026-12-02', end: '2026-12-06', progress: 0 },
  ], '2026-12-08');
  assert.deepEqual(p.updates.map(u => u.id), ['a']);
  assert.equal(p.updates[0].patch.progress, 70);
  assert.equal(p.updates[0].patch.status, 'DOING');
  assert.equal(p.updates[0].patch.days, 7);
  assert.deepEqual(p.updates[0].patch.tags, ['sheet']);
  assert.equal(p.inserts.length, 1);
  assert.equal(p.inserts[0].values.name, 'Trần thạch cao (Tầng 1)');
  assert.deepEqual(p.results[0], { row: 3, id: 'a', loi_mo: 2, qua_han: 1, cho_kiem: 1, ghi_chu: p.results[0].ghi_chu });
  assert.deepEqual(p.orphans.map(t => t.id), ['b']);          // không xoá, chỉ báo

  const p2 = planSync([{ ...existing[0], tags: ['sheet'] }], [{ row: 9, id: 'a', name: 'Chà bả ĐỔI TÊN', area: 'Tầng 1', start: '2026-11-26', end: '2026-12-02', progress: 70 }], '2026-12-08');
  assert.equal(p2.updates[0].id, 'a');
  assert.equal(p2.updates[0].patch.name, 'Chà bả ĐỔI TÊN (Tầng 1)');
  assert.equal(p2.inserts.length, 0);
});

test('100% nhưng còn lỗi mở → giữ Đang làm và ghi chú cho Sheet; hết lỗi → Xong', () => {
  const t = { id: 'a', name: 'Sơn', tags: ['sheet'], issues: [iss('i1')] };
  const p = planSync([t], [{ row: 2, id: 'a', name: 'Sơn', progress: 100 }]);
  assert.equal(p.updates[0].patch.status, 'DOING');
  assert.match(p.results[0].ghi_chu, /^Lỗi mở: L[0-9A-Z]{4} — app giữ "Đang làm"/);
  const q = planSync([{ ...t, issues: [iss('i1', { status: 'RESOLVED' })] }], [{ row: 2, id: 'a', name: 'Sơn', progress: 100 }]);
  assert.equal(q.updates[0].patch.status, 'DONE');
});

test('ngày sai thì báo lỗi dòng đó, không ghi; không đổi gì thì không cập nhật', () => {
  const t = { id: 'a', name: 'Sơn', category: null, progress: 10, status: 'DOING', start_date: '2026-12-01', end_date: '2026-12-03', days: 3, tags: ['sheet'], issues: [] };
  const p = planSync([t], [{ row: 2, id: 'a', name: 'Sơn', start: 'x', end: '2026-12-03', progress: 10 }, { row: 3, name: 'Ốp', start: '2026-12-05', end: '2026-12-01' }]);
  assert.equal(p.updates.length + p.inserts.length, 0);
  assert.deepEqual(p.errors.map(e => e.row), [2, 3]);
  const same = planSync([t], [{ row: 2, id: 'a', name: 'Sơn', start: '2026-12-01', end: '2026-12-03', progress: 10 }]);
  assert.equal(same.updates.length, 0);
});

test('đoạn Apps Script có link kèm mã kết nối và là JavaScript hợp lệ', () => {
  const s = sheetScript(PID);
  assert.ok(s.includes('/api/v1/sheet/sync?t=' + signSheet(PID)));
  assert.doesNotThrow(() => new Function(s));
});

test('nhắc báo cáo chủ nhà: bỏ qua công trình đã gửi, nhắc người phụ trách và người chụp', async () => {
  const { _setDbForTest } = await import('../../lib/core/db.js');
  const { runClientReminder, clientSentJob } = await import('../../lib/core/cron.js');
  const { fakeDb, seed, PR, P } = await import('./fake-db.mjs');
  const { todayVN } = await import('../../lib/core/text.js');
  const day = todayVN();
  const s = seed(day);
  s.ai_cron_runs = [...(s.ai_cron_runs || [])];
  const F = fakeDb(s); _setDbForTest(F);
  const r = await runClientReminder({ session: 'sang', force: true });
  assert.equal(r.session, 'sang');
  assert.ok(Array.isArray(r.reminded));
  const names = r.reminded.map(x => x.cong_trinh);
  // đánh dấu đã gửi cho mọi công trình → lần sau không nhắc ai
  const all = (s.v_projects || []).filter(p => p.source === 'construction');
  for (const p of all) s.ai_cron_runs.push({ job: clientSentJob(p.id, 'sang'), run_date: day });
  _setDbForTest(fakeDb(s));
  const r2 = await runClientReminder({ session: 'sang', force: true });
  assert.equal(r2.reminded.length, 0, 'đã gửi thì không nhắc: ' + names.join(','));
});

test('đội phụ trách đồng bộ 2 chiều: lần đầu theo Sheet; Sheet sửa → app theo (lỗi của đội cũ đi theo); app sửa → trả về Sheet; Sheet không có cột thì không đụng', () => {
  const base = { id: 'a', name: 'Sơn', progress: 0, status: 'TODO', tags: ['sheet'], issues: [iss('i1', { team: 'Tổ sơn' }), iss('i2', { team: 'Tổ điện' })] };
  const row = extra => ({ row: 2, id: 'a', name: 'Sơn', progress: 0, ...extra });
  // Sheet không gửi cột đội → không đổi gì về đội
  let p = planSync([{ ...base, subcontractor: 'Tổ sơn' }], [row({})]);
  assert.equal(p.updates.length, 0); assert.equal(p.results[0].doi, undefined);
  // lần đầu, Sheet có đội → app lấy theo, ghi nhớ nhãn; lỗi đang ghi cho đội cũ của hạng mục đi theo
  p = planSync([{ ...base, subcontractor: 'Tổ sơn' }], [row({ team: 'Sơn Bảo Ngọc' })]);
  assert.equal(p.updates[0].patch.subcontractor, 'Sơn Bảo Ngọc');
  assert.deepEqual(p.updates[0].patch.tags, ['sheet', 'sheet_team:Sơn Bảo Ngọc']);
  assert.deepEqual(p.updates[0].patch.issues.map(i => i.team), ['Sơn Bảo Ngọc', 'Tổ điện']);
  // lần đầu, Sheet trống mà app đã gán → trả về cho Sheet ghi
  p = planSync([{ ...base, subcontractor: 'Tổ sơn' }], [row({ team: '' })]);
  assert.equal(p.results[0].doi, 'Tổ sơn'); assert.equal(p.updates[0].patch.subcontractor, undefined);
  // đã khớp, không ai sửa → không làm gì
  const synced = { ...base, subcontractor: 'Tổ sơn', tags: ['sheet', 'sheet_team:Tổ sơn'] };
  p = planSync([synced], [row({ team: 'Tổ sơn' })]);
  assert.equal(p.updates.length, 0); assert.equal(p.results[0].doi, undefined);
  // app đổi tên đội → trả về Sheet, nhãn theo tên mới
  p = planSync([{ ...synced, subcontractor: 'Sơn nước Bảo Ngọc' }], [row({ team: 'Tổ sơn' })]);
  assert.equal(p.results[0].doi, 'Sơn nước Bảo Ngọc');
  assert.deepEqual(p.updates[0].patch.tags, ['sheet', 'sheet_team:Sơn nước Bảo Ngọc']);
  // cả 2 cùng sửa → Sheet thắng
  p = planSync([{ ...synced, subcontractor: 'Đội A' }], [row({ team: 'Đội B' })]);
  assert.equal(p.updates[0].patch.subcontractor, 'Đội B'); assert.equal(p.results[0].doi, undefined);
  // dòng mới trên Sheet có đội → hạng mục mới mang đội đó
  p = planSync([], [{ row: 5, id: '', name: 'Ốp lát', start: '2026-12-01', end: '2026-12-03', progress: 0, team: 'Tổ ốp lát' }]);
  assert.equal(p.inserts[0].values.subcontractor, 'Tổ ốp lát');
  assert.deepEqual(p.inserts[0].values.tags, ['sheet', 'sheet_team:Tổ ốp lát']);
});
