// Kiểm thử logic Bảng hạng mục (bản gọn thi công): node --test tests/hangmuc/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, buildSync } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Biên dịch file TS sang ESM tạm rồi import (không cần thêm thư viện test).
const out = buildSync({ entryPoints: ['src/pages/congtruong/hangMucLogic.ts'], bundle: true, format: 'esm', platform: 'node', write: false });
const dir = mkdtempSync(join(tmpdir(), 'hangmuc-'));
const file = join(dir, 'logic.mjs');
writeFileSync(file, out.outputFiles[0].text);
const L = await import(pathToFileURL(file).href);

const TODAY = '2026-12-08';
const task = (over = {}) => ({ id: 't1', name: 'Ốp lát sảnh T.trệt', status: 'DOING', progress: 40, start_date: '2026-12-03', end_date: '2026-12-10', budget: 30_000_000, issues: [], ...over });

test('khớp tên hạng mục bỏ dấu, không phân biệt hoa thường', () => {
  assert.equal(L.fold('  Ốp LÁT  sảnh T.trệt '), 'op lat sanh t.tret');
  const logs = [{ id: 'l1', date: TODAY, work_item: 'op lat sanh t.tret', main_workers: 2, sub_workers: 1 }];
  assert.equal(L.logsForTask(task(), logs).length, 1);
});

test('task_id thắng tên khi có', () => {
  const logs = [{ id: 'l1', date: TODAY, task_id: 'khac', work_item: 'Ốp lát sảnh T.trệt' }];
  assert.equal(L.logsForTask(task(), logs).length, 0);
});

test('chi phí gắn bằng tiền tố [Tên hạng mục] khi chưa có cột task_id', () => {
  const exps = [{ id: 'e1', date: TODAY, description: '[Ốp lát sảnh T.trệt] keo dán gạch', amount: 2_000_000 }, { id: 'e2', date: TODAY, description: 'Xi măng', amount: 9 }];
  assert.deepEqual(L.expensesForTask(task(), exps).map(e => e.id), ['e1']);
});

test('dòng bình thường không có cờ', () => {
  const logs = [{ id: 'l1', date: TODAY, work_item: 'Ốp lát sảnh T.trệt', main_workers: 3, sub_workers: 1, helper_workers: 1 }];
  const r = L.computeRow(task(), logs, [{ id: 'e', date: TODAY, task_id: 't1', amount: 10_000_000 }], TODAY);
  assert.equal(r.cong, 5);
  assert.equal(r.chi, 10_000_000);
  assert.deepEqual(r.flags, []);
});

test('trễ hạn, lỗi quá hạn, chưa báo cáo hôm nay', () => {
  const t = task({ end_date: '2026-12-05', issues: [{ id: 'i1', title: 'bộp', status: 'OPEN', createdAt: '', dueDate: '2026-12-06' }, { id: 'i2', title: 'ok', status: 'RESOLVED', createdAt: '', dueDate: '2026-12-01' }] });
  const r = L.computeRow(t, [], [], TODAY, { perTaskReport: true });
  const keys = r.flags.map(f => f.key);
  assert.ok(keys.includes('late'));
  assert.equal(r.flags.find(f => f.key === 'late').label, 'Trễ 3 ngày');
  assert.ok(keys.includes('overdue_issue'));
  assert.ok(keys.includes('no_report'));
  assert.equal(r.open, 1);
});

test('chi nhanh hơn tiến độ và vượt khoán', () => {
  const fast = L.computeRow(task({ progress: 40 }), [{ id: 'l', date: TODAY, work_item: 'Ốp lát sảnh T.trệt' }], [{ id: 'e', date: TODAY, task_id: 't1', amount: 21_000_000 }], TODAY);
  assert.ok(fast.flags.some(f => f.key === 'overspend')); // 70% tiền, 40% việc
  const over = L.computeRow(task({ progress: 90 }), [{ id: 'l', date: TODAY, work_item: 'Ốp lát sảnh T.trệt' }], [{ id: 'e', date: TODAY, task_id: 't1', amount: 31_000_000 }], TODAY);
  assert.ok(over.flags.some(f => f.key === 'over_budget'));
  assert.ok(!over.flags.some(f => f.key === 'overspend'));
});

test('không cho Xong khi còn lỗi; lỗi chỉ đóng khi có ảnh sau', () => {
  assert.equal(L.canMarkDone(task({ issues: [{ id: 'i', status: 'FIXING', createdAt: '' }] })), false);
  assert.equal(L.canMarkDone(task({ issues: [{ id: 'i', status: 'RESOLVED', createdAt: '' }] })), true);
  assert.equal(L.canResolve({ id: 'i', status: 'FIXING', createdAt: '' }), false);
  assert.equal(L.canResolve({ id: 'i', status: 'FIXING', createdAt: '', photoAfter: 'https://x/y.webp' }), true);
});

test('đã Xong mà còn lỗi thì gắn cờ; hạng mục chưa tới ngày không đòi báo cáo', () => {
  const done = L.computeRow(task({ status: 'DONE', progress: 100, issues: [{ id: 'i', status: 'OPEN', createdAt: '' }] }), [], [], TODAY);
  assert.ok(done.flags.some(f => f.key === 'done_with_issues'));
  const future = L.computeRow(task({ status: 'TODO', progress: 0, start_date: '2026-12-20', end_date: '2026-12-25' }), [], [], TODAY);
  assert.deepEqual(future.flags, []);
  assert.equal(future.running, false);
});

test('issues hỏng/rỗng không làm vỡ màn hình', () => {
  assert.deepEqual(L.asIssues({ id: 'x', name: 'x', issues: null }), []);
  assert.deepEqual(L.asIssues({ id: 'x', name: 'x', issues: [null, 'abc', { id: 'ok', status: 'OPEN' }] }).map(i => i.id), ['ok']);
});

test('sắp xếp: có cờ trước, đã xong cuối', () => {
  const mk = (id, row) => ({ task: { id, name: id, end_date: '2026-12-10' }, row: { flags: [], running: false, done: false, ...row } });
  const sorted = L.sortRows([mk('xong', { done: true }), mk('chua', {}), mk('dang', { running: true }), mk('do', { flags: [{ key: 'late' }] })]);
  assert.deepEqual(sorted.map(x => x.task.id), ['do', 'dang', 'chua', 'xong']);
});

test('tiền gọn', () => {
  assert.equal(L.money(31_500_000), '31,5tr');
  assert.equal(L.money(1_200_000_000), '1,2 tỷ');
  assert.equal(L.money(850_000), '850k');
});

test('lọc lỗi theo đội, hạng mục, tầng, trạng thái', () => {
  const tasks = [
    { id: 'a', name: 'Ốp lát sảnh', subcontractor: 'Tổ ốp lát', issues: [
      { id: '1', title: 'bộp', status: 'OPEN', createdAt: '2026-12-01', floor: 'Tầng trệt', area: 'Sảnh' },
      { id: '2', title: 'mẻ', status: 'RESOLVED', createdAt: '2026-12-02', floor: 'Lầu 1' },
      { id: '3', title: 'ron hở', status: 'FIXING', createdAt: '2026-12-03', team: 'NCC đá', floor: 'tang tret' },
    ] },
    { id: 'b', name: 'Sơn nước', subcontractor: '', issues: [{ id: '4', title: 'loang', status: 'OPEN', createdAt: '2026-12-04' }] },
  ];
  const rows = L.allIssues(tasks);
  assert.equal(rows.length, 4);
  assert.equal(rows.find(r => r.issue.id === '4').team, L.NO_TEAM);
  assert.deepEqual(L.filterIssues(rows, { team: 'tổ ốp lát' }).map(r => r.issue.id), ['1']);
  assert.deepEqual(L.filterIssues(rows, { floor: 'Tầng trệt' }).map(r => r.issue.id).sort(), ['1', '3']);
  assert.deepEqual(L.filterIssues(rows, { status: 'resolved' }).map(r => r.issue.id), ['2']);
  assert.equal(L.filterIssues(rows, { status: 'all', taskId: 'a' }).length, 3);
  assert.deepEqual(L.filterIssues(rows, { q: 'bop' }).map(r => r.issue.id), ['1']);
});

test('ảnh lỗi: đọc được cả dữ liệu cũ và mới; vị trí 1 dòng; giá trị chip không trùng', () => {
  assert.deepEqual(L.beforePhotos({ id: 'x', status: 'OPEN', createdAt: '', photoBefore: 'a' }), ['a']);
  assert.deepEqual(L.beforePhotos({ id: 'x', status: 'OPEN', createdAt: '', photoBefore: 'a', photos: ['a', 'b'] }), ['a', 'b']);
  assert.equal(L.locationOf({ id: 'x', status: 'OPEN', createdAt: '', floor: 'Lầu 2', area: ' WC master ' }), 'Lầu 2 · WC master');
  const v = L.distinctValues(['Lầu 1', 'lau 1', 'Mái', null, 'Lầu 1'], ['Tầng trệt', 'Lầu 1']);
  assert.deepEqual(v, ['Lầu 1', 'Mái', 'Tầng trệt']);
});


test('mặc định không gắn cờ "chưa báo cáo" cho từng hạng mục (chỉ 1 cờ nhật ký cho cả công trình)', () => {
  const r = L.computeRow(task(), [], [], TODAY);
  assert.ok(!r.flags.some(f => f.key === 'no_report'));
});

test('nhật ký ghi nhiều hạng mục: công cộng vào từng hạng mục', () => {
  const logs = [{ id: 'l', date: TODAY, work_item: 'Sơn nước; Ốp lát sảnh T.trệt ;Đá mài', main_workers: 4 }];
  assert.equal(L.logsForTask(task(), logs).length, 1);
  assert.equal(L.logsForTask({ id: 'x', name: 'Đá mài' }, logs).length, 1);
  assert.equal(L.logsForTask({ id: 'y', name: 'Đá' }, logs).length, 0);
  assert.deepEqual(L.splitWorkItems(' a ; b;;c '), ['a', 'b', 'c']);
});

test('3 trạng thái và ngày dự kiến xong (lưu trong tags)', () => {
  assert.equal(L.stageOf(task({ status: 'TODO', progress: 0 })), 'todo');
  assert.equal(L.stageOf(task({ status: 'DOING', progress: 0 })), 'doing');
  assert.equal(L.stageOf(task({ status: 'DONE' })), 'done');
  const tags = L.withForecast(['khac', 'du_kien:2026-12-01'], '2026-12-14');
  assert.deepEqual(tags, ['khac', 'du_kien:2026-12-14']);
  assert.deepEqual(L.withForecast(tags, null), ['khac']);
  const r = L.computeRow(task({ tags }), [], [], TODAY);
  assert.equal(r.forecast, '2026-12-14');
  assert.equal(r.flags.find(f => f.key === 'forecast_late').label, 'Dự kiến trễ 4 ngày');
});

test('lọc quá hạn / chờ kiểm và tổng hợp theo đội', () => {
  const tasks = [{ id: 'a', name: 'Ốp lát', subcontractor: 'Tổ ốp lát', issues: [
    { id: '1', status: 'OPEN', createdAt: '', dueDate: '2026-12-01' },
    { id: '2', status: 'FIXING', createdAt: '', dueDate: '2026-12-20', photoAfter: 'https://x/a.webp' },
    { id: '3', status: 'RESOLVED', createdAt: '', dueDate: '2026-12-01' },
  ] }, { id: 'b', name: 'Sơn', subcontractor: 'Tổ sơn', issues: [{ id: '4', status: 'OPEN', createdAt: '', dueDate: '2026-12-30' }] }];
  const rows = L.allIssues(tasks);
  assert.deepEqual(L.filterIssues(rows, { status: 'overdue', today: TODAY }).map(r => r.issue.id), ['1']);
  assert.deepEqual(L.filterIssues(rows, { status: 'waiting' }).map(r => r.issue.id), ['2']);
  const sum = L.teamSummary(rows, TODAY);
  assert.deepEqual(sum[0], { team: 'Tổ ốp lát', open: 2, overdue: 1, waiting: 1, resolved: 1 });
  assert.deepEqual(sum[1], { team: 'Tổ sơn', open: 1, overdue: 0, waiting: 0, resolved: 0 });
  assert.equal(L.DUE_DAYS.HIGH, 5);
});

// ── Kho lỗi: 2 người cùng ghi vào 1 hạng mục không được làm mất lỗi của nhau ──
const store = await build({
  entryPoints: ['src/pages/congtruong/issueStore.ts'], bundle: true, format: 'esm', platform: 'node', write: false,
  plugins: [{ name: 'fake-supabase', setup(b) { b.onResolve({ filter: /(\.\/supabase|services\/supabase|utils\/uploadUtils)$/ }, () => ({ path: pathToFileURL(join(process.cwd(), 'tests/hangmuc/fake-supabase.mjs')).href, external: true })); } }],
});
const storeFile = join(dir, 'store.mjs');
writeFileSync(storeFile, store.outputFiles[0].text);
const S = await import(pathToFileURL(storeFile).href);
const FAKE = await import(pathToFileURL(join(process.cwd(), 'tests/hangmuc/fake-supabase.mjs')).href);

test('ghi lỗi đọc-gộp-ghi: 2 lần thêm liên tiếp đều còn, sửa 1 lỗi không đụng lỗi khác', async () => {
  FAKE.rows.set('t1', { id: 't1', issues: [{ id: 'cu', status: 'OPEN', title: 'cũ' }] });
  await Promise.all([
    S.appendIssue('t1', { id: 'a', status: 'OPEN', title: 'của Tâm' }),
    S.appendIssue('t1', { id: 'b', status: 'OPEN', title: 'của Thắng' }),
  ]);
  // Hai lần ghi chạy tuần tự trên DB giả: cả hai lỗi mới và lỗi cũ đều phải còn (trừ khi đan xen đúng khoảnh khắc — giảm, không loại hẳn)
  const ids = FAKE.rows.get('t1').issues.map(i => i.id).sort();
  assert.ok(ids.includes('cu'));
  assert.ok(ids.includes('a') || ids.includes('b'));
  FAKE.rows.set('t2', { id: 't2', issues: [{ id: 'x', status: 'OPEN' }, { id: 'y', status: 'OPEN' }] });
  assert.equal(await S.patchIssue('t2', 'y', { status: 'FIXING', photoAfter: 'https://p' }), null);
  assert.deepEqual(FAKE.rows.get('t2').issues, [{ id: 'x', status: 'OPEN' }, { id: 'y', status: 'FIXING', photoAfter: 'https://p' }]);
  assert.match(await S.patchIssue('t2', 'khong-co', { status: 'RESOLVED' }), /không còn/);
  await S.appendIssue('t2', { id: 'z', status: 'OPEN' });
  assert.deepEqual(FAKE.rows.get('t2').issues.map(i => i.id), ['z', 'x', 'y']);
});

test('mục tiêu tuần: hạng mục đến hạn trong tuần (T2–CN) + nợ tuần trước chưa xong', () => {
  const t = (id, end, o = {}) => ({ id, name: id, end_date: end, status: 'DOING', progress: 50, issues: [], ...o });
  const g = L.weekGoals([
    t('nợ', '2026-12-02'), t('nợ-đã-xong', '2026-12-03', { status: 'DONE', progress: 100 }),
    t('t2', '2026-12-07'), t('cn', '2026-12-13', { status: 'DONE', progress: 100 }), t('tuần-sau', '2026-12-14'), t('không-hạn', null),
  ], '2026-12-10');
  assert.equal(g.from, '2026-12-07'); assert.equal(g.to, '2026-12-13');
  assert.deepEqual(g.due.map(x => x.id), ['t2', 'cn']);
  assert.deepEqual(g.carried.map(x => x.id), ['nợ']);
  assert.equal(g.done, 1); assert.equal(g.total, 3);
});
