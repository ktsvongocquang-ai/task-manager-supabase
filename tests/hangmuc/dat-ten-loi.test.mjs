// Đặt tên lỗi: #Số · Tầng · Khu vực — Loại lỗi + Cấu kiện, chi tiết. Lọc theo loại, tìm theo số.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
const o = buildSync({ entryPoints: ['src/pages/congtruong/hangMucLogic.ts'], bundle: true, write: false, format: 'cjs', platform: 'node' });
const m = { exports: {} }; new Function('module', 'exports', o.outputFiles[0].text)(m, m.exports);
const { detectKindPart, composeTitle, isVagueDetail, numberIssues, nextIssueNo, allIssues, filterIssues, issueTag } = m.exports;

test('nhận loại lỗi + cấu kiện từ lời nói', () => {
  assert.deepEqual(detectKindPart('gạch nền bộp 2 viên sát cửa'), { kind: 'Bộp', part: 'Gạch nền' });
  assert.deepEqual(detectKindPart('trần thạch cao thấm nước'), { kind: 'Thấm', part: 'Trần' });
  assert.deepEqual(detectKindPart('cửa đi lệch khung'), { kind: 'Lệch', part: 'Cửa' });
  assert.equal(detectKindPart('ban công bị bẩn').part, undefined); // "ban công" không phải Bẩn của cấu kiện nào
  assert.equal(detectKindPart('đến chiều làm tiếp').part, undefined); // "đến" không phải Đèn
});

test('ghép tên, bỏ câu đệm vô nghĩa', () => {
  assert.equal(composeTitle('Bộp', 'Gạch nền', '2 viên sát cửa'), 'Bộp gạch nền, 2 viên sát cửa');
  assert.equal(composeTitle('Nứt', 'Tường', ''), 'Nứt tường');
  assert.equal(composeTitle('Khác', 'Tường', 'vết lạ'), 'Tường, vết lạ');
  for (const t of ['sửa lại nha', 'Cần xử lý lại', 'vị trí này là đang chưa đạt cần phải xem']) assert.ok(isVagueDetail(t), t);
  assert.ok(!isVagueDetail('2 viên sát cửa'));
});

test('số lỗi theo công trình: lỗi cũ đánh theo thời gian, lỗi mới nối tiếp, không đổi khi thêm', () => {
  const old = [{ id: 'b', createdAt: '2026-12-02' }, { id: 'a', createdAt: '2026-12-01' }];
  assert.deepEqual([...numberIssues(old)].sort(), [['a', 1], ['b', 2]]);
  assert.equal(nextIssueNo(old), 3);
  const withNew = [...old, { id: 'c', createdAt: '2026-12-03', no: 3 }];
  assert.equal(numberIssues(withNew).get('a'), 1);
  assert.equal(issueTag({ id: 'c', no: 3 }), '#3');
});

test('lọc theo loại lỗi, tìm theo số, xếp theo tầng', () => {
  const tasks = [{ id: 't1', name: 'Ốp lát', subcontractor: 'Tổ ốp lát', issues: [
    { id: 'x1', title: 'Bộp gạch nền, 2 viên', kind: 'Bộp', part: 'Gạch nền', floor: 'Lầu 2', area: 'WC master', status: 'OPEN', createdAt: '2026-12-01' },
    { id: 'x2', title: 'Nứt tường', kind: 'Nứt', part: 'Tường', floor: 'Tầng trệt', area: 'Sảnh', status: 'OPEN', createdAt: '2026-12-02' },
    { id: 'x3', title: 'gạch bộp chỗ bếp', floor: 'Tầng trệt', area: 'Bếp', status: 'OPEN', createdAt: '2026-12-03' },
  ] }];
  const rows = allIssues(tasks);
  assert.deepEqual(filterIssues(rows, { status: 'open', kind: 'Bộp' }).map(r => r.issue.id).sort(), ['x1', 'x3']);
  assert.deepEqual(filterIssues(rows, { status: 'open', q: '#2' }).map(r => r.issue.id), ['x2']);
  assert.deepEqual(filterIssues(rows, { status: 'open', q: 'wc' }).map(r => r.issue.id), ['x1']);
  assert.deepEqual(filterIssues(rows, { status: 'open' }).map(r => r.issue.floor), ['Tầng trệt', 'Tầng trệt', 'Lầu 2']);
});
