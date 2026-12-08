// Dán bảng tiến độ từ Google Sheets: đọc thẳng, giữ ngày + %, gán nhóm, bỏ dòng thừa.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
const o = buildSync({ entryPoints: ['src/pages/construction/timelineTable.ts'], bundle: true, write: false, format: 'cjs', platform: 'node' });
const m = { exports: {} }; new Function('module', 'exports', o.outputFiles[0].text)(m, m.exports);
const { parseTimelineTable, looksLikeTimelineTable } = m.exports;

const sheet = [
  'STT\tMÔ TẢ\tKHU VỰC\tBẮT ĐẦU\tKẾT THÚC\tNGÀY\tTIẾN ĐỘ',
  '\tTIẾN ĐỘ THI CÔNG TỔNG\t\t26/10/2026\t24/01/2027\t\t14%',
  'I\tTẦNG TRỆT – SẢNH\t\t26/11/2026\t15/12/2026\t\t8%',
  '1\tChà bả tầng trệt – hoàn tất\tTầng 1\t26/11/2026\t02/12/2026\t7\t70%',
  '', '',
  '2\tỐp trần gỗ\tToàn CT\t3/12/2026\t15/12/2026\t13\t0%',
  'XVI\tPHÁT SINH (gõ việc mới vào đây)',
  '1\t\t\t\t\t\t50%',
  'XVII\tĐÃ XONG (bấm + bên trái để mở)\t\t26/10/2026\t28/11/2026\t\t100%',
  '1\tChống mối\tToàn CT\t01/11/2026\t07/11/2026\t7\t100%',
].join('\n');

test('đọc đúng việc, nhóm, ngày, %, khu vực; bỏ dòng tổng/trống/phát sinh rỗng', () => {
  assert.equal(looksLikeTimelineTable(sheet), true);
  assert.equal(looksLikeTimelineTable('Báo giá ốp lát 120m2, sơn nước 300m2'), false);
  const t = parseTimelineTable(sheet);
  assert.deepEqual(t.map(x => x.name), ['Chà bả tầng trệt – hoàn tất (Tầng 1)', 'Ốp trần gỗ', 'Chống mối']);
  assert.deepEqual(t.map(x => x.category), ['TẦNG TRỆT – SẢNH', 'TẦNG TRỆT – SẢNH', 'ĐÃ XONG']);
  assert.deepEqual(t[0], { name: 'Chà bả tầng trệt – hoàn tất (Tầng 1)', category: 'TẦNG TRỆT – SẢNH', startDate: '2026-11-26', endDate: '2026-12-02', days: 7, progress: 70, status: 'DOING' });
  assert.equal(t[1].startDate, '2026-12-03');
  assert.equal(t[2].status, 'DONE');
});
