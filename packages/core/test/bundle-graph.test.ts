import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addRecord,
  buildGraph,
  ensureProject,
  exportBundle,
  importBundle,
  openWorkspace,
  supersedeRecord,
  type NebulaWorkspace,
  type Store,
} from '../src/index.js';

// 伪造凭据：运行时拼接，避免被密钥扫描器误报。
const FAKE_GH = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz1234567890';

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function setup(): { ws: NebulaWorkspace; root: string; store: Store } {
  process.env.DAO_NEBULA_GLOBAL_DIR = tempDir('nebula-global-');
  const root = tempDir('nebula-repo-');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  const ws = openWorkspace(root);
  ensureProject(ws);
  return { ws: openWorkspace(root), root, store: ws.projectStore };
}

test('exportBundle → importBundle round-trip with re-redaction and replace mode', () => {
  const { store } = setup();
  const { old: keep, next: newer } = supersedeRecord(
    store,
    addRecord(store, { kind: 'fact', title: '服务端口', body: '本地开发服务监听 5173 端口。', tags: ['dev'] }).id,
    { kind: 'fact', title: '服务端口', body: '本地开发服务监听 4173 端口（保留）。', tags: ['dev'] },
    { reason: '端口调整' },
  );
  assert.equal(keep.status, 'superseded');
  assert.equal(newer.supersedes[0], keep.id);

  const out = path.join(tempDir('nebula-bundle-'), 'bundle');
  const manifest = exportBundle([store], out);
  assert.equal(manifest.kind, 'dao-nebula-memory-bundle');
  assert.equal(manifest.counts.records, 2);

  // Tamper bundle: inject a secret into one record and a duplicate id
  const lines = fs.readFileSync(path.join(out, 'records.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  const targetLine = lines.find((l) => l.id === keep.id)!;
  targetLine.body = `${String(targetLine.body)} 泄露 ${FAKE_GH}`;
  fs.writeFileSync(path.join(out, 'records.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');

  // Import into a fresh store
  const targetRoot = tempDir('nebula-target-');
  fs.mkdirSync(path.join(targetRoot, '.git'), { recursive: true });
  const targetWs = openWorkspace(targetRoot);
  ensureProject(targetWs);
  const target = targetWs.projectStore;

  const report = importBundle(target, out, 'merge');
  assert.equal(report.imported, 2);
  assert.ok(report.redacted >= 1);
  const imported = target.listRecords();
  assert.equal(imported.length, 2);
  const tampered = imported.find((r) => r.id === keep.id)!;
  assert.equal(tampered.redaction.redacted, true);
  assert.ok(!tampered.body.includes(FAKE_GH));
  assert.ok(tampered.body.includes('⟨redacted:token⟩'));

  // Re-importing in merge mode skips unchanged records
  const again = importBundle(target, out, 'merge');
  assert.equal(again.imported, 0);
  assert.equal(again.updated, 0);
  assert.equal(again.skipped, 2);

  // Replace mode removes existing records not in bundle
  addRecord(target, { kind: 'note', body: '只在目标库存在的记录' });
  assert.equal(target.listRecords().length, 3);
  const replaced = importBundle(target, out, 'replace');
  assert.equal(replaced.removed, 3);
  assert.equal(target.listRecords().length, 2);
  assert.ok(newer.id);
});

test('buildGraph produces supersedes edges, tag hubs, session hubs and masks private labels', () => {
  const { store } = setup();
  const a = addRecord(store, {
    kind: 'decision',
    title: '旧鉴权方案',
    body: '使用 localStorage 存 token',
    tags: ['auth', 'frontend'],
    importance: 3,
    source: { type: 'session', ref: 'ses_shared' },
  });
  const b = addRecord(store, {
    kind: 'fact',
    title: '登录页改版',
    body: '登录页使用表单组件',
    tags: ['auth', 'frontend'],
    importance: 2,
    source: { type: 'session', ref: 'ses_shared' },
  });
  const { next: c } = supersedeRecord(
    store,
    a.id,
    { kind: 'decision', title: '新鉴权方案', body: '改用 httpOnly cookie', tags: ['auth', 'frontend'], source: { type: 'session', ref: 'ses_shared' } },
    { reason: '安全要求' },
  );
  addRecord(store, {
    kind: 'note',
    title: '私密：个人备忘',
    body: '私密内容',
    tags: ['auth', 'secret-tag'],
    sensitivity: 'private',
    source: { type: 'session', ref: 'ses_private' },
  });
  addRecord(store, {
    kind: 'note',
    title: '私密伙伴',
    body: '另一条',
    tags: ['auth'],
    sensitivity: 'private',
  });

  const graph = buildGraph([store]);
  const records = graph.nodes.filter((n) => n.type === 'record');
  assert.equal(records.length, 5);

  const supEdge = graph.edges.find((e) => e.type === 'supersedes');
  assert.ok(supEdge);
  assert.equal(supEdge!.source, c.id);
  assert.equal(supEdge!.target, a.id);

  const privateNode = records.find((n) => n.kind === 'note');
  assert.equal(privateNode!.label, '🔒 私密条目');
  assert.deepEqual(privateNode!.tags, []);

  // Tag hub only for tags used ≥2 times and not counting private
  const tagHubs = graph.nodes.filter((n) => n.type === 'tag').map((n) => n.label);
  assert.ok(tagHubs.includes('#auth'));
  assert.ok(tagHubs.includes('#frontend'));
  assert.ok(!tagHubs.includes('#secret-tag'));

  // Session hub for shared source.ref (3 records with ses_shared)
  const session = graph.nodes.find((n) => n.type === 'session');
  assert.ok(session);
  const sessionEdges = graph.edges.filter((e) => e.type === 'session');
  assert.equal(sessionEdges.length, 3);
  assert.ok(graph.edges.every((e) => !e.id.includes('ses_private')));
  assert.equal(graph.stats.records, 5);
  assert.equal(graph.stats.sessions, 1);
  assert.ok(tagHubs.length >= 2);
});
