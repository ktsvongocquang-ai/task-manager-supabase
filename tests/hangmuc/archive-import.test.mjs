// Nhập trang Canva cũ: đọc ngày/buổi từ tên file, giờ lưu đúng buổi, không nhập trùng.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
const load = f => { const o = buildSync({ entryPoints: [f], bundle: true, write: false, format: 'cjs', platform: 'node' }); const m = { exports: {} }; new Function('module', 'exports', o.outputFiles[0].text)(m, m.exports); return m.exports; };
process.env.TZ = 'Asia/Ho_Chi_Minh';
const { parseArchiveName, archiveCreatedAt, archiveNote, importedPages } = load('src/pages/congtruong/archiveImport.ts');
const { buildSitePages, isArchivePage } = load('src/pages/congtruong/hienTruong.ts');

test('đọc tên file', () => {
  assert.deepEqual(parseArchiveName('2026-10-06_sang_t01.jpg'), { date: '2026-10-06', part: 'Sáng', page: 1 });
  assert.deepEqual(parseArchiveName('2026-12-04_chieu_t96.jpg'), { date: '2026-12-04', part: 'Chiều', page: 96 });
  assert.equal(parseArchiveName('IMG_1234.jpg'), null);
  assert.equal(parseArchiveName('2026-02-30_sang_t1.jpg'), null);
});

test('nhập xong xếp đúng buổi và hiện dạng trang lưu trữ, nhập lại bỏ qua', () => {
  const infos = ['2026-10-06_sang_t01.jpg', '2026-10-06_chieu_t02.jpg', '2026-10-12_sang_t08.jpg', '2026-10-12_sang_t09.jpg'].map(parseArchiveName);
  const logs = infos.map((i, k) => ({ id: String(k), date: i.date, created_at: archiveCreatedAt(i), notes: archiveNote(i), photo_urls: ['u' + i.page] }));
  const pages = buildSitePages(logs);
  assert.deepEqual(pages.map(p => [p.date, p.part, p.no, p.photos.map(x => x.url).join()]), [
    ['2026-10-12', 'Sáng', 3, 'u8,u9'], ['2026-10-06', 'Chiều', 2, 'u2'], ['2026-10-06', 'Sáng', 1, 'u1'],
  ]);
  assert.ok(pages.every(isArchivePage));
  assert.deepEqual([...importedPages(logs.map(l => l.notes))].sort((a, b) => a - b), [1, 2, 8, 9]);
  assert.equal(importedPages(['Canva trang 5 không có tag']).size, 0);
});
