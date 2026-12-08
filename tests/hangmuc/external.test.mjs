// Giám sát ngoài: nhận diện qua chức danh, chỉ có bản gọn Công trường.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
const load = f => { const o = buildSync({ entryPoints: [f], bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react', 'lucide-react'] }); const m = { exports: {} }; new Function('module', 'exports', 'require', o.outputFiles[0].text)(m, m.exports, () => new Proxy({}, { get: () => () => null })); return m.exports; };
const P = load('src/utils/permissions.ts');
const W = load('src/utils/workspaces.ts');

test('nhận diện giám sát ngoài qua chức danh, nhân sự DQH thì không', () => {
  for (const position of ['Giám sát ngoài', 'GS thuê ngoài', 'CTV giám sát', 'Cộng tác viên', 'freelance']) assert.equal(P.isExternalSupervisor({ role: 'Giám Sát', position }), true, position);
  for (const p of [{ role: 'Giám Sát', position: 'Giám sát' }, { role: 'Giám Sát', position: null }, { role: 'Quản lý thi công', position: 'thuê ngoài' }]) assert.equal(P.isExternalSupervisor(p), false);
  assert.equal(P.navRole({ role: 'Giám Sát', position: 'CTV' }), 'Giám sát ngoài');
});

test('giám sát ngoài chỉ vào được Công trường và Tài khoản', () => {
  assert.equal(P.externalCanAccess('/cong-truong'), true);
  assert.equal(P.externalCanAccess('/profile'), true);
  for (const p of ['/construction', '/training', '/finance', '/mytasks', '/users']) assert.equal(P.externalCanAccess(p), false, p);
});

test('thanh nút của giám sát ngoài gọn: không Trạm GS, không Báo sự cố/vật tư', () => {
  const r = 'Giám sát ngoài';
  assert.deepEqual(W.workspacesFor(r), ['construction']);
  assert.deepEqual(W.bottomTabs('construction', r).map(t => t.label), ['Công trường', 'Tài khoản']);
  assert.equal(P.isLeanSupervisor({ role: 'Giám Sát', position: 'Giám sát' }), P.SIMPLE_MODE, 'bản gọn áp cho mọi giám sát khi SIMPLE_MODE');
  assert.equal(P.isLeanSupervisor({ role: 'Admin' }), false);
  const qa = W.quickActions('construction', r).map(a => a.to);
  assert.ok(qa.every(to => to.startsWith('/cong-truong')), JSON.stringify(qa));
});
