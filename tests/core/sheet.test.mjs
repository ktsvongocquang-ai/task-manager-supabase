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
  assert.deepEqual(p.results[0], { row: 3, id: 'a', loi_mo: 2, qua_han: 1, cho_kiem: 1 });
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
  assert.match(p.results[0].ghi_chu, /Còn 1 lỗi mở/);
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

test('Apps Script: có cột STT thì dòng TỔNG và dòng nhóm (có ngày từ công thức) không thành hạng mục', () => {
  const W = 8;
  const raw = [
    ['STT', 'MÔ TẢ', 'KHU VỰC', 'BẮT ĐẦU', 'KẾT THÚC', 'NGÀY', 'TIẾN ĐỘ', 'LỖI'],
    ['', 'TIẾN ĐỘ THI CÔNG TỔNG', '', '26/10/2026', '24/01/2027', '', 0.14],
    ['I', 'TẦNG TRỆT – SẢNH', '', '26/11/2026', '15/12/2026', '', 0.08],
    [1, 'Chà bả tầng trệt', 'Tầng 1', '26/11/2026', '02/12/2026', 7, 0.7],
    ['', '', '', '', '', '', ''],
    ['XVI', 'PHÁT SINH (gõ việc mới vào đây)'],
    [1, '', '', '', '', '', 0.5],
  ].map(r => Array.from({ length: W }, (_, i) => r[i] ?? ''));
  let sent;
  const sh = { getDataRange: () => ({ getValues: () => raw }), getLastColumn: () => W, getLastRow: () => raw.length,
    getRange: () => ({ setValue() { return this; }, setFontWeight() {}, getValues: () => raw.map(() => ['']), setValues() {} }) };
  const ctx = { SpreadsheetApp: { getActive: () => ({ getSheetByName: () => sh, toast() {} }) },
    UrlFetchApp: { fetch: (_u, o) => { sent = JSON.parse(o.payload); return { getContentText: () => '{"rows":[]}', getResponseCode: () => 200 }; } },
    Utilities: {}, Session: {}, ScriptApp: {} };
  new Function(...Object.keys(ctx), sheetScript(PID) + '\ndqhSync();')(...Object.values(ctx));
  assert.deepEqual(sent.rows.map(r => [r.name, r.group, r.progress]), [['Chà bả tầng trệt', 'TẦNG TRỆT – SẢNH', 70]]);
});
