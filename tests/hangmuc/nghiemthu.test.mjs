// Kiểm thử Note lỗi nghiệm thu: node --test tests/hangmuc/nghiemthu.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = buildSync({ entryPoints: ['src/pages/congtruong/nghiemThuLogic.ts'], bundle: true, format: 'esm', platform: 'node', write: false });
const file = join(mkdtempSync(join(tmpdir(), 'nghiemthu-')), 'logic.mjs');
writeFileSync(file, out.outputFiles[0].text);
const L = await import(pathToFileURL(file).href);
const mark = { x: .5, y: .5, rx: .1, ry: .1 };
const iss = (no, over = {}) => ({ id: 'i' + no, code: `NT2712-${no}`, title: 'x', status: 'OPEN', createdAt: '', floor: 'Lầu 1', team: 'Tổ sơn', mark, ...over });

test('số chạy liên tục qua nhiều ngày, không tính mã lỗi chụp thường', () => {
  assert.equal(L.nextNo([]), 1);
  assert.equal(L.nextNo(['NT2712-5', 'SN2712-9', null, 'NT0101-7'].map(code => ({ code }))), 8);
  assert.equal(L.acceptanceCode(8, '2027-01-03'), 'NT0301-8');
});
test('ghim lỗi đã chụp: giữ mã cũ, số ghim nối tiếp, hết nằm trong danh sách chưa ghim', () => {
  const snap = iss(0, { id: 's', code: 'SN2712-9', mark: null });
  assert.equal(L.unpinnedRows([{ id: 't', name: 'x', issues: [snap, iss(4), { ...snap, id: 'd', status: 'RESOLVED' }] }]).length, 1);
  const no = L.nextNo([iss(4), snap]);
  const pinned = { ...snap, mark: { ...mark, no } };
  assert.equal(L.markNo(pinned), 5);
  assert.equal(L.nextNo([iss(4), pinned]), 6);
  assert.equal(L.bornPinned(pinned), false); assert.equal(L.bornPinned(iss(4)), true);
});
test('thay mặt bằng 1 tầng giữ nguyên thẻ khác', () => {
  let t = L.withPlan(['loi-chung'], 'Lầu 1', 'https://a/1.jpg');
  t = L.withPlan(t, 'Lầu 2', 'https://a/2.jpg');
  t = L.withPlan(t, 'lầu 1', 'https://a/3.jpg');
  assert.deepEqual(t, ['loi-chung', 'mat_bang:Lầu 2|https://a/2.jpg', 'mat_bang:lầu 1|https://a/3.jpg']);
  assert.deepEqual(L.plansOf(t), { 'Lầu 2': 'https://a/2.jpg', 'lầu 1': 'https://a/3.jpg' });
});
test('chạm ra vòng tròn, kéo ra bầu dục, không lọt ra ngoài bản vẽ', () => {
  const img = { w: 1000, h: 500 };
  assert.deepEqual(L.markFromDrag({ x: 500, y: 250 }, { x: 502, y: 251 }, img, 20), { x: .5, y: .5, rx: .02, ry: .04 });
  assert.deepEqual(L.markFromDrag({ x: 900, y: 100 }, { x: 1200, y: 300 }, img, 20), { x: .95, y: .4, rx: .04999999999999999, ry: .19999999999999998 });
});
test('gộp lỗi chờ gửi, không trùng; chia tờ theo tầng', () => {
  const tasks = [{ id: 't', name: 'x', issues: [iss(2), iss(1), iss(9, { mark: null })] }];
  const rows = L.markedRows(tasks, [{ taskId: 't', issue: iss(2) }, { taskId: 't', issue: iss(3, { floor: 'Lầu 2' }) }]);
  assert.deepEqual(rows.map(r => r.no), [1, 2, 3]);
  const pages = L.sheetPages(rows, { 'Lầu 1': 'a', 'Lầu 2': 'b', 'Mái': 'c' }, 1);
  assert.deepEqual(pages.map(p => [p.floor, p.part, p.parts, p.rows[0].no]), [['Lầu 1', 1, 2, 1], ['Lầu 1', 2, 2, 2], ['Lầu 2', 1, 1, 3]]);
});
test('tờ hình: 8 hình/tờ, có ảnh sửa thì kèm Trước / Đã sửa, bỏ lỗi không hình', () => {
  const rows = L.markedRows([{ id: 't', name: 'x', issues: [iss(1), iss(2, { photos: ['a'], photoAfter: 'b' }), iss(3, { photos: ['1', '2', '3', '4', '5', '6', '7'] })] }]);
  const s = L.photoSheets(rows, { 'Lầu 1': 'p' });
  assert.deepEqual(s.map(x => x.length), [8, 1]);
  assert.deepEqual(s[0].slice(0, 3).map(c => [c.row.no, c.tag]), [[2, 'Trước'], [2, 'Đã sửa'], [3, '']]);
});
test('thay đổi chờ gửi đắp đúng lỗi, không đụng dữ liệu gốc', () => {
  const tasks = [{ id: 't', name: 'x', issues: [iss(1, { mark: null }), iss(2)] }, { id: 'k', name: 'y', issues: [iss(1, { mark: null })] }];
  const out = L.withPatches(tasks, [{ id: 'i1', taskId: 't', patch: { mark: { ...mark, no: 3 } } }]);
  assert.equal(out[0].issues[0].mark.no, 3); assert.equal(tasks[0].issues[0].mark, null); assert.equal(out[1], tasks[1]);
});
