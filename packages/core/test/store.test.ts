import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addRecord,
  approveRecord,
  archiveRecord,
  buildStartupContext,
  historyRecords,
  openWorkspace,
  readStores,
  rejectRecord,
  searchStore,
  supersedeRecord,
  writeStore,
  ensureProject,
  ensureGlobal,
} from '../src/index.js';

const FAKE_SK = ['sk-proj', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function setup(): { ws: ReturnType<typeof openWorkspace>; root: string } {
  const globalDir = tempDir('nebula-global-');
  process.env.DAO_NEBULA_GLOBAL_DIR = globalDir;
  const root = tempDir('nebula-repo-');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  const ws = openWorkspace(root);
  ensureProject(ws);
  return { ws: openWorkspace(root), root };
}

test('add, read, supersede, history and asOf search', () => {
  const { ws } = setup();
  const store = ws.projectStore;
  const old = addRecord(store, {
    kind: 'decision',
    body: '## 登录态存储\n旧方案：localStorage 保存 auth token，方便前端读取。',
    tags: ['auth', 'cookie'],
    importance: 4,
    source: { type: 'session', ref: 'ses_old' },
  });
  assert.equal(old.title, '登录态存储');
  assert.equal(old.kind, 'decision');
  assert.equal(old.scope.startsWith('project:'), true);
  assert.equal(old.tags.join(','), 'auth,cookie');

  const tsOld = new Date(Date.now() - 5000).toISOString();
  old.created_at = tsOld;
  old.updated_at = tsOld;
  old.valid_from = tsOld;
  store.writeRecord(old);

  const { old: archivedOld, next } = supersedeRecord(
    store,
    old.id,
    {
      kind: 'decision',
      body: '## 登录态存储\n新方案：改用 httpOnly cookie remember_token，不再存 localStorage。',
      tags: ['auth', 'cookie'],
      importance: 5,
      source: { type: 'session', ref: 'ses_new' },
    },
    { reason: '安全评审要求' },
  );
  assert.equal(archivedOld.status, 'superseded');
  assert.equal(archivedOld.superseded_by, next.id);
  assert.equal(next.supersedes[0], old.id);

  // Unspecified fields are inherited from the superseded record
  assert.equal(next.kind, 'decision');
  assert.equal(next.title, '登录态存储');
  assert.deepEqual(next.tags, ['auth', 'cookie']);

  // Active search returns only the new record
  const active = searchStore(store, { query: '登录态存储' });
  assert.equal(active.length, 1);
  assert.equal(active[0]!.record.id, next.id);

  // asOf before the supersede returns the old record
  const asOfPast = new Date(new Date(tsOld).getTime() + 1000).toISOString();
  const past = searchStore(store, { query: '登录态存储', asOf: asOfPast });
  assert.equal(past.length, 1);
  assert.equal(past[0]!.record.id, old.id);

  // Short CJK query (2 chars) falls back to substring scan
  const short = searchStore(store, { query: '登录' });
  assert.ok(short.length >= 1);
  assert.equal(short[0]!.record.id, next.id);

  // English token query via FTS5 trigram
  const ck = searchStore(store, { query: 'remember_token' });
  assert.equal(ck[0]!.record.id, next.id);

  // History chain
  const chain = historyRecords(store, old.id);
  assert.equal(chain.length, 2);
  assert.equal(chain[0]!.id, old.id);
  assert.equal(chain[1]!.id, next.id);

  // Superseding an already-superseded record is rejected
  assert.throws(() => supersedeRecord(store, old.id, { body: 'x' }), /已被/);
});

test('approve/reject pending records, archive, pin, redaction on write', () => {
  const { ws } = setup();
  const store = ws.projectStore;
  const pending = addRecord(store, {
    body: '疑似结论：某接口参数可能已废弃',
    status: 'pending_review',
    confidence: 0.4,
  });
  assert.equal(pending.status, 'pending_review');
  const approved = approveRecord(store, pending.id);
  assert.equal(approved.status, 'active');

  const toReject = addRecord(store, { body: '噪音记录', status: 'pending_review' });
  rejectRecord(store, toReject.id);
  assert.equal(store.getRecord(toReject.id), null);

  const withSecret = addRecord(store, {
    kind: 'fact',
    body: `接口使用 ${FAKE_SK} 访问，密码 password=hunter2`,
  });
  assert.equal(withSecret.redaction.redacted, true);
  assert.ok(!withSecret.body.includes(FAKE_SK));
  assert.ok(!withSecret.body.includes('hunter2'));
  assert.ok(withSecret.body.includes('⟨redacted:token⟩'));

  const archived = archiveRecord(store, withSecret.id, { reason: 'test' });
  assert.equal(archived.status, 'archived');
});

test('startup context includes profile, handoff and pinned facts within budget', () => {
  const { ws } = setup();
  const store = ws.projectStore;
  addRecord(store, {
    kind: 'constraint',
    body: '禁止把 token 写入记忆；写入层会自动去敏。',
    importance: 5,
    pinned: true,
  });
  addRecord(store, {
    kind: 'handoff',
    body: '目标：实现登录改造\n已完成：cookie 方案落地\n下一步：补测试',
    importance: 4,
  });
  addRecord(store, { kind: 'fact', body: '项目使用 pnpm 管理依赖。' });

  const text = buildStartupContext(ws, { budget: 1500 });
  assert.ok(text.includes('Dao Nebula Memory 启动上下文'));
  assert.ok(text.includes('禁止把 token 写入记忆'));
  assert.ok(text.includes('目标：实现登录改造'));
  assert.ok(text.includes('dao_nebula_search'));

  const small = buildStartupContext(ws, { budget: 200 });
  assert.ok(small.length < text.length);
});

test('global store and project store are independent and both searchable', () => {
  const { ws } = setup();
  ensureGlobal(ws);
  addRecord(ws.globalStore, { kind: 'preference', body: '跨项目偏好：回答使用中文，代码用 TypeScript。' });
  addRecord(ws.projectStore, { kind: 'fact', body: '本项目使用 Vue 3。' });
  const all = readStores(ws, 'all');
  assert.equal(all.length, 2);
  const w2 = openWorkspace(ws.repoRoot);
  const ctx = buildStartupContext(w2, { budget: 1500 });
  assert.ok(ctx.includes('跨项目偏好'));
  assert.ok(ctx.includes('本项目使用 Vue 3'));
});

test('project store never collides with global store when cwd is the home directory', () => {
  const prevHome = process.env.HOME;
  const prevGlobal = process.env.DAO_NEBULA_GLOBAL_DIR;
  const fakeHome = tempDir('nebula-home-');
  try {
    process.env.HOME = fakeHome;
    delete process.env.DAO_NEBULA_GLOBAL_DIR;
    const ws = openWorkspace(fakeHome);
    assert.equal(ws.isRepo, false);
    assert.notEqual(path.resolve(ws.projectDir), path.resolve(ws.globalDir));
    ensureGlobal(ws);
    ensureProject(ws);
    const rec = addRecord(ws.projectStore, { kind: 'fact', body: '家目录不是 git 仓库时也要与全局库隔离。' });
    assert.equal(rec.scope, `project:${path.basename(fakeHome)}`);
    assert.equal(fs.existsSync(path.join(ws.globalDir, 'manifest.json')), true);
    assert.equal(fs.existsSync(path.join(ws.projectDir, 'manifest.json')), true);
    assert.equal(fs.existsSync(path.join(ws.globalDir, 'records', `${rec.id}.md`)), false);
    assert.equal(fs.existsSync(path.join(ws.projectDir, 'records', `${rec.id}.md`)), true);
    const globalManifest = JSON.parse(fs.readFileSync(path.join(ws.globalDir, 'manifest.json'), 'utf8')) as { kind: string };
    assert.equal(globalManifest.kind, 'global');
    assert.equal(readStores(ws, 'global').every((s) => s.dir === ws.globalDir), true);
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevGlobal === undefined) delete process.env.DAO_NEBULA_GLOBAL_DIR;
    else process.env.DAO_NEBULA_GLOBAL_DIR = prevGlobal;
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});
