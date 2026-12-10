// 3 loại báo cáo: khách không bao giờ thấy lỗi / nội bộ; công ty đủ mục; đội xếp theo lỗi mới hôm nay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';

const out = buildSync({ entryPoints: ['src/pages/congtruong/reportText.ts'], bundle: true, write: false, format: 'cjs', platform: 'node' });
const m = { exports: {} }; new Function('module', 'exports', 'require', out.outputFiles[0].text)(m, m.exports, () => ({}));
const R = m.exports;

const at = h => { const d = new Date(); d.setHours(h, 5, 0, 0); return d.toISOString(); };
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
const notes = [
  { id: 'a', work_item: 'Ốp lát WC', notes: '[Lầu 2] [Xong] ốp xong WC master', photo_urls: ['u1'], created_at: at(9) },
  { id: 'b', work_item: null, notes: '[Vật tư về] gạch về 20 thùng', photo_urls: ['u2'], created_at: at(10) },
  { id: 'c', work_item: 'Sơn bả', notes: '[Lửng] bả lớp 2', photo_urls: ['u3'], created_at: at(15) },
  { id: 'd', work_item: null, notes: '[Vệ sinh – an toàn] thợ không đội nón', photo_urls: [], created_at: at(16) },
];
const issues = [
  { issue: { id: 'i1', title: 'Bả tường lồi', status: 'OPEN', createdAt: at(11), floor: 'Lửng' }, team: 'Tổ sơn', task: { name: 'Sơn bả' } },
  { issue: { id: 'i2', title: 'Hở ron', status: 'FIXING', createdAt: '2026-01-01T03:00:00Z' }, team: 'Tổ ốp lát', task: { name: 'Ốp lát WC' } },
  { issue: { id: 'i3', title: 'Cũ', status: 'RESOLVED', createdAt: at(8) }, team: 'Tổ điện', task: { name: 'Điện' } },
];

test('ghi chú lưu/đọc lại được: tầng + nhãn + câu nói', () => {
  const s = R.noteText({ text: 'ốp xong', floor: 'Lầu 2', tag: 'Xong' });
  assert.equal(s, '[Lầu 2] [Xong] ốp xong');
  assert.deepEqual(R.parseNoteText(s), { tags: ['Lầu 2', 'Xong'], text: 'ốp xong' });
});

test('báo cáo khách: chỉ việc đã làm theo buổi, không nhãn nội bộ, không lỗi, không mã', () => {
  const sang = notes.filter(n => !R.isInternal(n) && R.inSession(n.created_at, 'sang'));
  assert.deepEqual(sang.map(n => n.id), ['a']);
  const chieu = notes.filter(n => !R.isInternal(n) && R.inSession(n.created_at, 'chieu'));
  assert.deepEqual(chieu.map(n => n.id), ['c']);
  const body = R.workLines(sang, { showTags: false });
  assert.equal(body, '• Ốp lát WC: ốp xong WC master (Lầu 2)');
  const text = R.clientText({ projectName: 'MS trang', day: today, session: 'sang', body, author: 'Toàn' });
  assert.match(text, /buổi sáng/);
  assert.doesNotMatch(text, /lỗi|gạch về|nón|L[0-9A-Z]{4}\b|Xong\)/i);
});

test('nhật ký công ty: đủ nhân công, việc, sự kiện, lỗi mới, chờ kiểm, ngày mai; bỏ mục trống', () => {
  const s = R.companySections({ work: R.workLines(notes.filter(n => !R.isInternal(n)), { showTags: true }), events: R.workLines(notes.filter(R.isInternal), { showTags: true }),
    workersMain: '4', workersSub: '2', newIssues: R.newToday(issues, today), waiting: R.waitingCheck(issues), tomorrow: '' });
  assert.deepEqual(s.map(x => x.title.replace(/ \(\d+\)/, '')), ['Nhân công', 'Việc đã làm', 'Sự kiện: vật tư, an toàn, vệ sinh', 'Lỗi mới hôm nay', 'Tổ báo đã sửa, chờ giám sát kiểm']);
  assert.match(s[2].body, /gạch về 20 thùng/); assert.match(s[2].body, /không đội nón/);
  assert.match(s[3].body, /Bả tường lồi — Lửng — Tổ sơn/);
  assert.match(s[4].body, /Hở ron/);
});

test('đội: chỉ đội còn lỗi mở, đội có lỗi mới hôm nay lên đầu', () => {
  assert.deepEqual(R.teamsWithOpen(issues, today), [{ team: 'Tổ sơn', open: 1, today: 1 }, { team: 'Tổ ốp lát', open: 1, today: 0 }]);
});

test('đi kiểm: ảnh xếp theo tầng theo thứ tự đi, trong tầng theo giờ; không tầng thì "Chung" cuối', () => {
  const t = h => `2026-12-08T0${h}:00:00Z`;
  const r = R.photosByFloor([
    { url: 'a', floor: 'Tầng trệt', at: t(1) }, { url: 'b', floor: 'Lầu 1', at: t(2) }, { url: 'c', floor: '', at: t(3) },
    { url: 'd', floor: 'Tầng trệt', at: t(4) }, { url: 'e', floor: 'Lầu 1', at: t(5) },
  ]);
  assert.deepEqual(r.map(x => x.url), ['a', 'd', 'b', 'e', 'c']);
  assert.deepEqual([...new Set(r.map(x => x.group))], ['Tầng trệt', 'Lầu 1', 'Chung']);
  assert.equal(R.floorOfNote('[Lầu 2] [Xong] ốp'), 'Lầu 2');
  assert.equal(R.floorOfNote('[Xong] ốp'), '');
});

test('tin Zalo nhật ký: đúng khuôn giám sát đang dùng, có trạng thái và việc ngày mai', () => {
  const t = R.zaloReport({ day: '2026-12-09', session: 'chieu', items: [{ text: 'Ốp lát sàn tầng trệt, len tường', st: 'Hoàn thành' }, { text: 'Thi công thang máy', st: '' }, { text: ' ', st: '' }], tomorrow: ['Tiếp tục ốp đá rối tầng trệt', ''] });
  assert.equal(t, ['Dạ em xin phép cập nhật công việc triển khai trong buổi chiều 09/12/2026', '- Ốp lát sàn tầng trệt, len tường (Hoàn thành)', '- Thi công thang máy', '', 'Dự kiến công việc ngày mai 10/12/2026', '- Tiếp tục ốp đá rối tầng trệt'].join('\n'));
  assert.deepEqual(R.itemsFromText('- Ốp lát (Hoàn thành)\n• Thang máy').map(x => [x.text, x.st]), [['Ốp lát', 'Hoàn thành'], ['Thang máy', '']]);
  assert.deepEqual(R.itemsFromNotes([{ id: 'a', work_item: 'Ốp lát WC', notes: '[Lầu 2] [Xong] ốp xong WC master' }, { id: 'b', notes: '[Lầu 1]' }]).map(x => [x.text, x.st]), [['Ốp lát WC: ốp xong WC master', 'Hoàn thành']]);
});
