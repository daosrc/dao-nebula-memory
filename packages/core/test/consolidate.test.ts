import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addRecord,
  applyProposal,
  archiveRecord,
  consolidate,
  findProposalInStores,
  openWorkspace,
  ensureProject,
  rejectProposal,
  searchStore,
  type NebulaWorkspace,
  type Store,
} from '../src/index.js';

// 伪造凭据：运行时拼接，避免被密钥扫描器误报。
const FAKE_SK = ['sk-proj', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function setup(): { ws: NebulaWorkspace; root: string; store: Store } {
  process.env.DAO_NEBULA_GLOBAL_DIR = tempDir('nebula-global-');
  delete process.env.DAO_NEBULA_LLM_BASE_URL;
  delete process.env.DAO_NEBULA_LLM_API_KEY;
  delete process.env.DAO_NEBULA_LLM_MODEL;
  const root = tempDir('nebula-repo-');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  const ws = openWorkspace(root);
  ensureProject(ws);
  return { ws: openWorkspace(root), root, store: ws.projectStore };
}

test('consolidate: TTL expiry, heuristic duplicate merge proposal, inbox fallback, profile', async () => {
  const { ws, store } = setup();

  // Expired record → archived
  const expired = addRecord(store, {
    kind: 'fact',
    body: '临时发布窗口：周四晚 8 点',
    expires_at: new Date(Date.now() - 60_000).toISOString(),
  });

  // Duplicates (same title and kind)
  const a = addRecord(store, {
    kind: 'decision',
    title: '包管理器选择',
    body: '前端包管理器统一使用 pnpm，锁文件提交到仓库。',
    importance: 3,
  });
  const b = addRecord(store, {
    kind: 'decision',
    title: '包管理器选择',
    body: '前端包管理器统一使用 pnpm，锁文件提交到仓库。',
    importance: 4,
  });

  // Inbox note containing a secret
  fs.mkdirSync(store.inboxDir, { recursive: true });
  fs.writeFileSync(
    path.join(store.inboxDir, '2026-12-25-note.md'),
    `排查记录：接口报 401，临时 key ${FAKE_SK} 已作废`,
    'utf8',
  );

  const report = await consolidate(ws, { stores: [store], useLlm: false, actor: 'test' });
  assert.equal(report.ran, true);
  assert.equal(report.llmUsed, false);
  const sr = report.stores[0]!;
  assert.deepEqual(sr.expired, [expired.id]);
  assert.equal(store.getRecord(expired.id)!.status, 'archived');
  assert.equal(sr.inboxProcessed, 1);
  assert.equal(fs.existsSync(path.join(store.inboxDir, '2026-12-25-note.md')), false);

  // Inbox fallback created a redacted pending episode
  const episode = store.listRecords().find((r) => r.kind === 'episode');
  assert.ok(episode);
  assert.equal(episode!.status, 'pending_review');
  assert.equal(episode!.redaction.redacted, true);
  assert.ok(!episode!.body.includes(FAKE_SK));
  assert.ok(episode!.body.includes('⟨redacted:token⟩'));

  // Heuristic merge proposal: keep the higher importance one (b)
  const proposals = store.listProposals();
  assert.equal(proposals.length, 1);
  const prop = proposals[0]!;
  assert.equal(prop.type, 'merge');
  assert.equal(prop.origin, 'heuristic');
  assert.deepEqual(prop.payload, { keep: b.id, remove: [a.id] });

  // Profile written
  assert.ok(store.readProfile().includes('包管理器选择'));

  // Apply proposal: removed record becomes superseded pointing to keep
  const applied = applyProposal(store, prop.id, { actor: 'test' });
  assert.deepEqual(applied.applied, [a.id]);
  const oldA = store.getRecord(a.id)!;
  assert.equal(oldA.status, 'superseded');
  assert.equal(oldA.superseded_by, b.id);
  assert.equal(store.listProposals().length, 0);
  assert.ok(store.readJournal(50).some((e) => e.op === 'proposal_apply'));

  // Search only returns the kept active record
  const hits = searchStore(store, { query: '包管理器选择' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.record.id, b.id);
});

test('consolidate --if-idle skips when active recently, runs when idle threshold passed', async () => {
  const { ws, store } = setup();
  addRecord(store, { kind: 'fact', body: '活跃项目记录' });
  store.touch();

  const skipped = await consolidate(ws, { stores: [store], useLlm: false, ifIdle: true, idleMinutes: 60 });
  assert.equal(skipped.ran, false);
  assert.equal(skipped.stores[0]!.ran, false);
  assert.equal(skipped.stores[0]!.skippedReason, '尚未空闲');

  // With idleMinutes 0 it runs immediately
  const ran = await consolidate(ws, { stores: [store], useLlm: false, ifIdle: true, idleMinutes: 0 });
  assert.equal(ran.ran, true);
  assert.equal(ran.stores[0]!.ran, true);

  // Simulate old activity
  const old = new Date(Date.now() - 30 * 60_000).toISOString();
  fs.writeFileSync(path.join(store.dir, 'cache', 'last-activity'), String(new Date(old).getTime()), 'utf8');
  const ran2 = await consolidate(ws, { stores: [store], useLlm: false, ifIdle: true, idleMinutes: 10 });
  assert.equal(ran2.ran, true);
});

test('proposal rejection and unknown/invalid targets', async () => {
  const { ws, store } = setup();
  addRecord(store, { kind: 'fact', title: '同标题', body: '同标题' });
  addRecord(store, { kind: 'fact', title: '同标题', body: '同标题' });
  await consolidate(ws, { stores: [store], useLlm: false });
  const p = store.listProposals()[0]!;
  const found = findProposalInStores([store], p.id);
  assert.ok(found);
  rejectProposal(found!.store, p.id, { actor: 'test', reason: '不需要合并' });
  assert.equal(store.listProposals().length, 0);
  assert.ok(store.readJournal(50).some((e) => e.op === 'proposal_reject'));
  assert.throws(() => applyProposal(store, p.id), /未找到提案/);
});

test('archiving a record removes it from default search but keeps it in history', async () => {
  const { store } = setup();
  const r = addRecord(store, { kind: 'pitfall', body: '不要在 useEffect 里直接 await 异步鉴权。' });
  archiveRecord(store, r.id, { reason: '过时' });
  assert.equal(searchStore(store, { query: 'useEffect' }).length, 0);
  assert.ok(store.getRecord(r.id));
});

test('pre-redacted JSON inbox entries keep their redaction audit findings', async () => {
  const { ws, store } = setup();
  fs.mkdirSync(store.inboxDir, { recursive: true });
  fs.writeFileSync(
    path.join(store.inboxDir, 'pre-redacted.json'),
    JSON.stringify({ text: '临时记录：测试 token=⟨redacted:token⟩ 已吊销', findings: { token: 1 }, created_at: new Date().toISOString() }),
    'utf8',
  );
  await consolidate(ws, { stores: [store], useLlm: false });
  const episode = store.listRecords().find((r) => r.kind === 'episode')!;
  assert.ok(episode);
  assert.equal(episode.status, 'pending_review');
  assert.equal(episode.redaction.redacted, true);
  assert.equal(episode.redaction.findings.token, 1);
});
