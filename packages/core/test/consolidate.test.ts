import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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
  setPinned,
  writeConfig,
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
  process.env.DAO_NEBULA_KEYCHAIN = path.join(tempDir('nebula-empty-keychain-'), 'missing.keychain-db');
  const root = tempDir('nebula-repo-');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  const ws = openWorkspace(root);
  ensureProject(ws);
  return { ws: openWorkspace(root), root, store: ws.projectStore };
}

function setProposalCreatedAt(store: Store, proposalId: string, iso: string): void {
  const file = path.join(store.proposalsDir, `${proposalId}.json`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { created_at: string };
  raw.created_at = iso;
  fs.writeFileSync(file, JSON.stringify(raw, null, 2) + '\n', 'utf8');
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

  const report = await consolidate(ws, { stores: [store], useLlm: false, actor: 'test', autoApply: false });
  assert.equal(report.ran, true);
  assert.equal(report.llmUsed, false);
  assert.equal(report.autoApply, false);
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
  await consolidate(ws, { stores: [store], useLlm: false, autoApply: false });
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

test('consolidate auto-applies safe duplicate merges by default and drains duplicate/stale proposals', async () => {
  const { ws, store } = setup();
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
  const c = addRecord(store, { kind: 'fact', title: '其他事实', body: '保留记录。' });
  const gone = addRecord(store, { kind: 'fact', title: '已归档记录', body: '已归档。' });
  archiveRecord(store, gone.id);

  const t0 = Date.now();
  const mk = (reason: string, payload: Record<string, unknown>, offset: number) => {
    const p = store.createProposal({ type: 'merge', origin: 'heuristic', confidence: 1, reason, payload });
    setProposalCreatedAt(store, p.id, new Date(t0 + offset).toISOString());
    return p;
  };
  const p1 = mk('旧重复提案 A', { keep: b.id, remove: [a.id] }, 1000);
  const p2 = mk('旧重复提案 B', { keep: b.id, remove: [a.id] }, 2000);
  const pStale = mk('失效目标', { keep: c.id, remove: [gone.id] }, 3000);

  const report = await consolidate(ws, { stores: [store], useLlm: false });
  assert.equal(report.autoApply, true);
  const sr = report.stores[0]!;
  assert.deepEqual(sr.autoApplied, [p1.id]);
  assert.ok(sr.autoRejected.includes(p2.id));
  assert.ok(sr.autoRejected.includes(pStale.id));
  assert.equal(sr.pendingProposals, 0);
  assert.equal(store.getRecord(a.id)!.status, 'superseded');
  assert.equal(store.getRecord(a.id)!.superseded_by, b.id);
  assert.equal(store.getRecord(b.id)!.status, 'active');
  assert.equal(store.listProposals().length, 0);
  const journal = store.readJournal(100);
  assert.ok(journal.some((e) => e.op === 'proposal_apply' && e.id === p1.id));
  assert.ok(journal.some((e) => e.op === 'proposal_reject' && e.id === p2.id));
  assert.ok(journal.some((e) => e.op === 'proposal_reject' && e.id === pStale.id));
});

test('auto review applies high-confidence safe LLM proposals and keeps risky ones pending', async () => {
  const { ws, store } = setup();
  const old = addRecord(store, {
    kind: 'decision',
    title: '部署方式',
    body: '本地手工 rsync 部署到服务器。',
    importance: 3,
  });
  const archivedTarget = addRecord(store, { kind: 'fact', title: '旧记录', body: '已归档。' });
  archiveRecord(store, archivedTarget.id);
  const temp = addRecord(store, { kind: 'note', title: '临时公告', body: '临时公告内容。', importance: 2 });
  const pinnedArchive = addRecord(store, { kind: 'fact', title: '置顶规范', body: '必须保留的置顶规范。' });
  setPinned(store, pinnedArchive.id, true);
  const topArchive = addRecord(store, { kind: 'fact', title: '最高重要度规范', body: '最高重要度规范内容。', importance: 5 });
  const privateOld = addRecord(store, {
    kind: 'fact',
    title: '私密记录',
    body: '私密记录不应自动替代。',
    sensitivity: 'private',
  });

  const t0 = Date.now();
  const mk = (
    input: Parameters<Store['createProposal']>[0],
    offset: number,
  ): ReturnType<Store['createProposal']> => {
    const p = store.createProposal(input);
    setProposalCreatedAt(store, p.id, new Date(t0 + offset).toISOString());
    return p;
  };
  const addProp = mk(
    {
      type: 'add',
      origin: 'llm',
      confidence: 0.9,
      reason: '新增可复用流程',
      payload: { title: '发布流程', body: '发布前运行构建与测试。', kind: 'procedure', tags: ['release'], importance: 3 },
    },
    1000,
  );
  const supProp = mk(
    {
      type: 'supersede',
      origin: 'llm',
      confidence: 0.9,
      reason: '部署方式已更新',
      payload: {
        old: old.id,
        title: '部署方式',
        body: '现在通过 CI 自动部署到服务器。',
        kind: 'decision',
        tags: [],
        importance: 3,
      },
    },
    2000,
  );
  const archProp = mk(
    { type: 'archive', origin: 'llm', confidence: 0.9, reason: '临时公告已过期', payload: { id: temp.id } },
    3000,
  );
  const lowAdd = mk(
    {
      type: 'add',
      origin: 'llm',
      confidence: 0.5,
      reason: '不确定的新增',
      payload: { title: '低置信新增', body: '这条内容置信度不足。', kind: 'fact', tags: [], importance: 2 },
    },
    4000,
  );
  const pinnedArch = mk(
    { type: 'archive', origin: 'llm', confidence: 0.99, reason: '归档置顶记录', payload: { id: pinnedArchive.id } },
    5000,
  );
  const topArch = mk(
    { type: 'archive', origin: 'llm', confidence: 0.99, reason: '归档最高重要度记录', payload: { id: topArchive.id } },
    8000,
  );
  const privateSup = mk(
    {
      type: 'supersede',
      origin: 'llm',
      confidence: 0.99,
      reason: '替代私密记录',
      payload: { old: privateOld.id, title: '私密记录', body: '新的私密内容。', kind: 'fact', tags: [], importance: 3 },
    },
    9000,
  );
  const staleArch = mk(
    { type: 'archive', origin: 'llm', confidence: 0.99, reason: '目标已归档', payload: { id: archivedTarget.id } },
    6000,
  );
  const manualProp = mk(
    {
      type: 'add',
      origin: 'manual',
      confidence: 1,
      reason: '手工创建',
      payload: { title: '手动新增', body: '手动提案不应自动应用。', kind: 'fact', tags: [], importance: 2 },
    },
    7000,
  );

  const report = await consolidate(ws, { stores: [store], useLlm: false });
  const sr = report.stores[0]!;
  assert.deepEqual(sr.autoApplied, [addProp.id, supProp.id, archProp.id]);
  assert.deepEqual(sr.autoRejected, [staleArch.id]);
  assert.equal(sr.pendingProposals, 5);
  assert.deepEqual(
    store.listProposals().map((p) => p.id).sort(),
    [lowAdd.id, pinnedArch.id, topArch.id, privateSup.id, manualProp.id].sort(),
  );

  const added = store.listRecords().find((r) => r.title === '发布流程');
  assert.ok(added);
  assert.equal(added!.status, 'active');
  assert.equal(added!.body, '发布前运行构建与测试。');
  assert.equal(store.getRecord(old.id)!.status, 'superseded');
  assert.equal(store.getRecord(temp.id)!.status, 'archived');
  assert.equal(store.getRecord(pinnedArchive.id)!.status, 'active');
  assert.equal(store.getRecord(topArchive.id)!.status, 'active');
  assert.equal(store.getRecord(privateOld.id)!.status, 'active');
  assert.equal(store.listRecords().some((r) => r.title === '手动新增'), false);
});

test('auto review rejects duplicate adds, expired proposals and near-duplicates', async () => {
  const { ws, store } = setup();
  addRecord(store, {
    kind: 'decision',
    title: '包管理器选择',
    body: '前端包管理统一使用 pnpm，锁文件需要提交到仓库。',
  });
  const archived = addRecord(store, { kind: 'fact', title: '已归档记录', body: '已归档。' });
  archiveRecord(store, archived.id);

  const t0 = Date.now();
  const mk = (input: Parameters<Store['createProposal']>[0], offset: number) => {
    const p = store.createProposal(input);
    setProposalCreatedAt(store, p.id, new Date(t0 + offset).toISOString());
    return p;
  };
  const firstAdd = mk(
    {
      type: 'add',
      origin: 'llm',
      confidence: 0.95,
      reason: '新增发布检查',
      payload: { title: '发布检查', body: '发布前必须运行构建和测试并确认通过。', kind: 'procedure', tags: [], importance: 3 },
    },
    1000,
  );
  const nearDup = mk(
    {
      type: 'add',
      origin: 'llm',
      confidence: 0.95,
      reason: '换个标题重复提出',
      payload: { title: '发布检查流程', body: '发布前必须运行构建和测试并确认通过。', kind: 'procedure', tags: [], importance: 3 },
    },
    2000,
  );
  const activeDup = mk(
    {
      type: 'add',
      origin: 'llm',
      confidence: 0.95,
      reason: '重复已有结论',
      payload: {
        title: 'pnpm 选择',
        body: '前端包管理统一使用 pnpm，锁文件需要提交到仓库。',
        kind: 'decision',
        tags: [],
        importance: 3,
      },
    },
    3000,
  );
  const staleArch = mk(
    { type: 'archive', origin: 'llm', confidence: 0.95, reason: '目标已归档', payload: { id: archived.id } },
    4000,
  );
  const expired = mk(
    {
      type: 'add',
      origin: 'llm',
      confidence: 0.99,
      reason: '超过保留期',
      payload: { title: '过期新增', body: '过期提案不应生效。', kind: 'fact', tags: [], importance: 2 },
    },
    -20 * 24 * 60 * 60 * 1000,
  );

  const report = await consolidate(ws, { stores: [store], useLlm: false });
  const sr = report.stores[0]!;
  assert.deepEqual(sr.autoApplied, [firstAdd.id]);
  assert.equal(sr.autoRejected.length, 4);
  for (const id of [nearDup.id, activeDup.id, staleArch.id, expired.id]) {
    assert.ok(sr.autoRejected.includes(id), `expected ${id} to be auto-rejected`);
  }
  assert.equal(sr.pendingProposals, 0);
  assert.equal(store.listRecords().filter((r) => r.title === '发布检查' || r.title === '发布检查流程').length, 1);
  assert.equal(store.listRecords().some((r) => r.title === '过期新增'), false);
});

test('LLM proposals use confidence for auto-apply and cache against the resulting active set', async () => {
  const { ws, store } = setup();
  writeConfig({ llmMode: 'env', autoApply: true });
  addRecord(store, { kind: 'fact', title: '现有事实一', body: '现有事实一的内容。' });
  addRecord(store, { kind: 'fact', title: '现有事实二', body: '现有事实二的内容。' });

  let calls = 0;
  let systemPrompt = '';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      calls++;
      try {
        const parsed = JSON.parse(body) as { messages?: { content?: string }[] };
        systemPrompt = parsed.messages?.[0]?.content ?? '';
      } catch {
        systemPrompt = '';
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  proposals: [
                    {
                      type: 'add',
                      title: '发布前检查',
                      body: '发布前必须运行构建与测试并确认全部通过。',
                      kind: 'procedure',
                      tags: ['release'],
                      importance: 3,
                      confidence: 0.9,
                      reason: '沉淀发布流程',
                    },
                  ],
                }),
              },
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('fake LLM server did not bind');
  process.env.DAO_NEBULA_LLM_BASE_URL = `http://127.0.0.1:${addr.port}/v1`;
  process.env.DAO_NEBULA_LLM_API_KEY = FAKE_SK;
  process.env.DAO_NEBULA_LLM_MODEL = 'fake-model';
  delete process.env.DAO_NEBULA_LLM_FORCE;
  try {
    const report = await consolidate(ws, { stores: [store], useLlm: true });
    const sr = report.stores[0]!;
    assert.equal(report.llmUsed, true);
    assert.equal(report.llmSource, 'env');
    assert.equal(report.llmModel, 'fake-model');
    assert.equal(sr.autoApplied.length, 1);
    assert.equal(sr.pendingProposals, 0);
    assert.equal(store.listProposals().length, 0);
    assert.ok(store.listRecords().some((r) => r.title === '发布前检查' && r.status === 'active'));
    assert.equal(calls, 1);
    assert.match(systemPrompt, /confidence/);
    assert.match(systemPrompt, /不要提出关于整合过程/);

    // 自动应用改变了活跃集合；缓存键按应用后的集合写入，因此下一次不会立刻再调用 LLM。
    const second = await consolidate(ws, { stores: [store], useLlm: true });
    assert.equal(calls, 1);
    assert.equal(second.stores[0]!.autoApplied.length, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env.DAO_NEBULA_LLM_BASE_URL;
    delete process.env.DAO_NEBULA_LLM_API_KEY;
    delete process.env.DAO_NEBULA_LLM_MODEL;
  }
});

test('autoApply false keeps safe proposals pending while cleaning exact duplicates', async () => {
  const { ws, store } = setup();
  const a = addRecord(store, { kind: 'fact', title: '同名事实', body: '同名事实内容。' });
  const b = addRecord(store, { kind: 'fact', title: '同名事实', body: '同名事实内容。' });
  await consolidate(ws, { stores: [store], useLlm: false, autoApply: false });
  // 默认启发式生成一条，不受 autoApply=false 影响仍留在待审核。
  const first = store.listProposals();
  assert.equal(first.length, 1);
  assert.equal(first[0]!.type, 'merge');
  assert.equal(store.getRecord(a.id)!.status, 'active');
  assert.equal(store.getRecord(b.id)!.status, 'active');

  // 再手工塞入重复/失效提案，下一次整合在 autoApply=false 下仍会清理它们。
  const dup = store.createProposal({
    type: 'merge',
    origin: 'heuristic',
    confidence: 1,
    reason: '重复',
    payload: { keep: first[0]!.payload.keep, remove: first[0]!.payload.remove },
  });
  setProposalCreatedAt(store, dup.id, new Date(Date.now() + 1000).toISOString());
  const c = addRecord(store, { kind: 'fact', title: '另一事实', body: '另一事实内容。' });
  const d = addRecord(store, { kind: 'fact', title: '已归档事实', body: '已归档事实内容。' });
  archiveRecord(store, d.id);
  const stale = store.createProposal({
    type: 'merge',
    origin: 'heuristic',
    confidence: 1,
    reason: '目标已归档',
    payload: { keep: c.id, remove: [d.id] },
  });
  const report = await consolidate(ws, { stores: [store], useLlm: false, autoApply: false });
  const sr = report.stores[0]!;
  assert.equal(sr.autoApplied.length, 0);
  assert.ok(sr.autoRejected.includes(dup.id));
  assert.ok(sr.autoRejected.includes(stale.id));
  const remaining = store.listProposals();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]!.id, first[0]!.id);
  assert.equal(store.getRecord(a.id)!.status, 'active');
});
