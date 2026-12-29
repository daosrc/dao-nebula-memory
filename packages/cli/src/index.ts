#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addRecord,
  applyProposal,
  approveRecord,
  archiveRecord,
  buildStartupContext,
  captureSession,
  consolidate,
  ensureGlobal,
  ensureProject,
  estimateTokens,
  exportBundle,
  findProposalInStores,
  findRecordInStores,
  historyRecords,
  importBundle,
  describeLlmConfig,
  openWorkspace,
  readConfig,
  readRegistry,
  readStores,
  recallFromWorkspace,
  redactText,
  refreshIndex,
  rejectProposal,
  rejectRecord,
  searchStores,
  setPinned,
  storeFor,
  supersedeRecord,
  updateProfile,
  writeConfig,
  writeStore,
  type MemoryRecord,
  type Store,
} from '@dao-nebula/core';
import { bool, intFlag, parseArgs, str, type ParsedArgs } from './args.js';
import { installOpencodePlugin, opencodePluginStatus, uninstallOpencodePlugin } from './plugin.js';
import { installScheduler, schedulerStatus, uninstallScheduler } from './scheduler.js';

const VERSION = '0.1.0';

const HELP = `dn — Dao Nebula Memory CLI (v${VERSION})
独立、文件优先、可迁移的 agent 长期记忆系统。

用法: dn <command> [args] [flags]

核心命令:
  init [--global]                         手动预创建记忆库（可选；首次写入会自动初始化）
  add <text...> [flags]                   写入一条记忆（自动去敏）
      --kind fact|preference|decision|constraint|pitfall|procedure|handoff|episode|note
      --title T --tags a,b --importance 1-5 --confidence 0-1 --pinned
      --scope project|global --source session:<id> --sensitivity internal|public|private
      --expires-at ISO
  search <query...> [flags]               混合检索（FTS5 候选 + 子串/时近/重要度打分）
      --kind k1,k2 --as-of ISO --limit 8 --include-private --scope all|project|global
  get <id> [--json]                       查看记忆全文
  history <id> [--json]                   查看 supersede 链与演变
  supersede <id> <text...> [--reason R]   取代旧记忆（旧条目保留并失效）
  archive <id> [--reason R]               归档
  pin <id> / unpin <id>                   置顶 / 取消置顶
  handoff [text...] [--auto] [--stdin]    写会话交接（--auto 从最近变更自动生成）
  context [--budget 1500] [--scope ..]    生成会话启动上下文包

审核与整合:
  review list [--json]                    待审核的提案与记忆（自动应用后的剩余项）
  review approve <id> / reject <id>       批准 / 拒绝
  consolidate [--if-idle] [--all] [--no-llm] [--manual] [--json]
                                          闲时/手动整合：过期、收件箱、去重、LLM 提案、自动应用、画像、索引
                                          --manual 仅生成本次提案（仍清理重复/失效/过期项），不自动应用
  ingest [text...] [--stdin]              把原始工作记录送入收件箱（自动去敏，等待整合总结）

自动记忆（捕获/召回为纯本地规则，不调用 LLM；自动整理遵循 llmMode）:
  capture [--stdin] [--global] [--json]   从会话 JSON（sessionId / title / messages）捕获显式记忆与会话摘要
  recall <query...> [--budget 240] [--limit 3] [--exclude id,id] [--json]
                                          本地检索少量相关记忆（给客户端按需注入，受 token 预算限制）
  plugin install|uninstall|status [--force] 管理 OpenCode 自动记忆插件（不启动管理页）

迁移与界面:
  export -o <dir>                         导出标准交换包（manifest/records/journal）
  import <dir> [--mode merge|replace]     导入交换包（再次去敏）
  ui [--port 4173] [--no-open] [--global] 启动管理页并默认打开链接（当前位置有记忆看当前项目，否则默认全局；可切换任意已登记项目）
  mcp-config [--v1] [--quiet]             打印 MCP 配置片段（默认 OpenCode V2 的 mcp.servers 形状）
  scheduler install|uninstall|status      闲时自动整合的 launchd 定时任务
  config [set <key> <value>]              查看/设置 idleMinutes、llmMode(agent|env)、autoApply(true|false) 等配置（env 模式的 Base URL/模型/API Key 在管理页设置表单填写并确认）
  status [--json]                         统计与运行状态
  redact check [text...] [--stdin]        检查文本中的敏感信息（仅显示类型与数量）
  profile [--scope all|project|global]    查看记忆画像（profile.md 派生视图）

全局 flags: --json, --global, --quiet, --help, --version
`;

function out(s = ''): void {
  process.stdout.write(s + '\n');
}

function fail(msg: string, code = 1): never {
  process.stderr.write(`错误: ${msg}\n`);
  process.exit(code);
}

async function readStdinIfPiped(force = false): Promise<string> {
  if (!force && process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString('utf8');
}

function selectorOf(flags: ParsedArgs['flags']): 'all' | 'project' | 'global' {
  const s = str(flags, 'scope');
  if (s === 'project' || s === 'global') return s;
  if (bool(flags, 'global')) return 'global';
  return 'all';
}

function parseSource(raw: string | undefined): { type: string; ref?: string } | undefined {
  if (!raw) return undefined;
  if (/^https?:\/\//i.test(raw)) return { type: 'url', ref: raw };
  const idx = raw.indexOf(':');
  if (idx > 0) return { type: raw.slice(0, idx), ref: raw.slice(idx + 1) };
  return { type: raw };
}

function parseTags(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

function printRecord(rec: MemoryRecord, opts: { withBody?: boolean; withHistory?: boolean } = {}): void {
  const stars = '★'.repeat(rec.importance) + '☆'.repeat(5 - rec.importance);
  out(`${rec.id}  [${rec.kind}] ${rec.status}${rec.pinned ? ' 📌' : ''}  ${stars}  ${rec.created_at.slice(0, 19).replace('T', ' ')}`);
  out(`标题: ${rec.title}`);
  if (rec.tags.length) out(`标签: ${rec.tags.map((t) => `#${t}`).join(' ')}`);
  if (rec.scope) out(`作用域: ${rec.scope}`);
  out(`置信度: ${rec.confidence}  重要度: ${rec.importance}  敏感级: ${rec.sensitivity}`);
  out(`来源: ${rec.source.type}${rec.source.ref ? `:${rec.source.ref}` : ''}`);
  if (rec.redaction.redacted) {
    out(`已去敏: ${Object.entries(rec.redaction.findings).map(([k, v]) => `${k}×${v}`).join(', ')}`);
  }
  if (rec.expires_at) out(`过期: ${rec.expires_at}`);
  if (rec.valid_to) out(`失效: ${rec.valid_to}`);
  if (rec.supersedes.length) out(`取代: ${rec.supersedes.join(', ')}`);
  if (rec.superseded_by) out(`被取代: ${rec.superseded_by}`);
  if (opts.withBody !== false) {
    out('---');
    out(rec.body);
  }
  if (opts.withHistory) {
    out('');
    out('（历史链请用 dn history <id>）');
  }
}

function findStoreOfRecord(stores: Store[], id: string): { store: Store; record: MemoryRecord } {
  const found = findRecordInStores(stores, id);
  if (!found) fail(`未找到记忆 ${id}`);
  return found;
}

function normalizeKind(kind: string | undefined): string | undefined {
  if (!kind) return undefined;
  const k = kind.toLowerCase();
  return k;
}

async function cmdAdd(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): Promise<void> {
  const flags = args.flags;
  let text = args.positionals.slice(1).join(' ').trim();
  if (!text) text = (await readStdinIfPiped(bool(flags, 'stdin'))).trim();
  if (!text) fail('缺少记忆文本。用法: dn add "结论..." --kind fact');
  const scopeFlag = str(flags, 'scope');
  const store = writeStore(ws, scopeFlag === 'global' || bool(flags, 'global') ? 'global' : 'project');
  const rec = addRecord(
    store,
    {
      title: str(flags, 'title'),
      body: text,
      kind: normalizeKind(str(flags, 'kind')) as MemoryRecord['kind'] | undefined,
      tags: parseTags(str(flags, 'tags')),
      importance: intFlag(flags, 'importance'),
      confidence: intFlag(flags, 'confidence') ?? (str(flags, 'confidence') ? Number(str(flags, 'confidence')) : undefined),
      pinned: bool(flags, 'pinned'),
      sensitivity: str(flags, 'sensitivity') as MemoryRecord['sensitivity'] | undefined,
      source: parseSource(str(flags, 'source')) ?? { type: 'human', ref: 'cli' },
      expires_at: str(flags, 'expires-at') ?? null,
    },
    { actor: 'cli' },
  );
  if (bool(flags, 'json')) {
    out(JSON.stringify(rec, null, 2));
    return;
  }
  out(`已写入 ${rec.id}`);
  printRecord(rec, { withBody: false });
}

function cmdSearch(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  const flags = args.flags;
  const query = args.positionals.slice(1).join(' ').trim();
  if (!query) fail('缺少检索词。用法: dn search "关键词"');
  const stores = readStores(ws, selectorOf(flags));
  if (!stores.length) {
    if (bool(flags, 'json')) {
      out('[]');
      return;
    }
    out('没有命中记忆。当前还没有记忆库；首次写入（对话里说“记住：…”或运行 dn add）时会自动创建。');
    return;
  }
  const kinds = parseTags(str(flags, 'kind')) as MemoryRecord['kind'][] | undefined;
  const hits = searchStores(stores, {
    query,
    kinds: kinds?.length ? kinds : undefined,
    asOf: str(flags, 'as-of'),
    limit: intFlag(flags, 'limit') ?? 8,
    includePrivate: bool(flags, 'include-private'),
  });
  if (bool(flags, 'json')) {
    out(JSON.stringify(hits, null, 2));
    return;
  }
  if (!hits.length) {
    out('没有命中记忆。');
    return;
  }
  for (const h of hits) {
    const r = h.record;
    out(`${h.score.toFixed(3)}  ${r.id}  [${r.kind}/${r.status}]  ${r.title}`);
    out(`        ${r.created_at.slice(0, 10)} · ${r.scope} · ${r.tags.map((t) => `#${t}`).join(' ') || '无标签'}`);
    if (h.snippet) out(`        ${h.snippet}`);
  }
}

function cmdGet(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  const id = args.positionals[1];
  if (!id) fail('用法: dn get <id>');
  const { record } = findStoreOfRecord(readStores(ws, 'all'), id);
  if (bool(args.flags, 'json')) out(JSON.stringify(record, null, 2));
  else printRecord(record);
}

function cmdHistory(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  const id = args.positionals[1];
  if (!id) fail('用法: dn history <id>');
  const { store } = findStoreOfRecord(readStores(ws, 'all'), id);
  const chain = historyRecords(store, id);
  if (bool(args.flags, 'json')) {
    out(JSON.stringify(chain, null, 2));
    return;
  }
  for (const r of chain) {
    out(`── ${r.created_at.slice(0, 19).replace('T', ' ')} · ${r.id} · [${r.kind}/${r.status}]`);
    out(`   ${r.title}`);
    if (r.superseded_by) out(`   → 被 ${r.superseded_by} 取代（${r.valid_to ?? ''}）`);
    if (r.supersedes.length) out(`   ← 取代了 ${r.supersedes.join(', ')}`);
  }
}

function cmdSupersede(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  const flags = args.flags;
  const oldId = args.positionals[1];
  if (!oldId) fail('用法: dn supersede <id> "新结论..." --reason "为什么"');
  const text = args.positionals.slice(2).join(' ').trim();
  if (!text) fail('缺少新结论文本');
  const { store } = findStoreOfRecord(readStores(ws, 'all'), oldId);
  const res = supersedeRecord(
    store,
    oldId,
    {
      title: str(flags, 'title'),
      body: text,
      kind: normalizeKind(str(flags, 'kind')) as MemoryRecord['kind'] | undefined,
      tags: parseTags(str(flags, 'tags')),
      importance: intFlag(flags, 'importance'),
      confidence: intFlag(flags, 'confidence'),
      source: parseSource(str(flags, 'source')) ?? { type: 'human', ref: 'cli' },
    },
    { actor: 'cli', reason: str(flags, 'reason') ?? '' },
  );
  if (bool(flags, 'json')) {
    out(JSON.stringify(res, null, 2));
    return;
  }
  out(`已用 ${res.next.id} 取代 ${res.old.id}`);
  printRecord(res.next, { withBody: false });
}

function cmdReview(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  const sub = args.positionals[1] ?? 'list';
  const stores = readStores(ws, 'all');
  if (sub === 'list') {
    const items: unknown[] = [];
    for (const s of stores) {
      for (const p of s.listProposals()) {
        items.push({
          id: p.id,
          store: s.name,
          kind: 'proposal',
          type: p.type,
          reason: p.reason,
          origin: p.origin,
          confidence: p.confidence,
          created_at: p.created_at,
          payload: p.payload,
        });
      }
      for (const r of s.listRecords()) {
        if (r.status === 'pending_review') {
          items.push({ id: r.id, store: s.name, kind: 'record', type: r.kind, reason: `待审核记录：${r.title}`, created_at: r.created_at, record: r });
        }
      }
    }
    if (bool(args.flags, 'json')) {
      out(JSON.stringify(items, null, 2));
      return;
    }
    if (!items.length) {
      out('没有待审核项目。');
      return;
    }
    for (const it of items as { id: string; store: string; kind: string; type: string; reason: string; created_at: string; confidence?: number }[]) {
      const conf = typeof it.confidence === 'number' ? `  置信度 ${it.confidence.toFixed(2)}` : '';
      out(`${it.id}  [${it.kind}/${it.type}]  ${it.store}  ${it.created_at.slice(0, 19).replace('T', ' ')}${conf}`);
      out(`   ${it.reason}`);
    }
    out('\n批准: dn review approve <id>    拒绝: dn review reject <id>');
    out('提示：整合会自动应用高置信度、低风险提案；置顶/私密/最高重要度/低置信度项及低置信写入保留人工确认。');
    return;
  }
  if (sub !== 'approve' && sub !== 'reject') fail('用法: dn review list|approve|reject [id]');
  const id = args.positionals[2];
  if (!id) fail('缺少 id');
  const reason = str(args.flags, 'reason') ?? '';
  const prop = findProposalInStores(stores, id);
  if (prop) {
    if (sub === 'approve') {
      const res = applyProposal(prop.store, id, { actor: 'cli' });
      out(`已应用提案 ${id}（${res.proposal.type}）：变更 ${res.applied.length} 条${res.created.length ? `，新建 ${res.created.join(', ')}` : ''}`);
    } else {
      rejectProposal(prop.store, id, { actor: 'cli', reason });
      out(`已拒绝提案 ${id}`);
    }
    return;
  }
  const found = findRecordInStores(stores, id);
  if (!found) fail(`未找到提案或记录 ${id}`);
  if (sub === 'approve') {
    const rec = approveRecord(found.store, id, { actor: 'cli' });
    out(`已通过记忆 ${rec.id}`);
  } else {
    rejectRecord(found.store, id, { actor: 'cli', reason });
    out(`已拒绝并移除记忆 ${id}`);
  }
}

async function cmdHandoff(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): Promise<void> {
  const flags = args.flags;
  const store = writeStore(ws, bool(flags, 'global') ? 'global' : 'project');
  const auto = bool(flags, 'auto');
  let body = args.positionals.slice(1).join(' ').trim();
  if (!body && !auto) body = (await readStdinIfPiped(bool(flags, 'stdin'))).trim();
  const now = new Date();
  const dateLabel = now.toISOString().slice(0, 16).replace('T', ' ');
  if (!body && auto) {
    const recs = store.listRecords();
    const lastHandoff = recs
      .filter((r) => r.kind === 'handoff' && r.status === 'active')
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
    const cutoff = lastHandoff?.created_at ?? '';
    const changed = recs
      .filter((r) => (cutoff ? r.updated_at > cutoff : true) && r.kind !== 'handoff')
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))
      .slice(0, 15);
    const pendingRecs = recs.filter((r) => r.status === 'pending_review');
    const proposals = store.listProposals();
    const lines: string[] = [];
    lines.push('## 自动交接摘要');
    lines.push(`- 生成时间：${now.toISOString()}`);
    lines.push(`- 统计范围：${cutoff ? `自上次交接 ${cutoff} 以来的变更` : '全部记忆'}`);
    lines.push(`- 待审核：${pendingRecs.length} 条记忆，${proposals.length} 个提案`);
    lines.push('', '### 最近变更');
    if (!changed.length) lines.push('- 无新增或更新');
    for (const r of changed) {
      lines.push(`- [${r.kind}/${r.status}] ${r.title} (\`${r.id}\`)${r.pinned ? ' 📌' : ''}`);
    }
    lines.push('', '### 下一步建议');
    lines.push('- 需要时可先用 `dn search` / `dao_nebula_search` 检索相关决策与约束，再继续未完成任务');
    if (pendingRecs.length || proposals.length) lines.push('- 运行 `dn review list` 处理待审核条目');
    body = lines.join('\n');
  }
  if (!body) fail('用法: dn handoff "交接内容" 或 dn handoff --auto');
  const rec = addRecord(
    store,
    {
      kind: 'handoff',
      title: str(flags, 'title') ?? `会话交接 · ${dateLabel}`,
      body,
      tags: parseTags(str(flags, 'tags')) ?? ['handoff'],
      importance: intFlag(flags, 'importance') ?? 4,
      confidence: 0.85,
      source: parseSource(str(flags, 'source')) ?? { type: 'session', ref: `handoff-${now.getTime()}` },
    },
    { actor: 'cli' },
  );
  updateProfile(store);
  if (bool(flags, 'json')) out(JSON.stringify(rec, null, 2));
  else out(`已写入交接 ${rec.id}：${rec.title}`);
}

function cmdContext(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  const flags = args.flags;
  const stores = readStores(ws, selectorOf(flags));
  const budget = intFlag(flags, 'budget') ?? 1500;
  const text = buildStartupContext(ws, { budget, stores });
  if (bool(flags, 'json')) {
    out(JSON.stringify({ budget, tokens: estimateTokens(text), text }, null, 2));
    return;
  }
  out(text);
}

function collectAllStores(ws: ReturnType<typeof openWorkspace>): Store[] {
  const map = new Map<string, Store>();
  const add = (s: Store): void => {
    if (s.exists) map.set(s.dir, s);
  };
  for (const entry of readRegistry()) {
    const dir = path.join(entry.path, '.dao-nebula');
    add(storeFor(dir, 'project'));
  }
  add(ws.projectStore);
  add(ws.globalStore);
  return [...map.values()];
}

async function cmdConsolidate(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): Promise<void> {
  const flags = args.flags;
  const stores = bool(flags, 'all') ? collectAllStores(ws) : readStores(ws, selectorOf(flags));
  for (const s of stores) {
    refreshIndex(s);
    updateProfile(s);
  }
  const report = await consolidate(ws, {
    stores,
    ifIdle: bool(flags, 'if-idle'),
    useLlm: !bool(flags, 'no-llm'),
    autoApply: bool(flags, 'manual') ? false : undefined,
    actor: 'consolidate',
    idleMinutes: intFlag(flags, 'idle-minutes'),
  });
  if (bool(flags, 'json')) {
    out(JSON.stringify(report, null, 2));
    return;
  }
  if (bool(flags, 'quiet')) {
    if (report.errors.length) for (const e of report.errors) process.stderr.write(`${e}\n`);
    return;
  }
  out(
    `整合完成 ${report.at}${
      report.llmUsed
        ? `（LLM 已启用 · ${report.llmSource === 'agent' ? '自动读取 Agent 模型' : '手动环境变量'}${report.llmModel ? ` · ${report.llmModel}` : ''}）`
        : `（仅结构化/启发式，未配置 LLM${report.llmReason ? `：${report.llmReason}` : ''}）`
    }`,
  );
  if (!report.stores.length) out('（当前还没有记忆库；首次写入时会自动创建，无需手动初始化）');
  for (const s of report.stores) {
    if (!s.ran) {
      out(`- ${s.name}: 跳过（${s.skippedReason ?? '未运行'}）`);
      continue;
    }
    const parts = [
      `过期归档 ${s.expired.length}`,
      `收件箱 ${s.inboxProcessed}`,
      `新提案 ${s.proposed.length}`,
      `自动应用 ${s.autoApplied.length}`,
      `自动清理 ${s.autoRejected.length}`,
      `待审核 ${s.pendingProposals}`,
      `画像${s.profileUpdated ? '已更新' : '无变化'}`,
    ];
    out(`- ${s.name}: ${parts.join(' · ')}`);
    const resolved = new Set([...s.autoApplied, ...s.autoRejected]);
    for (const id of s.autoApplied) out(`    ✓ 自动应用 ${id}`);
    for (const id of s.autoRejected) out(`    ✕ 自动清理 ${id}`);
    for (const id of s.proposed) {
      if (!resolved.has(id)) out(`    → 新提案/待审 ${id}`);
    }
  }
  for (const e of report.errors) out(`  ! ${e}`);
}

async function cmdIngest(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): Promise<void> {
  const flags = args.flags;
  let text = args.positionals.slice(1).join(' ').trim();
  if (!text) text = (await readStdinIfPiped(bool(flags, 'stdin'))).trim();
  if (!text) fail('缺少收件箱内容');
  const store = writeStore(ws, bool(flags, 'global') ? 'global' : 'project');
  const redacted = redactText(text);
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 8)}.json`;
  fs.mkdirSync(store.inboxDir, { recursive: true });
  // 先脱敏再落盘，并保留去敏计数供整合时写入审计信息（原文不落盘）
  fs.writeFileSync(
    path.join(store.inboxDir, name),
    JSON.stringify({ text: redacted.text, findings: redacted.findings, created_at: new Date().toISOString() }, null, 2) + '\n',
    'utf8',
  );
  store.touch();
  out(`已写入收件箱 ${path.join(store.inboxDir, name)}${redacted.redacted ? `（已去敏：${Object.keys(redacted.findings).join(', ')}）` : ''}`);
}

async function cmdCapture(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): Promise<void> {
  const flags = args.flags;
  let raw = '';
  if (bool(flags, 'stdin')) raw = (await readStdinIfPiped(true)).trim();
  if (!raw) raw = (await readStdinIfPiped(false)).trim();
  if (!raw) raw = args.positionals.slice(1).join(' ').trim();
  if (!raw) fail('缺少会话 JSON。用法: dn capture --stdin < session.json（{sessionId,title,messages:[{role,text}]}）');
  let data: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
    data = parsed as Record<string, unknown>;
  } catch {
    fail('capture 输入需为 JSON：{sessionId,title,messages:[{role:"user"|"assistant",text}]}');
  }
  if (!Array.isArray(data.messages)) fail('capture 输入缺少 messages 数组');
  const messages = (data.messages as unknown[])
    .slice(-100)
    .map((m) => (m && typeof m === 'object' ? (m as Record<string, unknown>) : null))
    .filter((m): m is Record<string, unknown> => Boolean(m))
    .map((m) => ({ role: m.role === 'user' ? ('user' as const) : ('assistant' as const), text: typeof m.text === 'string' ? m.text : '' }))
    .filter((m) => m.text.trim().length > 0);
  const sessionId =
    typeof data.sessionId === 'string' && data.sessionId.trim() ? data.sessionId.trim() : `cli-${Date.now()}`;
  const report = captureSession(
    ws,
    { sessionId, title: typeof data.title === 'string' ? data.title : undefined, messages },
    { scope: bool(flags, 'global') ? 'global' : 'project', actor: 'auto' },
  );
  if (bool(flags, 'json')) {
    out(JSON.stringify(report, null, 2));
    return;
  }
  out(`记忆库: ${report.store}`);
  out(`显式记忆: 新增 ${report.added.length} 条${report.added.length ? `（${report.added.join(', ')}）` : ''} · 跳过重复 ${report.duplicates}`);
  if (report.digest.action === 'skipped') out('会话摘要: 内容不足，跳过');
  else out(`会话摘要: ${report.digest.action}${report.digest.id ? `（${report.digest.id}）` : ''}`);
  if (report.redacted) out(`已去敏: ${report.redacted} 条`);
}

async function cmdRecall(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): Promise<void> {
  const flags = args.flags;
  let query = args.positionals.slice(1).join(' ').trim();
  if (!query) query = (await readStdinIfPiped(false)).trim();
  const exclude = (str(flags, 'exclude') ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const res = recallFromWorkspace(ws, {
    query,
    budget: intFlag(flags, 'budget') ?? 240,
    limit: intFlag(flags, 'limit') ?? 3,
    exclude,
    selector: selectorOf(flags),
  });
  if (bool(flags, 'json')) {
    out(JSON.stringify(res, null, 2));
    return;
  }
  if (res.text) out(res.text);
  else out('没有相关记忆。');
}

function cmdPlugin(args: ParsedArgs): void {
  const sub = args.positionals[1] ?? 'status';
  const cliEntry = fileURLToPath(import.meta.url);
  if (sub === 'status') {
    const st = opencodePluginStatus(cliEntry);
    if (bool(args.flags, 'json')) {
      out(JSON.stringify(st, null, 2));
      return;
    }
    out(`OpenCode 自动记忆插件: ${st.linked && st.configEntry ? '已安装' : st.linked ? '部分安装（配置未登记）' : '未安装'}`);
    out(`  插件源码: ${st.pluginSource}`);
    out(`  插件链接: ${st.linked ? `✓ ${st.linkTarget ?? ''}` : '未链接'}`);
    out(`  配置文件: ${st.configEntry ? '✓' : '未登记'} ${st.configFile}`);
    out(`  运行时配置: ${st.runtimeReady ? '✓' : '未就绪'} ${st.runtimeConfig}`);
    out('  管理页: 不自动启动（仅执行 dn ui 时临时启动）');
    return;
  }
  if (sub === 'install') {
    const messages = installOpencodePlugin(cliEntry, { force: bool(args.flags, 'force') });
    for (const m of messages) out(`✓ ${m}`);
    const globalStore = ensureGlobal(openWorkspace());
    out(`✓ 全局记忆库已就绪：${globalStore.dir}`);
    return;
  }
  if (sub === 'uninstall') {
    const messages = uninstallOpencodePlugin(cliEntry);
    for (const m of messages) out(`✓ ${m}`);
    return;
  }
  fail('用法: dn plugin install|uninstall|status [--force]');
}

function cmdProfile(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  const stores = readStores(ws, selectorOf(args.flags));
  if (!stores.length) {
    if (bool(args.flags, 'json')) {
      out('[]');
      return;
    }
    out('（当前还没有记忆库；首次写入时会自动创建，无需手动初始化）');
    return;
  }
  if (bool(args.flags, 'json')) {
    out(JSON.stringify(stores.map((s) => ({ name: s.name, dir: s.dir, profile: s.readProfile() })), null, 2));
    return;
  }
  for (const s of stores) {
    out(s.readProfile().trim() || `（${s.name} 暂无画像，运行 dn consolidate 生成）`);
    out('');
  }
}

function cmdRedact(args: ParsedArgs): Promise<void> {
  return (async () => {
    const flags = args.flags;
    let text = args.positionals.slice(2).join(' ').trim();
    if (!text) text = (await readStdinIfPiped(bool(flags, 'stdin'))).trim();
    if (!text) fail('用法: dn redact check "文本" 或 ... | dn redact check --stdin');
    const res = redactText(text);
    out(JSON.stringify({ redacted: res.redacted, findings: res.findings, preview: res.text.slice(0, 300) }, null, 2));
  })();
}

function cmdStatus(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  const stores = readStores(ws, 'all');
  const llm = describeLlmConfig();
  const summary = stores.map((s) => {
    const recs = s.listRecords();
    const byStatus: Record<string, number> = {};
    const byKind: Record<string, number> = {};
    for (const r of recs) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
      byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
    }
    return {
      name: s.name,
      dir: s.dir,
      scope: s.scopeDefault,
      records: recs.length,
      byStatus,
      byKind,
      pendingProposals: s.listProposals().length,
      lastActivity: s.lastActivity() ? new Date(s.lastActivity()).toISOString() : null,
      profile: s.profileFile,
    };
  });
  const data = {
    version: VERSION,
    cwd: ws.cwd,
    repoRoot: ws.repoRoot,
    config: ws.config,
    llm,
    llmConfigured: llm.configured,
    llmModel: llm.model ?? null,
    scheduler: schedulerStatus(),
    stores: summary,
    initialized: {
      project: ws.projectStore.exists,
      global: ws.globalStore.exists,
    },
  };
  if (bool(args.flags, 'json')) {
    out(JSON.stringify(data, null, 2));
    return;
  }
  out(`Dao Nebula Memory v${VERSION}`);
  out(`仓库: ${ws.repoRoot}${ws.isRepo ? '' : '（非 git 仓库）'}`);
  out(
    `LLM 整合: ${
      llm.configured
        ? `已配置（${llm.mode === 'agent' ? '自动读取当前 Agent 模型' : '手动环境变量'}${
            llm.providerName ? ` · ${llm.providerName}` : ''
          }${llm.model ? ` · ${llm.model}` : ''}${llm.baseUrl ? ` · ${llm.baseUrl}` : ''}）`
        : `未配置（${llm.mode === 'agent' ? '自动获取 Agent 模型' : '手动环境变量'}${llm.reason ? `：${llm.reason}` : ''}；使用结构化/启发式整理）`
    }`,
  );
  out(`整合自动处理: ${ws.config.autoApply ? '开启（自动应用安全提案并清理重复/失效/过期项）' : '关闭（提案需人工批准，仍清理重复/失效/过期项）'}`);
  out(`项目库: ${ws.projectDir} ${ws.projectStore.exists ? '✓' : '未创建（首次写入时自动创建）'}`);
  out(`全局库: ${ws.globalDir} ${ws.globalStore.exists ? '✓' : '未创建（首次写入时自动创建）'}`);
  for (const s of summary) {
    out(`\n[${s.name}] ${s.dir}`);
    out(`  记录 ${s.records} 条  · 待审核提案 ${s.pendingProposals}`);
    out(`  状态: ${Object.entries(s.byStatus).map(([k, v]) => `${k}=${v}`).join(' ') || '空'}`);
    out(`  类型: ${Object.entries(s.byKind).map(([k, v]) => `${k}=${v}`).join(' ') || '空'}`);
    out(`  最近活动: ${s.lastActivity ?? '无'}`);
  }
  out(`\n闲时任务: ${data.scheduler.installed ? (data.scheduler.loaded ? '已安装并加载' : '已写入但未加载') : '未安装'}（dn scheduler install）`);
}

function cmdInit(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  if (bool(args.flags, 'global')) {
    const store = ensureGlobal(ws);
    out(`全局记忆库已初始化：${store.dir}`);
    return;
  }
  const store = ensureProject(ws);
  out(`项目记忆库已初始化：${store.dir}`);
  if (ws.isRepo) out('提示：.dao-nebula/ 下的记录与 journal 可提交到 git 共享（index.sqlite/cache 已在 .dao-nebula/.gitignore 中忽略）。');
}

function cmdExport(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  const dest = str(args.flags, 'out');
  if (!dest) fail('用法: dn export -o <目录>');
  const stores = readStores(ws, selectorOf(args.flags));
  if (!stores.length) fail('没有可导出的记忆库');
  const manifest = exportBundle(stores, path.resolve(dest));
  out(JSON.stringify(manifest, null, 2));
}

function cmdImport(args: ParsedArgs, ws: ReturnType<typeof openWorkspace>): void {
  const dir = args.positionals[1];
  if (!dir) fail('用法: dn import <交换包目录> [--mode merge|replace]');
  const mode = str(args.flags, 'mode') === 'replace' || bool(args.flags, 'replace') ? 'replace' : 'merge';
  const store = writeStore(ws, bool(args.flags, 'global') ? 'global' : 'project');
  const report = importBundle(store, path.resolve(dir), mode);
  out(JSON.stringify({ store: store.dir, mode, ...report }, null, 2));
}

function cmdConfig(args: ParsedArgs): void {
  const sub = args.positionals[1];
  if (!sub) {
    out(JSON.stringify(readConfig(), null, 2));
    return;
  }
  if (sub !== 'set') fail('用法: dn config [set <key> <value>]');
  const keyRaw = args.positionals[2];
  const val = args.positionals[3];
  if (!keyRaw || val === undefined) fail('用法: dn config set idleMinutes 10');
  const key = keyRaw.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
  if (key === 'llmMode') {
    if (val !== 'agent' && val !== 'env') fail('llmMode 只支持 agent（自动读取当前 Agent 模型）或 env（环境变量）');
    out(JSON.stringify(writeConfig({ llmMode: val }), null, 2));
    return;
  }
  if (key === 'autoApply') {
    const v = val.toLowerCase();
    const truthy = ['true', '1', 'on', 'yes'];
    const falsy = ['false', '0', 'off', 'no'];
    if (!truthy.includes(v) && !falsy.includes(v)) fail('autoApply 只支持 true 或 false');
    out(JSON.stringify(writeConfig({ autoApply: truthy.includes(v) }), null, 2));
    return;
  }
  const num = Number(val);
  if (!Number.isFinite(num)) fail('配置值需为数字');
  if (key === 'idleMinutes') {
    out(JSON.stringify(writeConfig({ idleMinutes: Math.max(0, num) }), null, 2));
  } else if (key === 'autoArchiveDays') {
    out(JSON.stringify(writeConfig({ autoArchiveDays: num }), null, 2));
  } else {
    fail(`未知配置项 ${key}（支持 idleMinutes / autoArchiveDays / llmMode / autoApply）`);
  }
}

function cmdMcpConfig(flags: ParsedArgs['flags']): void {
  const mcpEntry = fileURLToPath(new URL('../../mcp/dist/index.js', import.meta.url));
  const command = [process.execPath, '--disable-warning=ExperimentalWarning', mcpEntry];
  // 默认按 OpenCode V2 配置形状输出（mcp.servers.<name> + disabled），与其他 MCP 服务并列共存；
  // --v1 输出旧版 mcp.<name> + enabled 形状。
  const cfg = bool(flags, 'v1')
    ? { mcp: { 'dao-nebula-memory': { type: 'local', command, enabled: true } } }
    : { mcp: { servers: { 'dao-nebula-memory': { type: 'local', command, disabled: false } } } };
  out(JSON.stringify(cfg, null, 2));
  if (!bool(flags, 'quiet')) {
    process.stderr.write(
      '\n默认输出 OpenCode V2 形状（mcp.servers.dao-nebula-memory），把它合并进 opencode.json 的 mcp.servers 即可，不要删除其中已有的其他服务；旧版客户端可加 --v1。重启客户端后可用 dao_nebula_* 工具（与 agentmemory 的 memory_* 工具不重名）。\n',
    );
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const parsed = parseArgs(argv);
  const cmd = parsed.positionals[0];
  const ws = openWorkspace(process.cwd());

  if (!cmd || cmd === 'help' || bool(parsed.flags, 'help') || cmd === '--help') {
    out(HELP);
    return;
  }
  if (cmd === '--version' || cmd === 'version' || bool(parsed.flags, 'version')) {
    out(`dn ${VERSION}`);
    return;
  }

  switch (cmd) {
    case 'init':
      cmdInit(parsed, ws);
      return;
    case 'add':
      await cmdAdd(parsed, ws);
      return;
    case 'search':
      cmdSearch(parsed, ws);
      return;
    case 'get':
      cmdGet(parsed, ws);
      return;
    case 'history':
      cmdHistory(parsed, ws);
      return;
    case 'supersede':
      cmdSupersede(parsed, ws);
      return;
    case 'archive': {
      const id = parsed.positionals[1];
      if (!id) fail('用法: dn archive <id>');
      const { store } = findStoreOfRecord(readStores(ws, 'all'), id);
      const rec = archiveRecord(store, id, { actor: 'cli', reason: str(parsed.flags, 'reason') ?? '' });
      out(JSON.stringify(rec, null, 2));
      return;
    }
    case 'approve': {
      const id = parsed.positionals[1];
      if (!id) fail('用法: dn approve <id>');
      const { store } = findStoreOfRecord(readStores(ws, 'all'), id);
      const rec = approveRecord(store, id, { actor: 'cli' });
      out(JSON.stringify(rec, null, 2));
      return;
    }
    case 'reject': {
      const id = parsed.positionals[1];
      if (!id) fail('用法: dn reject <id>');
      const { store } = findStoreOfRecord(readStores(ws, 'all'), id);
      rejectRecord(store, id, { actor: 'cli', reason: str(parsed.flags, 'reason') ?? '' });
      out(`已拒绝并移除 ${id}`);
      return;
    }
    case 'pin':
    case 'unpin': {
      const id = parsed.positionals[1];
      if (!id) fail(`用法: dn ${cmd} <id>`);
      const { store } = findStoreOfRecord(readStores(ws, 'all'), id);
      const rec = setPinned(store, id, cmd === 'pin', { actor: 'cli' });
      out(JSON.stringify(rec, null, 2));
      return;
    }
    case 'handoff':
      await cmdHandoff(parsed, ws);
      return;
    case 'context':
      cmdContext(parsed, ws);
      return;
    case 'review':
      cmdReview(parsed, ws);
      return;
    case 'consolidate':
      await cmdConsolidate(parsed, ws);
      return;
    case 'ingest':
      await cmdIngest(parsed, ws);
      return;
    case 'capture':
      await cmdCapture(parsed, ws);
      return;
    case 'recall':
      await cmdRecall(parsed, ws);
      return;
    case 'plugin':
      cmdPlugin(parsed);
      return;
    case 'redact':
      if (parsed.positionals[1] !== 'check') fail('用法: dn redact check [text...] [--stdin]');
      await cmdRedact(parsed);
      return;
    case 'profile':
      cmdProfile(parsed, ws);
      return;
    case 'status':
      cmdStatus(parsed, ws);
      return;
    case 'export':
      cmdExport(parsed, ws);
      return;
    case 'import':
      cmdImport(parsed, ws);
      return;
    case 'config':
      cmdConfig(parsed);
      return;
    case 'mcp-config':
      cmdMcpConfig(parsed.flags);
      return;
    case 'ui': {
      const { startWebServer } = await import('@dao-nebula/web');
      const port = intFlag(parsed.flags, 'port') ?? 4173;
      const globalOnly = bool(parsed.flags, 'global');
      const server = await startWebServer({ workspace: ws, port, globalOnly });
      const shouldOpen = !bool(parsed.flags, 'no-open');
      out(`Dao Nebula Memory 管理页: ${server.url}`);
      out(`作用域: 当前项目库 ${ws.projectDir} · 全局库 ${ws.globalDir} · 其他项目可在页面顶部切换`);
      out(shouldOpen ? '已默认在浏览器打开链接（加 --no-open 可禁用）。按 Ctrl+C 停止。' : '按 Ctrl+C 停止。');
      if (shouldOpen) {
        const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
        const args = process.platform === 'win32' ? ['/c', 'start', '', server.url] : [server.url];
        const child = spawn(opener, args, { detached: true, stdio: 'ignore' });
        child.on('error', () => {
          // 浏览器打开失败时仍保留终端里的链接
        });
        child.unref();
      }
      return;
    }
    case 'scheduler': {
      const sub = parsed.positionals[1] ?? 'status';
      if (sub === 'install') {
        const globalStore = ensureGlobal(ws);
        const msgs = installScheduler({
          intervalMinutes: intFlag(parsed.flags, 'interval') ?? 15,
          idleMinutes: intFlag(parsed.flags, 'idle'),
        });
        msgs.push(`全局记忆库已就绪：${globalStore.dir}`);
        for (const m of msgs) out(`✓ ${m}`);
      } else if (sub === 'uninstall') {
        for (const m of uninstallScheduler()) out(`✓ ${m}`);
      } else if (sub === 'status') {
        const st = schedulerStatus();
        out(JSON.stringify(st, null, 2));
      } else {
        fail('用法: dn scheduler install|uninstall|status [--interval 15] [--idle 10]');
      }
      return;
    }
    default:
      fail(`未知命令: ${cmd}\n运行 dn --help 查看用法`);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`错误: ${msg}\n`);
  process.exit(1);
});
