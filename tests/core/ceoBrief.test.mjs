import test from 'node:test';
import assert from 'node:assert/strict';
import { projectBrief } from '../../lib/core/ceoBrief.js';

const today = '2026-12-10';
test('báo cáo tối: đếm ghi nhanh, lỗi, trễ, mục tiêu tuần; chỉ tính hạng mục của Sheet', () => {
  const tasks = [
    { id: 'a', name: 'Sơn tường', status: 'DOING', progress: 50, end_date: '2026-12-04', tags: ['sheet'], subcontractor: 'Tổ sơn',
      issues: [{ id: 'i1', status: 'OPEN', dueDate: '2026-12-08', createdAt: '2026-12-10T02:00:00Z' }, { id: 'i2', status: 'FIXING', dueDate: '2026-12-20' }, { id: 'i3', status: 'RESOLVED' }] },
    { id: 'b', name: 'Ốp lát', status: 'DONE', progress: 100, end_date: '2026-12-09', tags: ['sheet'], issues: [] },
    { id: 'c', name: 'Hạng mục mẫu cũ', status: 'TODO', progress: 0, end_date: '2026-11-01', tags: [], issues: [] },
  ];
  const logs = [
    { date: today, entry_mode: 'photo', notes: '[Lầu 2] sơn lót xong', work_item: 'Sơn tường', photo_urls: ['x', 'y'] },
    { date: today, entry_mode: 'note', notes: '[Vật tư về]', photo_urls: [] },
    { date: '2026-12-09', entry_mode: 'full', today_summary: 'hôm qua' },
  ];
  const r = projectBrief({ name: 'MS trang', tasks, logs, sent: new Set(['sang']), today });
  assert.deepEqual({ g: r.counts.ghi_nhanh, a: r.counts.anh, nk: r.counts.nhat_ky, moi: r.counts.loi_moi, mo: r.counts.loi_mo, qh: r.counts.loi_qua_han, ck: r.counts.loi_cho_kiem, tre: r.counts.tre, x: r.counts.tuan_xong, t: r.counts.tuan_tong },
    { g: 2, a: 2, nk: false, moi: 1, mo: 2, qh: 1, ck: 1, tre: 1, x: 1, t: 2 });
  assert.match(r.text, /nhật ký CHƯA nộp · gửi chủ nhà: sáng ✓, chiều ✗/);
  assert.match(r.text, /Sơn tường: sơn lót xong/);
  assert.match(r.text, /quá hạn nhiều nhất: Tổ sơn, 1 lỗi/);
  assert.match(r.text, /1 hạng mục trễ — lâu nhất: Sơn tường \(6 ngày\)/);
  assert.match(r.text, /Mục tiêu tuần 07\/12–13\/12: 1\/2 xong/);
  assert.deepEqual(r.watch, ['MS trang: 1 lỗi quá hạn']);
});
