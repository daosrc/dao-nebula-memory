import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyProposal,
  approveRecord,
  archiveRecord,
  buildGraph,
  consolidate,
  describeLlmConfig,
  describeLlmEnvConfig,
  findProposalInStores,
  findRecordInStores,
  historyRecords,
  openWorkspace,
  readConfig,
  readRegistry,
  rejectProposal,
  rejectRecord,
  setPinned,
  storeFor,
  storeLlmApiKey,
  writeConfig,
  type MemoryRecord,
  type NebulaConfig,
  type NebulaWorkspace,
  type Store,
} from '@dao-nebula/core';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

export interface WebServerOptions {
  workspace?: NebulaWorkspace;
  port?: number;
  host?: string;
  globalOnly?: boolean;
}

export interface RunningWebServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

interface Ctx {
  ws: NebulaWorkspace;
  globalOnly: boolean;
}

interface StoreEntry {
  key: string;
  store: Store;
  kind: 'project' | 'global';
  current: boolean;
}

function canonicalDir(dir: string): string {
  const abs = path.resolve(dir);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/** 当前项目 + 已登记且存在的其他项目 + 全局库（按目录去重）。 */
function knownStoreEntries(ctx: Ctx): StoreEntry[] {
  if (ctx.globalOnly) {
    return [{ key: 'global', store: ctx.ws.globalStore, kind: 'global', current: false }];
  }
  const out: StoreEntry[] = [];
  const seen = new Set<string>();
  const add = (entry: StoreEntry): void => {
    const dirKey = canonicalDir(entry.store.dir);
    if (seen.has(dirKey)) return;
    seen.add(dirKey);
    out.push(entry);
  };
  add({ key: 'project', store: ctx.ws.projectStore, kind: 'project', current: true });
  for (const reg of readRegistry()) {
    const dir = path.join(reg.path, '.dao-nebula');
    const store = storeFor(dir, 'project');
    if (!store.exists) continue;
    add({ key: `project:${dir}`, store, kind: 'project', current: false });
  }
  add({ key: 'global', store: ctx.ws.globalStore, kind: 'global', current: false });
  return out;
}

function selectionParam(url: URL): string | null {
  const store = url.searchParams.get('store');
  if (store) return store;
  const scope = url.searchParams.get('scope');
  if (scope === 'project' || scope === 'global' || scope === 'all') return scope;
  return null;
}

function storesForSelection(ctx: Ctx, selection: string | null): Store[] {
  const entries = knownStoreEntries(ctx);
  if (!selection || selection === 'all') return entries.filter((e) => e.store.exists).map((e) => e.store);
  const hit = entries.find((e) => e.key === selection);
  return hit && hit.store.exists ? [hit.store] : [];
}

function selectedStores(ctx: Ctx, url: URL): Store[] {
  return storesForSelection(ctx, selectionParam(url));
}

function allExistingStores(ctx: Ctx): Store[] {
  return knownStoreEntries(ctx)
    .filter((e) => e.store.exists)
    .map((e) => e.store);
}

/** 默认视图：启动目录的当前项目有记忆则用项目库，否则回落到全局库。 */
function defaultStoreKey(entries: StoreEntry[]): string {
  const project = entries.find((e) => e.key === 'project');
  if (project && project.store.exists && project.store.listRecords().length > 0) return 'project';
  if (entries.some((e) => e.key === 'global')) return 'global';
  return project ? 'project' : 'all';
}

function displayPath(dir: string, kind: 'project' | 'global'): string {
  const home = os.homedir();
  let p = dir;
  if (kind === 'project' && path.basename(dir) === '.dao-nebula') p = path.dirname(dir);
  if (p === home) return '~';
  if (p.startsWith(home + path.sep)) return `~${p.slice(home.length)}`;
  return p;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > 1024 * 1024) throw new Error('请求体过大');
    chunks.push(buf);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
}

function recordSummary(r: MemoryRecord, storeName: string): Record<string, unknown> {
  return {
    id: r.id,
    title: r.title,
    kind: r.kind,
    status: r.status,
    scope: r.scope,
    tags: r.tags,
    importance: r.importance,
    confidence: r.confidence,
    pinned: r.pinned,
    sensitivity: r.sensitivity,
    redacted: r.redaction.redacted,
    created_at: r.created_at,
    updated_at: r.updated_at,
    store: storeName,
  };
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, ctx: Ctx): Promise<boolean> {
  const method = req.method ?? 'GET';
  const p = url.pathname;

  if (method === 'GET' && p === '/api/settings') {
    const config = readConfig();
    ctx.ws.config = config;
    const previewMode = url.searchParams.get('llmMode');
    const preview = previewMode === 'agent' || previewMode === 'env' ? previewMode : undefined;
    json(res, 200, {
      config,
      llm: describeLlmConfig(preview ?? config.llmMode),
      llmEnv: describeLlmEnvConfig(),
      previewing: Boolean(preview && preview !== config.llmMode),
    });
    return true;
  }

  if (method === 'POST' && p === '/api/settings') {
    const body = await readBody(req);
    const patch: Partial<NebulaConfig> = {};
    if (body.llmMode !== undefined) {
      const llmMode = String(body.llmMode);
      if (llmMode !== 'agent' && llmMode !== 'env') {
        throw new Error('llmMode 只支持 agent（自动读取当前 Agent 模型）或 env（环境变量）');
      }
      patch.llmMode = llmMode;
    }
    if (body.autoApply !== undefined) {
      if (typeof body.autoApply !== 'boolean') throw new Error('autoApply 只支持 true 或 false');
      patch.autoApply = body.autoApply;
    }
    if (body.llmEnv !== undefined) {
      if (!body.llmEnv || typeof body.llmEnv !== 'object' || Array.isArray(body.llmEnv)) {
        throw new Error('llmEnv 格式无效');
      }
      if (patch.llmMode !== 'env') throw new Error('保存手动环境变量配置时 llmMode 必须为 env');
      const env = body.llmEnv as Record<string, unknown>;
      const baseUrl = typeof env.baseUrl === 'string' ? env.baseUrl.trim() : '';
      const model = typeof env.model === 'string' ? env.model.trim() : '';
      const apiKey = typeof env.apiKey === 'string' ? env.apiKey.trim() : '';
      if (!baseUrl) throw new Error('请填写 Base URL');
      let parsed: URL;
      try {
        parsed = new URL(baseUrl);
      } catch {
        throw new Error('Base URL 格式无效，需为 http:// 或 https:// 开头的地址');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Base URL 只支持 http:// 或 https:// 协议');
      }
      if (parsed.username || parsed.password) {
        throw new Error('Base URL 不应包含用户名或密码，请将 API Key 单独填写');
      }
      if (!model) throw new Error('请填写模型名称');
      const currentEnv = describeLlmEnvConfig();
      if (!apiKey && !currentEnv.apiKeyStored && !currentEnv.apiKeyFromEnv) {
        throw new Error('请填写 API Key');
      }
      if (apiKey) {
        const stored = storeLlmApiKey(apiKey);
        if (!stored.ok) throw new Error(stored.reason);
      }
      patch.llmEnvBaseUrl = baseUrl;
      patch.llmEnvModel = model;
    }
    if (Object.keys(patch).length === 0) throw new Error('缺少可保存的设置项（llmMode / autoApply / llmEnv）');
    const config = writeConfig(patch);
    ctx.ws = openWorkspace(ctx.ws.cwd);
    json(res, 200, {
      ok: true,
      config,
      llm: describeLlmConfig(config.llmMode),
      llmEnv: describeLlmEnvConfig(),
    });
    return true;
  }

  if (method === 'GET' && p === '/api/overview') {
    const entries = knownStoreEntries(ctx);
    const catalog = entries.map((e) => {
      const exists = e.store.exists;
      const recs = exists ? e.store.listRecords() : [];
      return {
        key: e.key,
        name: e.store.name,
        kind: e.kind,
        current: e.current,
        dir: e.store.dir,
        path: displayPath(e.store.dir, e.kind),
        scope: e.store.scopeDefault,
        exists,
        records: recs.length,
        pendingRecords: recs.filter((r) => r.status === 'pending_review').length,
        proposals: exists ? e.store.listProposals().length : 0,
      };
    });
    const existing = catalog.filter((e) => e.exists);
    const total = existing.reduce((n, e) => n + e.records, 0);
    const pendingRecords = existing.reduce((n, e) => n + e.pendingRecords, 0);
    const pendingProposals = existing.reduce((n, e) => n + e.proposals, 0);
    const llm = describeLlmConfig(ctx.ws.config.llmMode);
    json(res, 200, {
      version: '0.1.0',
      workspace: {
        cwd: ctx.ws.cwd,
        repoRoot: ctx.ws.repoRoot,
        projectDir: ctx.ws.projectDir,
        globalDir: ctx.ws.globalDir,
        projectExists: ctx.ws.projectStore.exists,
        globalExists: ctx.ws.globalStore.exists,
        globalOnly: ctx.globalOnly,
      },
      defaultStore: defaultStoreKey(entries),
      counts: { records: total, pendingRecords, pendingProposals },
      llmConfigured: llm.configured,
      llm,
      config: ctx.ws.config,
      stores: existing.map((e) => ({
        name: e.name,
        dir: e.dir,
        scope: e.scope,
        records: e.records,
        proposals: e.proposals,
      })),
      catalog,
    });
    return true;
  }

  if (method === 'GET' && p === '/api/graph') {
    const stores = selectedStores(ctx, url);
    const graph = buildGraph(stores);
    json(res, 200, { ...graph, llmConfigured: describeLlmConfig(ctx.ws.config.llmMode).configured });
    return true;
  }

  if (method === 'GET' && p === '/api/records') {
    const kind = url.searchParams.get('kind') || '';
    const status = url.searchParams.get('status') || '';
    const query = (url.searchParams.get('query') || '').trim().toLowerCase();
    const includePrivate = url.searchParams.get('includePrivate') === '1';
    const limit = Math.min(500, Number(url.searchParams.get('limit') || 200));
    const out: Record<string, unknown>[] = [];
    for (const s of selectedStores(ctx, url)) {
      for (const r of s.listRecords()) {
        if (!includePrivate && r.sensitivity === 'private') continue;
        if (kind && r.kind !== kind) continue;
        if (status && r.status !== status) continue;
        if (query) {
          const hay = `${r.title}\n${r.body}\n${r.tags.join(' ')}`.toLowerCase();
          if (!query.split(/\s+/).every((t) => hay.includes(t))) continue;
        }
        out.push({ ...recordSummary(r, s.name), body: r.body });
      }
    }
    out.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    json(res, 200, { total: out.length, items: out.slice(0, limit) });
    return true;
  }

  const recMatch = p.match(/^\/api\/records\/([^/]+)(?:\/(action|history))?$/);
  if (recMatch) {
    const id = decodeURIComponent(recMatch[1]!);
    const action = recMatch[2];
    const stores = allExistingStores(ctx);
    const found = findRecordInStores(stores, id);
    if (!found) {
      json(res, 404, { error: `未找到记忆 ${id}` });
      return true;
    }
    if (method === 'GET' && action === 'history') {
      const chain = historyRecords(found.store, id);
      json(res, 200, { id, chain });
      return true;
    }
    if (method === 'GET' && !action) {
      json(res, 200, {
        record: found.record,
        store: { name: found.store.name, dir: found.store.dir, scope: found.store.scopeDefault },
        history: historyRecords(found.store, id),
      });
      return true;
    }
    if (method === 'POST' && action === 'action') {
      const body = await readBody(req);
      const act = String(body.action ?? '');
      if (act === 'approve') {
        if (found.record.status !== 'pending_review') throw new Error('该记忆不在待审核状态');
        approveRecord(found.store, id, { actor: 'web' });
      } else if (act === 'reject') {
        if (found.record.status !== 'pending_review') throw new Error('该记忆不在待审核状态');
        rejectRecord(found.store, id, { actor: 'web', reason: 'web review' });
      } else if (act === 'archive') {
        archiveRecord(found.store, id, { actor: 'web' });
      } else if (act === 'pin' || act === 'unpin') {
        setPinned(found.store, id, act === 'pin', { actor: 'web' });
      } else {
        throw new Error(`未知操作 ${act}`);
      }
      json(res, 200, { ok: true });
      return true;
    }
  }

  if (method === 'GET' && p === '/api/proposals') {
    const out: Record<string, unknown>[] = [];
    for (const s of selectedStores(ctx, url)) {
      for (const prop of s.listProposals()) out.push({ ...prop, store: s.name });
    }
    json(res, 200, { items: out });
    return true;
  }

  const propMatch = p.match(/^\/api\/proposals\/([^/]+)\/action$/);
  if (propMatch && method === 'POST') {
    const id = decodeURIComponent(propMatch[1]!);
    const stores = allExistingStores(ctx);
    const found = findProposalInStores(stores, id);
    if (!found) {
      json(res, 404, { error: `未找到提案 ${id}` });
      return true;
    }
    const body = await readBody(req);
    const act = String(body.action ?? '');
    if (act === 'approve') {
      const result = applyProposal(found.store, id, { actor: 'web' });
      json(res, 200, { ok: true, result });
    } else if (act === 'reject') {
      rejectProposal(found.store, id, { actor: 'web', reason: String(body.reason ?? 'web review') });
      json(res, 200, { ok: true });
    } else {
      json(res, 400, { error: `未知操作 ${act}` });
    }
    return true;
  }

  if (method === 'POST' && p === '/api/consolidate') {
    const stores = selectedStores(ctx, url);
    if (!stores.length) {
      json(res, 200, {
        ran: false,
        at: new Date().toISOString(),
        llmUsed: false,
        stores: [],
        errors: ['所选记忆库尚未创建（首次写入时自动创建）'],
      });
      return true;
    }
    const report = await consolidate(ctx.ws, { stores, actor: 'web', useLlm: !ctx.globalOnly });
    // Consolidation may change config/profile; refresh context snapshot
    ctx.ws = openWorkspace(ctx.ws.cwd);
    json(res, 200, report);
    return true;
  }

  if (method === 'GET' && p === '/api/journal') {
    const limit = Math.min(200, Number(url.searchParams.get('limit') || 50));
    const all: (Record<string, unknown> & { store: string })[] = [];
    for (const s of selectedStores(ctx, url)) {
      for (const e of s.readJournal(limit)) all.push({ ...e, store: s.name });
    }
    all.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
    json(res, 200, { items: all.slice(0, limit) });
    return true;
  }

  return false;
}

function serveStatic(res: http.ServerResponse, pathname: string): boolean {
  const map: Record<string, string> = {
    '/': 'index.html',
    '/index.html': 'index.html',
    '/app.js': 'app.js',
    '/style.css': 'style.css',
    '/nebula.js': 'nebula.js',
    '/nebula.css': 'nebula.css',
    '/logo.svg': 'logo.svg',
  };
  const file = map[pathname];
  if (!file) return false;
  const full = path.join(PUBLIC_DIR, file);
  try {
    const content = fs.readFileSync(full);
    const type = file.endsWith('.html')
      ? 'text/html; charset=utf-8'
      : file.endsWith('.js')
        ? 'text/javascript; charset=utf-8'
        : file.endsWith('.svg')
          ? 'image/svg+xml'
          : 'text/css; charset=utf-8';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

export async function startWebServer(opts: WebServerOptions = {}): Promise<RunningWebServer> {
  const ws = opts.workspace ?? openWorkspace(process.cwd());
  const ctx: Ctx = { ws, globalOnly: Boolean(opts.globalOnly) };
  const host = opts.host ?? '127.0.0.1';
  const wantedPort = opts.port ?? 4173;

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', `http://${host}`);
        if (url.pathname.startsWith('/api/')) {
          const handled = await handleApi(req, res, url, ctx);
          if (!handled) json(res, 404, { error: 'API 不存在' });
          return;
        }
        if ((req.method ?? 'GET') === 'GET' && serveStatic(res, url.pathname)) return;
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not found');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!res.headersSent) json(res, 400, { error: msg });
        else res.end();
      }
    })();
  });

  const listenOn = (port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException): void => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        server.off('error', onError);
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });

  let port = wantedPort;
  let lastErr: unknown = null;
  for (let i = 0; i < 20; i++) {
    try {
      port = await listenOn(wantedPort + i);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') break;
    }
  }
  if (lastErr) throw lastErr;
  return {
    url: `http://${host}:${port}`,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
