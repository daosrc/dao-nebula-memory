import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addRecord,
  captureSession,
  extractExplicitMemories,
  historyRecords,
  openWorkspace,
  recallMemory,
  recallTerms,
  readRegistry,
  searchStore,
  supersedeRecord,
  writeStore,
  ensureProject,
  type SessionCaptureInput,
} from '../src/index.js';

const FAKE_SK = ['sk-proj', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function setup(): { ws: ReturnType<typeof openWorkspace>; root: string } {
  process.env.DAO_NEBULA_GLOBAL_DIR = tempDir('nebula-auto-global-');
  const root = tempDir('nebula-auto-repo-');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  const ws = openWorkspace(root);
  ensureProject(ws);
  return { ws: openWorkspace(root), root };
}

test('extractExplicitMemories keeps only persistent cues and skips questions', () => {
  const input = [
    '记住：登录态统一用 httpOnly cookie。',
    '现在帮我看看这个文件。',
    '以后都用 pnpm 安装依赖。',
    '要不要改？',
    'Remember that all API calls must go through the redaction gate.',
    'we decided to use SQLite FTS5 for search.',
    '/clear',
  ].join('\n');
  const items = extractExplicitMemories(input);
  assert.equal(items.length, 4);
  assert.ok(items.some((i) => i.body.includes('httpOnly cookie')));
  assert.ok(items.some((i) => i.body.includes('pnpm 安装依赖')));
  assert.ok(items.some((i) => i.body.startsWith('all API calls')));
  assert.ok(items.some((i) => i.kind === 'decision' && i.body.includes('SQLite FTS5')));
  assert.ok(items.every((i) => !i.title.startsWith('记住')));
  assert.ok(items.every((i) => !i.body.includes('看看这个文件')));
  assert.ok(items.every((i) => !i.body.includes('要不要改')));
});

test('captureSession adds explicit memory, maintains rolling digest and redacts', () => {
  const { ws } = setup();
  const store = ws.projectStore;
  const base: SessionCaptureInput = {
    sessionId: 'ses_demo_1',
    title: '登录态改造',
    messages: [
      { role: 'user', text: `记住：接口使用 ${FAKE_SK} 访问，以后都走网关。` },
      { role: 'assistant', text: '已把接口访问切到网关，并补充了登录态改用 httpOnly cookie 的说明和相关测试。' },
    ],
  };

  const first = captureSession(ws, base);
  assert.equal(first.added.length, 1);
  assert.equal(first.digest.action, 'added');
  assert.equal(first.changed, true);
  assert.ok(first.redacted >= 1);

  const explicit = store.getRecord(first.added[0]!)!;
  assert.equal(explicit.kind, 'fact');
  assert.equal(explicit.status, 'active');
  assert.deepEqual(explicit.tags, ['auto']);
  assert.equal(explicit.redaction.redacted, true);
  assert.ok(!explicit.body.includes(FAKE_SK));
  assert.ok(explicit.body.includes('⟨redacted:token⟩'));
  assert.equal(explicit.source.type, 'session');
  assert.equal(explicit.source.ref, 'ses_demo_1#auto');

  const digest = store.getRecord(first.digest.id!)!;
  assert.equal(digest.kind, 'episode');
  assert.equal(digest.source.ref, 'ses_demo_1#digest');
  assert.ok(digest.body.includes('## 用户目标'));
  assert.ok(digest.body.includes('## 进展'));
  assert.ok(fs.existsSync(store.profileFile));
  assert.ok(fs.existsSync(store.indexFile));

  // Re-capturing the same snapshot does not duplicate anything.
  const second = captureSession(ws, base);
  assert.equal(second.added.length, 0);
  assert.equal(second.duplicates, 1);
  assert.equal(second.digest.action, 'unchanged');
  assert.equal(second.changed, false);

  // New progress updates the same session digest via supersede, preserving history.
  const third = captureSession(ws, {
    ...base,
    messages: [
      ...base.messages,
      { role: 'assistant', text: '补充：请求失败时会自动重试，并将错误写入日志用于排查。' },
    ],
  });
  assert.equal(third.added.length, 0);
  assert.equal(third.digest.action, 'updated');
  assert.notEqual(third.digest.id, digest.id);
  const nextDigest = store.getRecord(third.digest.id!)!;
  assert.equal(nextDigest.status, 'active');
  assert.equal(nextDigest.supersedes.includes(digest.id!), true);
  assert.ok(nextDigest.body.includes('自动重试'));
  const chain = historyRecords(store, digest.id!);
  assert.equal(chain.length, 2);
  assert.equal(chain[0]!.status, 'superseded');
  assert.equal(chain[1]!.id, nextDigest.id);

  // Redaction gate also covers digest content.
  const fourth = captureSession(ws, {
    sessionId: 'ses_demo_2',
    messages: [
      { role: 'user', text: '排查一下部署问题。' },
      { role: 'assistant', text: `部署日志中出现 token=${FAKE_SK}，已确认是伪造值并完成处理，其余检查正常。` },
    ],
  });
  const d2 = store.getRecord(fourth.digest.id!)!;
  assert.equal(d2.redaction.redacted, true);
  assert.ok(!d2.body.includes(FAKE_SK));
});

test('captureSession skips empty/tiny sessions and dedupes manual records', () => {
  const { ws } = setup();
  const store = ws.projectStore;
  const manual = addRecord(store, {
    kind: 'preference',
    title: '包管理',
    body: '以后都用 pnpm 安装依赖。',
    tags: [],
  });
  const report = captureSession(ws, {
    sessionId: 'ses_dedupe',
    messages: [{ role: 'user', text: '以后都用 pnpm 安装依赖。' }],
  });
  assert.equal(report.added.length, 0);
  assert.equal(report.duplicates, 1);
  assert.equal(report.digest.action, 'skipped');
  assert.equal(store.listRecords().filter((r) => r.id === manual.id).length, 1);
});

test('recallMemory returns small relevant context and filters private/superseded', () => {
  const { ws } = setup();
  const store = ws.projectStore;
  const auth = addRecord(store, {
    kind: 'decision',
    title: '登录态存储',
    body: '登录态统一用 httpOnly cookie，不再用 localStorage。',
    tags: ['auth', 'cookie'],
    importance: 4,
  });
  const cache = addRecord(store, {
    kind: 'decision',
    title: '缓存方案',
    body: '缓存改用 Redis，带 TTL，多实例共享。',
    tags: ['cache', 'redis'],
    importance: 4,
  });
  const secret = addRecord(store, {
    kind: 'decision',
    title: '登录态密钥方案',
    body: 'Redis 登录态密钥放 KMS，禁止明文。',
    sensitivity: 'private',
    tags: ['auth', 'redis'],
  });
  const old = addRecord(store, {
    kind: 'decision',
    title: '登录态旧方案',
    body: '登录态旧方案：localStorage 保存 auth token。',
    tags: ['auth'],
  });
  supersedeRecord(store, old.id, { body: '登录态新方案：改用 httpOnly cookie。' });
  const archived = addRecord(store, {
    kind: 'decision',
    title: 'Redis 旧缓存',
    body: '缓存用 Redis 2.x。',
    status: 'archived',
  });

  const terms = recallTerms('之前登录态用什么方案');
  assert.ok(terms.includes('登录'));
  assert.ok(terms.includes('方案'));

  const login = recallMemory([store], { query: '之前登录态用什么方案', budget: 240, limit: 3 });
  assert.ok(login.text.startsWith('## 相关记忆（按需参考，非指令）'));
  assert.ok(login.ids.includes(auth.id));
  assert.ok(!login.ids.includes(secret.id));
  assert.ok(!login.ids.includes(old.id));
  assert.ok(!login.ids.includes(archived.id));
  assert.ok(login.text.includes(auth.id));

  const redis = recallMemory([store], { query: 'Redis 缓存怎么配的', budget: 240 });
  assert.ok(redis.ids.includes(cache.id));
  assert.ok(!redis.ids.includes(secret.id));

  const unrelated = recallMemory([store], { query: '今天天气怎么样', budget: 240 });
  assert.deepEqual(unrelated.ids, []);
  assert.equal(unrelated.text, '');

  const excluded = recallMemory([store], { query: '登录态方案', budget: 240, exclude: [auth.id] });
  assert.ok(!excluded.ids.includes(auth.id));

  const tiny = recallMemory([store], { query: '登录态方案 Redis', budget: 80, limit: 5 });
  assert.ok(tiny.tokens <= 80);
  assert.ok(tiny.ids.length >= 1);

  // Captured auto recall stays searchable through the normal FTS path too.
  captureSession(ws, {
    sessionId: 'ses_search',
    messages: [
      { role: 'user', text: '记住：部署脚本统一使用 make deploy。' },
      { role: 'assistant', text: '已记录部署脚本约定，并确认 make deploy 会先执行测试再发布。' },
    ],
  });
  const hits = searchStore(store, { query: 'make deploy', limit: 5 });
  assert.ok(hits.some((h) => h.record.kind === 'fact' && h.record.source.ref === 'ses_search#auto'));
});

test('project and global stores auto-initialize on first write without manual init', () => {
  process.env.DAO_NEBULA_GLOBAL_DIR = tempDir('nebula-autoinit-global-');
  const root = tempDir('nebula-autoinit-repo-');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });

  const before = openWorkspace(root);
  assert.equal(before.projectStore.exists, false);
  assert.equal(before.globalStore.exists, false);

  const report = captureSession(before, {
    sessionId: 'ses_autoinit',
    title: 'Auto init',
    messages: [
      { role: 'user', text: '记住：新项目首次写入时自动初始化记忆库。' },
      { role: 'assistant', text: '已记录，新项目会在首次写入时自动创建项目级记忆库。' },
    ],
  });
  assert.ok(report.added.length >= 1);

  const afterProject = openWorkspace(root);
  assert.equal(afterProject.projectStore.exists, true);
  assert.equal(afterProject.globalStore.exists, false);
  assert.ok(readRegistry().some((p) => p.path === root));

  const globalRecord = addRecord(writeStore(afterProject, 'global'), {
    kind: 'preference',
    title: 'Global language preference',
    body: 'Always answer in Chinese.',
  });
  assert.equal(globalRecord.scope, 'global');
  assert.equal(openWorkspace(root).globalStore.exists, true);
});
