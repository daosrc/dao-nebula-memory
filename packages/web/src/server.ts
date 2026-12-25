import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyProposal,
  approveRecord,
  archiveRecord,
  buildGraph,
  consolidate,
  findProposalInStores,
  findRecordInStores,
  historyRecords,
  llmConfigFromEnv,
  openWorkspace,
  readStores,
  rejectProposal,
  rejectRecord,
  setPinned,
  type MemoryRecord,
  type NebulaWorkspace,
  type Store,
  type StoreSelector,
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

function storesFor(ctx: Ctx, scope: StoreSelector): Store[] {
  if (ctx.globalOnly) return ctx.ws.globalStore.exists ? [ctx.ws.globalStore] : [];
  return readStores(ctx.ws, scope);
}

function scopeParam(url: URL): StoreSelector {
  const s = url.searchParams.get('scope');
  if (s === 'project' || s === 'global') return s;
  return 'all';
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

  if (method === 'GET' && p === '/api/overview') {
    const stores = storesFor(ctx, 'all');
    let total = 0;
    let pendingRecords = 0;
    let pendingProposals = 0;
    for (const s of stores) {
      const recs = s.listRecords();
      total += recs.length;
      pendingRecords += recs.filter((r) => r.status === 'pending_review').length;
      pendingProposals += s.listProposals().length;
    }
    json(res, 200, {
      version: '0.1.0',
      workspace: {
        repoRoot: ctx.ws.repoRoot,
        projectDir: ctx.ws.projectDir,
        globalDir: ctx.ws.globalDir,
        projectExists: ctx.ws.projectStore.exists,
        globalExists: ctx.ws.globalStore.exists,
        globalOnly: ctx.globalOnly,
      },
      counts: { records: total, pendingRecords, pendingProposals },
      llmConfigured: Boolean(llmConfigFromEnv()),
      config: ctx.ws.config,
      stores: stores.map((s) => ({
        name: s.name,
        dir: s.dir,
        scope: s.scopeDefault,
        records: s.listRecords().length,
        proposals: s.listProposals().length,
      })),
    });
    return true;
  }

  if (method === 'GET' && p === '/api/graph') {
    const stores = storesFor(ctx, scopeParam(url));
    const graph = buildGraph(stores);
    json(res, 200, { ...graph, llmConfigured: Boolean(llmConfigFromEnv()) });
    return true;
  }

  if (method === 'GET' && p === '/api/records') {
    const scope = scopeParam(url);
    const kind = url.searchParams.get('kind') || '';
    const status = url.searchParams.get('status') || '';
    const query = (url.searchParams.get('query') || '').trim().toLowerCase();
    const includePrivate = url.searchParams.get('includePrivate') === '1';
    const limit = Math.min(500, Number(url.searchParams.get('limit') || 200));
    const out: Record<string, unknown>[] = [];
    for (const s of storesFor(ctx, scope)) {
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
    const stores = storesFor(ctx, 'all');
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
    for (const s of storesFor(ctx, scopeParam(url))) {
      for (const prop of s.listProposals()) out.push({ ...prop, store: s.name });
    }
    json(res, 200, { items: out });
    return true;
  }

  const propMatch = p.match(/^\/api\/proposals\/([^/]+)\/action$/);
  if (propMatch && method === 'POST') {
    const id = decodeURIComponent(propMatch[1]!);
    const stores = storesFor(ctx, 'all');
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
    const stores = storesFor(ctx, scopeParam(url));
    if (!stores.length) {
      json(res, 200, { ran: false, at: new Date().toISOString(), llmUsed: false, stores: [], errors: ['尚未初始化任何记忆库'] });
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
    for (const s of storesFor(ctx, scopeParam(url))) {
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
  };
  const file = map[pathname];
  if (!file) return false;
  const full = path.join(PUBLIC_DIR, file);
  try {
    const content = fs.readFileSync(full);
    const type =
      file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8';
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
