#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import {
  KINDS,
  SENSITIVITIES,
  addRecord,
  buildStartupContext,
  consolidate,
  findRecordInStores,
  historyRecords,
  llmConfigFromEnv,
  openWorkspace,
  readStores,
  searchStores,
  supersedeRecord,
  writeStore,
  type Kind,
  type MemoryRecord,
  type Source,
} from '@dao-nebula/core';

const VERSION = '0.1.0';

function ws(cwd?: string) {
  return openWorkspace(cwd || process.env.DAO_NEBULA_CWD || process.cwd());
}

function parseSource(raw: string | undefined): Source | undefined {
  if (!raw) return undefined;
  if (/^https?:\/\//i.test(raw)) return { type: 'url', ref: raw };
  const idx = raw.indexOf(':');
  if (idx > 0) return { type: raw.slice(0, idx), ref: raw.slice(idx + 1) };
  return { type: raw };
}

function textResult(text: string, isError = false) {
  return { content: [{ type: 'text' as const, text }], ...(isError ? { isError: true } : {}) };
}

function briefRecord(r: MemoryRecord) {
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    scope: r.scope,
    title: r.title,
    tags: r.tags,
    importance: r.importance,
    confidence: r.confidence,
    pinned: r.pinned,
    created_at: r.created_at,
    updated_at: r.updated_at,
    valid_to: r.valid_to,
    source: r.source,
    redacted: r.redaction.redacted,
  };
}

function latestHandoffText(): string {
  const w = ws();
  const records = readStores(w, 'all').flatMap((s) => s.listRecords());
  const handoffs = records
    .filter((r) => r.status === 'active' && r.kind === 'handoff' && r.sensitivity !== 'private')
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const h = handoffs[0];
  if (!h) return '暂无交接记录。';
  return `# 最近交接 · ${h.title}\n- id: ${h.id}\n- created_at: ${h.created_at}\n- source: ${h.source.type}${h.source.ref ? `:${h.source.ref}` : ''}\n\n${h.body}`;
}

function profileText(): string {
  const w = ws();
  const parts: string[] = [];
  for (const s of readStores(w, 'all')) {
    const p = s.readProfile().trim();
    if (p) parts.push(p);
  }
  return parts.length ? parts.join('\n\n---\n\n') : '暂无记忆画像。请先写入记忆并运行 dao_nebula_consolidate。';
}

function createServer(): McpServer {
  const server = new McpServer({ name: 'dao-nebula-memory', version: VERSION });

  const scopeSchema = z.enum(['all', 'project', 'global']);

  server.registerTool(
    'dao_nebula_context',
    {
      title: 'Memory context (on demand)',
      description:
        '按需获取一份记忆上下文包：规则层指针 + 项目/全局记忆画像 + 最近交接 + 置顶/高重要度记忆，受 token 预算限制。当需要回忆项目约定、历史决策，或继续之前未完成的任务时再调用；不要求每次会话固定调用。',
      inputSchema: z.object({
        budget: z.number().int().min(200).max(8000).optional().describe('上下文 token 预算，默认 1500'),
        scope: scopeSchema.optional(),
        cwd: z.string().optional().describe('目标仓库/工作目录（默认 MCP 进程 cwd）；当客户端进程 cwd 不在目标仓库时传入该仓库路径'),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ budget, scope, cwd }) => {
      const w = ws(cwd);
      const stores = readStores(w, scope ?? 'all');
      if (!stores.length) {
        return textResult('记忆库尚未初始化。可以先用 dao_nebula_add 写入第一条记忆（会自动初始化项目级 .dao-nebula/），或在 CLI 运行 dn init。');
      }
      return textResult(buildStartupContext(w, { budget: budget ?? 1500, stores }));
    },
  );

  server.registerTool(
    'dao_nebula_search',
    {
      title: 'Search memories',
      description:
        '混合检索长期记忆（FTS5 trigram 候选 + 关键词/时近性/重要度打分）。返回 id、标题、类型、状态、摘要片段，不含密钥；私密记忆默认不返回。',
      inputSchema: z.object({
        query: z.string().min(1).describe('检索词，可多词（空格分隔）'),
        kinds: z.array(z.enum(KINDS)).optional(),
        asOf: z.string().optional().describe('ISO 时间；查询该时间点有效的记忆（时间回放）'),
        limit: z.number().int().min(1).max(30).optional(),
        scope: scopeSchema.optional(),
        includePrivate: z.boolean().optional(),
        cwd: z.string().optional().describe('目标仓库/工作目录（默认 MCP 进程 cwd）；当客户端进程 cwd 不在目标仓库时传入该仓库路径'),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ query, kinds, asOf, limit, scope, includePrivate, cwd }) => {
      const w = ws(cwd);
      const stores = readStores(w, scope ?? 'all');
      if (!stores.length) return textResult('记忆库尚未初始化，或所选作用域为空。');
      const hits = searchStores(stores, {
        query,
        kinds: kinds as Kind[] | undefined,
        asOf,
        limit: limit ?? 8,
        includePrivate: includePrivate ?? false,
      });
      if (!hits.length) return textResult('没有命中记忆。可以换关键词，或先 dao_nebula_add 写入。');
      return textResult(
        JSON.stringify(
          hits.map((h) => ({
            ...briefRecord(h.record),
            score: Number(h.score.toFixed(3)),
            snippet: h.snippet,
          })),
          null,
          2,
        ),
      );
    },
  );

  server.registerTool(
    'dao_nebula_get',
    {
      title: 'Get a memory with history',
      description: '按 id 读取一条记忆的全文、来源、去敏摘要和 supersede 演变历史链。',
      inputSchema: z.object({
        id: z.string().min(3),
        cwd: z.string().optional().describe('目标仓库/工作目录（默认 MCP 进程 cwd）；当客户端进程 cwd 不在目标仓库时传入该仓库路径'),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ id, cwd }) => {
      const stores = readStores(ws(cwd), 'all');
      const found = findRecordInStores(stores, id);
      if (!found) return textResult(`未找到记忆 ${id}`, true);
      const history = historyRecords(found.store, id).map(briefRecord);
      return textResult(JSON.stringify({ store: found.store.name, record: found.record, history }, null, 2));
    },
  );

  server.registerTool(
    'dao_nebula_history',
    {
      title: 'Memory supersede history',
      description: '查看某条记忆的完整 supersede 演变链（旧结论 → 新结论）。',
      inputSchema: z.object({
        id: z.string().min(3),
        cwd: z.string().optional().describe('目标仓库/工作目录（默认 MCP 进程 cwd）；当客户端进程 cwd 不在目标仓库时传入该仓库路径'),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ id, cwd }) => {
      const stores = readStores(ws(cwd), 'all');
      const found = findRecordInStores(stores, id);
      if (!found) return textResult(`未找到记忆 ${id}`, true);
      const chain = historyRecords(found.store, id);
      return textResult(
        JSON.stringify(
          chain.map((r) => ({ ...briefRecord(r), supersedes: r.supersedes, superseded_by: r.superseded_by, body: r.body })),
          null,
          2,
        ),
      );
    },
  );

  server.registerTool(
    'dao_nebula_add',
    {
      title: 'Add a memory',
      description:
        '写入一条长期记忆（决策/约束/坑/偏好/流程等）。所有字段写入前自动去敏（token/密码/私钥会被替换为占位符）；低置信度（confidence<0.6）会进入待审核。仅记录对未来有用的结论与依据，不要把整段日志塞进来。',
      inputSchema: z.object({
        text: z.string().min(1).describe('结论与依据（Markdown）'),
        kind: z.enum(KINDS).optional(),
        title: z.string().max(160).optional(),
        tags: z.array(z.string()).optional(),
        importance: z.number().int().min(1).max(5).optional(),
        confidence: z.number().min(0).max(1).optional(),
        pinned: z.boolean().optional(),
        source: z.string().optional().describe('来源，如 session:ses_xxx / commit:abc / url:...'),
        sensitivity: z.enum(SENSITIVITIES).optional(),
        scope: z.enum(['project', 'global']).optional().describe('默认 project（项目仓库 .dao-nebula/）'),
        expires_at: z.string().optional(),
        cwd: z.string().optional().describe('目标仓库/工作目录（默认 MCP 进程 cwd）；当客户端进程 cwd 不在目标仓库时传入该仓库路径'),
      }),
    },
    async (args) => {
      const w = ws(args.cwd);
      const store = writeStore(w, args.scope === 'global' ? 'global' : 'project');
      const confidence = args.confidence ?? 0.8;
      const status = confidence < 0.6 ? 'pending_review' : 'active';
      try {
        const rec = addRecord(
          store,
          {
            body: args.text,
            title: args.title,
            kind: args.kind,
            tags: args.tags,
            importance: args.importance,
            confidence,
            pinned: args.pinned,
            sensitivity: args.sensitivity,
            status,
            source: parseSource(args.source) ?? { type: 'agent', ref: 'mcp' },
            expires_at: args.expires_at ?? null,
          },
          { actor: 'mcp' },
        );
        const note = rec.redaction.redacted
          ? `已自动去敏：${Object.entries(rec.redaction.findings).map(([k, v]) => `${k}×${v}`).join(', ')}`
          : '无需去敏';
        return textResult(
          JSON.stringify(
            {
              ok: true,
              id: rec.id,
              status: rec.status,
              kind: rec.kind,
              title: rec.title,
              redacted: rec.redaction.redacted,
              note,
              hint: status === 'pending_review' ? '置信度较低，已进入待审核，用 dn review 或管理页处理。' : undefined,
            },
            null,
            2,
          ),
        );
      } catch (err) {
        return textResult(`写入失败：${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
  );

  server.registerTool(
    'dao_nebula_supersede',
    {
      title: 'Supersede a memory',
      description:
        '当旧结论过时或与新事实冲突时使用：创建新记忆并让旧记忆失效（保留历史链，不物理覆盖）。不要用 dao_nebula_add 重复记录冲突结论。',
      inputSchema: z.object({
        id: z.string().min(3).describe('被取代的旧记忆 id'),
        text: z.string().min(1).describe('新的结论与依据（Markdown）'),
        reason: z.string().min(1).describe('为什么取代（如：接口已变更/旧方案有安全问题）'),
        kind: z.enum(KINDS).optional(),
        title: z.string().max(160).optional(),
        tags: z.array(z.string()).optional(),
        importance: z.number().int().min(1).max(5).optional(),
        confidence: z.number().min(0).max(1).optional(),
        source: z.string().optional(),
        cwd: z.string().optional().describe('目标仓库/工作目录（默认 MCP 进程 cwd）；当客户端进程 cwd 不在目标仓库时传入该仓库路径'),
      }),
    },
    async (args) => {
      const w = ws(args.cwd);
      const stores = readStores(w, 'all');
      const found = findRecordInStores(stores, args.id);
      if (!found) return textResult(`未找到记忆 ${args.id}`, true);
      try {
        const res = supersedeRecord(
          found.store,
          args.id,
          {
            body: args.text,
            title: args.title,
            kind: args.kind,
            tags: args.tags,
            importance: args.importance,
            confidence: args.confidence ?? 0.8,
            source: parseSource(args.source) ?? { type: 'agent', ref: 'mcp' },
          },
          { actor: 'mcp', reason: args.reason },
        );
        return textResult(
          JSON.stringify(
            {
              ok: true,
              old: res.old.id,
              new: res.next.id,
              status: res.next.status,
              title: res.next.title,
              redacted: res.next.redaction.redacted,
            },
            null,
            2,
          ),
        );
      } catch (err) {
        return textResult(`操作失败：${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
  );

  server.registerTool(
    'dao_nebula_handoff',
    {
      title: 'Write session handoff',
      description:
        '在会话收尾或需要留下交接上下文时写入摘要（≤30 行：目标 / 已完成 / 下一步 / 坑），供之后按需加载；不是必须调用的步骤。',
      inputSchema: z.object({
        text: z.string().min(1),
        title: z.string().max(160).optional(),
        tags: z.array(z.string()).optional(),
        source: z.string().optional(),
        scope: z.enum(['project', 'global']).optional(),
        cwd: z.string().optional().describe('目标仓库/工作目录（默认 MCP 进程 cwd）；当客户端进程 cwd 不在目标仓库时传入该仓库路径'),
      }),
    },
    async (args) => {
      const w = ws(args.cwd);
      const store = writeStore(w, args.scope === 'global' ? 'global' : 'project');
      const now = new Date();
      const label = now.toISOString().slice(0, 16).replace('T', ' ');
      const rec = addRecord(
        store,
        {
          kind: 'handoff',
          title: args.title ?? `会话交接 · ${label}`,
          body: args.text,
          tags: args.tags?.length ? args.tags : ['handoff'],
          importance: 4,
          confidence: 0.85,
          source: parseSource(args.source) ?? { type: 'session', ref: `mcp-${now.getTime()}` },
        },
        { actor: 'mcp' },
      );
      return textResult(
        JSON.stringify(
          { ok: true, id: rec.id, title: rec.title, redacted: rec.redaction.redacted, scope: rec.scope },
          null,
          2,
        ),
      );
    },
  );

  server.registerTool(
    'dao_nebula_consolidate',
    {
      title: 'Run memory consolidation',
      description:
        '在需要整理记忆时运行整合：过期归档、收件箱总结、启发式去重、LLM 提案（如已配置）、刷新画像与索引。LLM 与低置信结果进入待审核，不会静默覆盖；闲时定时任务也会运行同样逻辑。',
      inputSchema: z.object({
        ifIdle: z.boolean().optional().describe('仅当距上次记忆活动超过阈值时执行'),
        useLlm: z.boolean().optional().describe('设为 false 则只做结构化/启发式整理'),
        scope: scopeSchema.optional(),
        cwd: z.string().optional().describe('目标仓库/工作目录（默认 MCP 进程 cwd）；当客户端进程 cwd 不在目标仓库时传入该仓库路径'),
      }),
    },
    async ({ ifIdle, useLlm, scope, cwd }) => {
      const w = ws(cwd);
      const stores = readStores(w, scope ?? 'all');
      if (!stores.length) return textResult('记忆库尚未初始化。', true);
      const report = await consolidate(w, { stores, ifIdle: Boolean(ifIdle), useLlm: useLlm !== false, actor: 'mcp' });
      return textResult(JSON.stringify(report, null, 2));
    },
  );

  server.registerResource(
    'profile',
    'dao-nebula://profile',
    {
      title: 'Memory profiles',
      description: '项目与全局记忆画像（自动生成的派生视图）',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: profileText() }],
    }),
  );

  server.registerResource(
    'recent-handoff',
    'dao-nebula://recent-handoff',
    {
      title: 'Recent session handoff',
      description: '最近一条生效的会话交接',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/markdown', text: latestHandoffText() }],
    }),
  );

  server.registerResource(
    'config',
    'dao-nebula://config',
    {
      title: 'Memory system status',
      description: '当前作用域、记忆库路径与 LLM 是否配置（不含任何密钥）',
      mimeType: 'application/json',
    },
    async (uri) => {
      const w = ws();
      const llm = llmConfigFromEnv();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                cwd: w.cwd,
                repoRoot: w.repoRoot,
                projectDir: w.projectDir,
                globalDir: w.globalDir,
                projectInitialized: w.projectStore.exists,
                globalInitialized: w.globalStore.exists,
                config: w.config,
                llm: { configured: Boolean(llm), model: llm?.model ?? null },
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  return server;
}

serveStdio(() => createServer(), {
  onerror: (err) => {
    process.stderr.write(`[nebula-mcp] ${err.message}\n`);
  },
});
