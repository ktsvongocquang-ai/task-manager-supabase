import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, lateText, weekText } from '../../lib/core/zaloCommands.js';

test('lệnh Zalo: nhận từ ngắn, có/không dấu, kèm tên công trình; câu thường thì bỏ qua', () => {
  assert.deepEqual(parseCommand('BC'), { cmd: 'bc', q: '' });
  assert.deepEqual(parseCommand('báo cáo'), { cmd: 'bc', q: '' });
  assert.deepEqual(parseCommand('Trễ.'), { cmd: 'tre', q: '' });
  assert.deepEqual(parseCommand('trễ trang'), { cmd: 'tre', q: 'trang' });
  assert.deepEqual(parseCommand('mục tiêu tuần ms trang'), { cmd: 'tuan', q: 'ms trang' });
  assert.deepEqual(parseCommand('lỗi'), { cmd: 'loi', q: '' });
  assert.deepEqual(parseCommand('Ảnh hôm nay'), { cmd: 'anh', q: '' });
  assert.deepEqual(parseCommand('?'), { cmd: 'help', q: '' });
  assert.equal(parseCommand('anh ơi mai em nghỉ nhé, có gì báo lại sau'), null);
  assert.equal(parseCommand('ok'), null);
  assert.equal(parseCommand('tuần này MS trang còn vướng gì?'), null);
  assert.equal(parseCommand('tuần này ms trang còn vướng gì'), null);
  assert.equal(parseCommand('lỗi nào nặng nhất?'), null);
  assert.equal(parseCommand('abc@dqh.vn'), null);
});

const today = '2026-12-10';
const tasks = [
  { name: 'Sơn tường', status: 'DOING', progress: 50, end_date: '2026-12-04', tags: ['sheet'], subcontractor: 'Tổ sơn' },
  { name: 'Ốp lát', status: 'DONE', progress: 100, end_date: '2026-12-09', tags: ['sheet'] },
  { name: 'Lắp cửa', status: 'TODO', progress: 0, end_date: '2026-12-12', tags: ['sheet'] },
  { name: 'Mẫu cũ', status: 'TODO', progress: 0, end_date: '2026-11-01', tags: [] },
];
test('lệnh trễ: chỉ hạng mục của Sheet, chưa xong, quá hạn', () => {
  const t = lateText('MS trang', tasks, today);
  assert.match(t, /MS trang — 1 hạng mục trễ/);
  assert.match(t, /Sơn tường — trễ 6 ngày \(hạn 04\/12\), xong 50% · Tổ sơn/);
  assert.doesNotMatch(t, /Mẫu cũ|Ốp lát|Lắp cửa/);
  assert.equal(lateText('X', [tasks[1]], today), '🏗 X: không có hạng mục trễ.');
});
test('lệnh tuần: đếm xong/tổng, liệt kê việc còn lại kể cả việc trễ dồn sang', () => {
  const t = weekText('MS trang', tasks, today);
  assert.match(t, /tuần 07\/12–13\/12: 1\/3 xong/);
  assert.match(t, /Sơn tường — 50%, hạn 04\/12 \(trễ\)/);
  assert.match(t, /Lắp cửa — 0%, hạn 12\/12/);
});
