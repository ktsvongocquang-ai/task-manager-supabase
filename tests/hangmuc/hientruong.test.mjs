// Hiện trường theo buổi: gom ảnh nhật ký thành trang "BUỔI n - NGÀY …" giống bản Canva.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
const o = buildSync({ entryPoints: ['src/pages/congtruong/hienTruong.ts'], bundle: true, write: false, format: 'cjs', platform: 'node' });
const m = { exports: {} }; new Function('module', 'exports', o.outputFiles[0].text)(m, m.exports);
const { buildSitePages, layoutPage, pageTitle, MAX_PER_PAGE, isArchivePage, ARCHIVE_TAG, PAGE_W, PAGE_H } = m.exports;
process.env.TZ = 'Asia/Ho_Chi_Minh';

const log = (id, date, hour, urls, o = {}) => ({ id, date, created_at: `${date}T${String(hour).padStart(2, '0')}:10:00+07:00`, photo_urls: urls, ...o });

test('gom theo ngày + sáng/chiều, đánh số buổi tăng dần, mới nhất trước', () => {
  const pages = buildSitePages([
    log('a', '2026-10-06', 8, ['u1', 'u2']),
    log('b', '2026-10-06', 9, ['u3']),
    log('c', '2026-10-06', 15, ['u4']),
    log('d', '2026-10-07', 10, ['u5']),
    log('e', '2026-10-07', 11, []),
  ]);
  assert.deepEqual(pages.map(p => [p.date, p.part, p.no, p.photos.length]), [
    ['2026-10-07', 'Sáng', 3, 1],
    ['2026-10-06', 'Chiều', 2, 1],
    ['2026-10-06', 'Sáng', 1, 3],
  ]);
  assert.equal(pageTitle(pages[2]), 'BUỔI 1 - NGÀY 06/10/2026');
});

test('gửi CĐT: bỏ ảnh sự cố + ghi nhanh nhãn nội bộ, bỏ ảnh trùng, chú thích có hạng mục', () => {
  const pages = buildSitePages([
    log('a', '2026-12-01', 8, ['x', 'y', 'x'], { incident_photo_urls: ['z'], work_item: 'Ốp lát sảnh', notes: '[Tầng 1] [Đang làm] Ron chưa đều' }),
    log('b', '2026-12-01', 9, ['vt'], { notes: '[Vật tư về] Gạch về 20 thùng' }),
  ]);
  assert.equal(pages.length, 1);
  const p = pages[0];
  assert.deepEqual(p.photos.map(x => x.url), ['x', 'y']);
  assert.equal(p.photos[0].caption, 'Ốp lát sảnh · Ron chưa đều');
  assert.deepEqual(p.items, ['Ốp lát sảnh']);
});

test('buổi nhiều ảnh tách nhiều trang, cùng số buổi', () => {
  const urls = Array.from({ length: MAX_PER_PAGE + 3 }, (_, i) => 'p' + i);
  const pages = buildSitePages([log('a', '2026-12-02', 14, urls)]);
  assert.equal(pages.length, 2);
  assert.deepEqual(pages.map(p => [p.no, p.sheet, p.photos.length]), [[1, 1, MAX_PER_PAGE], [1, 2, 3]]);
  assert.match(pageTitle(pages.find(p => p.sheet === 2)), /\(2\/2\)$/);
});

test('trang lưu trữ (Canva cũ) nhận ra được', () => {
  const [p] = buildSitePages([log('a', '2026-10-06', 9, ['canva1'], { notes: 'Ảnh hiện trường ' + ARCHIVE_TAG })]);
  assert.equal(isArchivePage(p), true);
  const [q] = buildSitePages([log('b', '2026-10-06', 9, ['k'])]);
  assert.equal(isArchivePage(q), false);
});

test('bố cục: đủ ô, nằm trong trang, không chồng nhau', () => {
  for (let n = 1; n <= MAX_PER_PAGE; n++) {
    const { cells } = layoutPage(n);
    assert.equal(cells.length, n);
    for (const r of cells) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= PAGE_W + 0.01 && r.y + r.h <= PAGE_H + 0.01, `n=${n}`);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = cells[i], b = cells[j];
      assert.ok(a.x + a.w <= b.x + 0.01 || b.x + b.w <= a.x + 0.01 || a.y + a.h <= b.y + 0.01 || b.y + b.h <= a.y + 0.01, `chồng n=${n}`);
    }
  }
});
