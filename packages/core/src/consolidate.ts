import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chatJson, resolveLlm, type LlmConfig } from './llm.js';
import { addRecord, archiveRecord, supersedeRecord } from './records.js';
import { redactText } from './redact.js';
import { refreshIndex } from './search.js';
import type { Store } from './store.js';
import { KINDS, type Kind, type MemoryRecord, type NewRecordInput, type Proposal } from './types.js';
import { readStores, type NebulaWorkspace } from './workspace.js';

export interface StoreConsolidationReport {
  store: string;
  name: string;
  ran: boolean;
  skippedReason?: string;
  expired: string[];
  inboxProcessed: number;
  /** 本次新生成的提案/待审记录 id。 */
  proposed: string[];
  /** 自动应用的提案 id（安全且置信度达标）。 */
  autoApplied: string[];
  /** 自动清理的提案 id（重复、失效、超过 TTL）。 */
  autoRejected: string[];
  /** 整理结束后仍留在待审核队列的提案数量。 */
  pendingProposals: number;
  profileUpdated: boolean;
}

export interface ConsolidationReport {
  ran: boolean;
  at: string;
  llmUsed: boolean;
  llmMode: 'agent' | 'env';
  llmSource: 'agent' | 'env' | null;
  llmModel: string | null;
  llmReason?: string;
  autoApply: boolean;
  stores: StoreConsolidationReport[];
  errors: string[];
}

export function buildProfile(store: Store, now: Date = new Date()): string {
  const records = store.listRecords();
  const visible = records.filter((r) => r.sensitivity !== 'private');
  const active = visible.filter((r) => r.status === 'active');
  const pending = visible.filter((r) => r.status === 'pending_review');
  const pinned = active.filter((r) => r.pinned);
  const counts = new Map<Kind, number>();
  for (const r of active) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
  const dist = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(' · ');

  const top = [...active]
    .filter((r) => !['handoff', 'episode'].includes(r.kind))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (b.importance !== a.importance) return b.importance - a.importance;
      return a.created_at < b.created_at ? 1 : -1;
    })
    .slice(0, 10);

  const recent = [...visible].sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)).slice(0, 6);

  const lines: string[] = [];
  lines.push(`# 记忆画像 · ${store.name}`);
  lines.push('');
  lines.push(`> 由 Dao Nebula Memory 自动生成于 ${now.toISOString()}；手工修改会被覆盖。`);
  lines.push('');
  lines.push(
    `- 活跃记忆：${active.length}（置顶 ${pinned.length}，待审核 ${pending.length}）${dist ? `\n- 类型分布：${dist}` : ''}`,
  );
  if (top.length) {
    lines.push('', '## 置顶与关键结论');
    for (const r of top) {
      lines.push(`- ${r.pinned ? '📌 ' : ''}[${r.kind}] **${r.title}** (\`${r.id}\`, 重要度 ${r.importance})`);
    }
  }
  if (recent.length) {
    lines.push('', '## 最近更新');
    for (const r of recent) {
      lines.push(`- ${r.updated_at.slice(0, 10)} [${r.kind}/${r.status}] ${r.title}`);
    }
  }
  if (pending.length) {
    lines.push('', '## 待审核');
    for (const r of pending.slice(0, 10)) {
      lines.push(`- [${r.kind}] ${r.title} (\`${r.id}\`)`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

export function updateProfile(store: Store, now: Date = new Date()): boolean {
  const next = buildProfile(store, now);
  if (store.readProfile() === next) return false;
  store.writeProfile(next);
  return true;
}

function normalizeTitle(s: string): string {
  return s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function normalizeBody(s: string): string {
  return s.toLowerCase().replace(/\s+/g, '').replace(/[\p{P}\p{S}]+/gu, '');
}

function signatureOf(p: { type: string; payload: Record<string, unknown> }): string {
  return createHash('sha1').update(JSON.stringify({ type: p.type, payload: p.payload })).digest('hex');
}

function charBigrams(s: string): Set<string> {
  const chars = [...s];
  const out = new Set<string>();
  if (chars.length < 2) {
    if (chars[0]) out.add(chars[0]);
    return out;
  }
  for (let i = 0; i < chars.length - 1; i++) out.add(chars[i]! + chars[i + 1]!);
  return out;
}

function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 4 || b.length < 4) return 0;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 8 && longer.includes(shorter) && shorter.length / longer.length >= 0.8) return 0.92;
  const A = charBigrams(a);
  const B = charBigrams(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  const union = A.size + B.size - inter;
  return union === 0 ? 0 : inter / union;
}

function findDuplicateActive(
  store: Store,
  title: string,
  body: string,
  excludeId?: string,
): MemoryRecord | null {
  const nt = normalizeTitle(title);
  const nb = normalizeBody(body);
  for (const r of store.listRecords()) {
    if (r.status !== 'active' || r.id === excludeId) continue;
    const rt = normalizeTitle(r.title);
    const rb = normalizeBody(r.body);
    if (nt && rt === nt) return r;
    if (nb && rb === nb) return r;
    if (nb && rb.length >= 12 && similarity(nb, rb) >= 0.86) return r;
    if (nt && nt.length >= 4 && rt.length >= 4 && similarity(nt, rt) >= 0.92) return r;
  }
  return null;
}

function safeGetRecord(store: Store, id: string): MemoryRecord | null {
  try {
    return store.getRecord(id);
  } catch {
    return null;
  }
}

/** 提案保留天数；超时未处理的提案由 consolidate 自动清理。 */
const PROPOSAL_TTL_DAYS = 14;
/** 自动应用的最低置信度，按操作风险区分。 */
const AUTO_APPLY_MIN_CONFIDENCE: Record<Proposal['type'], number> = {
  merge: 0.7,
  add: 0.75,
  supersede: 0.75,
  archive: 0.75,
};

type AutoDecision = { action: 'apply' | 'reject' | 'keep'; reason?: string };

function proposalConfidence(p: Proposal): number {
  if (typeof p.confidence === 'number' && Number.isFinite(p.confidence)) {
    return Math.min(1, Math.max(0, p.confidence));
  }
  return p.origin === 'heuristic' ? 1 : 0.7;
}

function autoDecisionForProposal(store: Store, p: Proposal, now: Date): AutoDecision {
  const created = new Date(p.created_at).getTime();
  if (Number.isFinite(created) && now.getTime() - created > PROPOSAL_TTL_DAYS * 24 * 60 * 60_000) {
    return { action: 'reject', reason: `提案超过 ${PROPOSAL_TTL_DAYS} 天未处理，自动过期` };
  }
  if (p.origin !== 'heuristic' && p.origin !== 'llm') {
    return { action: 'keep', reason: '手动提案需人工确认' };
  }
  const payload = p.payload;
  const confidence = proposalConfidence(p);

  if (p.type === 'merge') {
    const keepId = String(payload.keep ?? '');
    const removeIds = Array.isArray(payload.remove) ? [...new Set(payload.remove.map(String))].filter((id) => id !== keepId) : [];
    if (!keepId || removeIds.length === 0) return { action: 'reject', reason: '合并提案格式无效' };
    const keep = safeGetRecord(store, keepId);
    if (!keep || keep.status !== 'active') return { action: 'reject', reason: '合并目标已不是生效记忆' };
    const remove = removeIds.map((id) => safeGetRecord(store, id));
    if (remove.some((r) => !r || r.status !== 'active')) return { action: 'reject', reason: '待合并记录已失效' };
    const records = remove as MemoryRecord[];
    if (keep.sensitivity === 'private' || records.some((r) => r.sensitivity === 'private')) {
      return { action: 'keep', reason: '涉及私密记忆，需人工确认' };
    }
    if (records.some((r) => r.pinned)) return { action: 'keep', reason: '待合并记录已置顶，需人工确认' };
    if (confidence < AUTO_APPLY_MIN_CONFIDENCE.merge) return { action: 'keep', reason: '置信度低于自动应用阈值' };
    return { action: 'apply' };
  }

  if (p.type === 'archive') {
    const rec = safeGetRecord(store, String(payload.id ?? ''));
    if (!rec || rec.status !== 'active') return { action: 'reject', reason: '归档目标已不是生效记忆' };
    if (rec.sensitivity === 'private') return { action: 'keep', reason: '涉及私密记忆，需人工确认' };
    if (rec.pinned || rec.importance >= 5) return { action: 'keep', reason: '置顶或最高重要度记忆需人工确认' };
    if (confidence < AUTO_APPLY_MIN_CONFIDENCE.archive) return { action: 'keep', reason: '置信度低于自动应用阈值' };
    return { action: 'apply' };
  }

  if (p.type === 'supersede') {
    const old = safeGetRecord(store, String(payload.old ?? ''));
    if (!old || old.status !== 'active') return { action: 'reject', reason: '被替代记录已不是生效记忆' };
    if (old.sensitivity === 'private') return { action: 'keep', reason: '涉及私密记忆，需人工确认' };
    if (old.pinned || old.importance >= 5) return { action: 'keep', reason: '置顶或最高重要度记忆需人工确认' };
    const title = String(payload.title ?? '').trim();
    const body = String(payload.body ?? '').trim();
    if (!title || !body) return { action: 'reject', reason: '替代提案内容为空' };
    if (normalizeTitle(title) === normalizeTitle(old.title) && normalizeBody(body) === normalizeBody(old.body)) {
      return { action: 'reject', reason: '新内容与旧记录相同' };
    }
    if (findDuplicateActive(store, title, body, old.id)) return { action: 'reject', reason: '新内容与现有生效记忆重复' };
    if (confidence < AUTO_APPLY_MIN_CONFIDENCE.supersede) return { action: 'keep', reason: '置信度低于自动应用阈值' };
    return { action: 'apply' };
  }

  if (p.type === 'add') {
    const title = String(payload.title ?? '').trim();
    const body = String(payload.body ?? '').trim();
    if (!title || !body) return { action: 'reject', reason: '新增提案内容为空' };
    const dup = findDuplicateActive(store, title, body);
    if (dup) return { action: 'reject', reason: `与现有生效记忆重复（${dup.id}）` };
    if (confidence < AUTO_APPLY_MIN_CONFIDENCE.add) return { action: 'keep', reason: '置信度低于自动应用阈值' };
    return { action: 'apply' };
  }

  return { action: 'reject', reason: `未知提案类型：${String(p.type)}` };
}

interface ProcessProposalsResult {
  applied: string[];
  rejected: string[];
  errors: string[];
}

/**
 * 清理重复/失效/过期提案，并在 autoApply=true 时自动应用低风险且置信度达标的提案。
 * 置顶、私密、最高重要度目标或低置信度提案会保留在待审核队列，超过 TTL 后自动过期。
 */
function processProposals(
  store: Store,
  opts: { autoApply: boolean; now: Date; actor: string },
): ProcessProposalsResult {
  const result: ProcessProposalsResult = { applied: [], rejected: [], errors: [] };
  // listProposals 新的在前；按创建时间从旧到新处理，重复提案保留最早一条。
  const proposals = [...store.listProposals()].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id.localeCompare(b.id)));
  const seen = new Set<string>();
  for (const p of proposals) {
    const sig = signatureOf({ type: p.type, payload: p.payload });
    if (seen.has(sig)) {
      rejectProposal(store, p.id, { actor: opts.actor, reason: '重复提案自动清理' });
      result.rejected.push(p.id);
      continue;
    }
    seen.add(sig);
    const decision = autoDecisionForProposal(store, p, opts.now);
    if (decision.action === 'reject') {
      rejectProposal(store, p.id, { actor: opts.actor, reason: decision.reason ?? '自动清理' });
      result.rejected.push(p.id);
      continue;
    }
    if (decision.action === 'apply' && opts.autoApply) {
      try {
        applyProposal(store, p.id, { actor: opts.actor, now: opts.now });
        result.applied.push(p.id);
      } catch (err) {
        result.errors.push(`${store.name}: 自动应用提案 ${p.id} 失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return result;
}

function activeCacheKey(store: Store): string {
  const active = store.listRecords().filter((r) => r.status === 'active' && r.sensitivity !== 'private');
  return createHash('sha1')
    .update(active.map((r) => `${r.id}:${r.updated_at}`).sort().join('\n'))
    .digest('hex');
}

function findHeuristicDuplicates(store: Store): { keep: string; remove: string[]; reason: string }[] {
  // 私密记录不参与启发式合并，避免自动审核反复产出只能人工确认或过期的提案。
  const active = store.listRecords().filter((r) => r.status === 'active' && r.sensitivity !== 'private');
  const groups = new Map<string, MemoryRecord[]>();
  const push = (key: string, rec: MemoryRecord): void => {
    const arr = groups.get(key) ?? [];
    arr.push(rec);
    groups.set(key, arr);
  };
  for (const r of active) {
    push(`t:${r.kind}:${normalizeTitle(r.title)}`, r);
    const bodyKey = normalizeBody(r.body);
    if (bodyKey.length >= 12) push(`b:${bodyKey}`, r);
  }
  const seenRemoved = new Set<string>();
  const out: { keep: string; remove: string[]; reason: string }[] = [];
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (b.importance !== a.importance) return b.importance - a.importance;
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
      return a.id < b.id ? -1 : 1;
    });
    const keep = sorted[0]!;
    const remove = sorted.slice(1).filter((r) => !seenRemoved.has(r.id));
    if (remove.length === 0) continue;
    for (const r of remove) seenRemoved.add(r.id);
    out.push({
      keep: keep.id,
      remove: remove.map((r) => r.id),
      reason: key.startsWith('t:') ? '标题与类型重复（启发式去重）' : '正文重复（启发式去重）',
    });
  }
  return out;
}

const VALID_KINDS = new Set<string>([...KINDS, 'fact', 'decision', 'preference', 'constraint', 'pitfall', 'procedure']);

function asString(v: unknown, field: string, max = 4000): string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`提案字段 ${field} 缺失`);
  return v.trim().slice(0, max);
}

function asTags(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, 8);
}

function asImportance(v: unknown, fallback = 3): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(5, Math.max(1, Math.round(n)));
}

function sanitizeProposals(raw: unknown, store: Store): Omit<Proposal, 'id' | 'schema' | 'created_at' | 'status'>[] {
  const obj = raw as { proposals?: unknown } | null;
  const list = Array.isArray(obj?.proposals) ? obj!.proposals : [];
  // 与 LLM 输入保持一致：只有 active 且非私密的记录可被引用。
  const records = new Map(
    store
      .listRecords()
      .filter((r) => r.status === 'active' && r.sensitivity !== 'private')
      .map((r) => [r.id, r]),
  );
  const out: Omit<Proposal, 'id' | 'schema' | 'created_at' | 'status'>[] = [];
  for (const item of list.slice(0, 12)) {
    try {
      const it = item as Record<string, unknown>;
      const type = it.type;
      const reason = typeof it.reason === 'string' ? it.reason.slice(0, 300) : 'LLM 整合提案';
      const confRaw = typeof it.confidence === 'number' ? it.confidence : Number(it.confidence);
      const confidence = Number.isFinite(confRaw) ? Math.min(1, Math.max(0, confRaw)) : 0.7;
      if (type === 'merge') {
        const keep = String(it.keep ?? '');
        const remove = Array.isArray(it.remove)
          ? [...new Set(it.remove.map(String).filter((x) => x !== keep))]
          : [];
        if (!records.has(keep) || remove.length === 0 || !remove.every((id) => records.has(id))) continue;
        out.push({ type, reason, origin: 'llm', confidence, payload: { keep, remove } });
      } else if (type === 'supersede') {
        const old = String(it.old ?? '');
        if (!records.has(old)) continue;
        const kind = VALID_KINDS.has(String(it.kind)) ? (String(it.kind) as Kind) : 'fact';
        out.push({
          type,
          reason,
          origin: 'llm',
          confidence,
          payload: {
            old,
            title: asString(it.title, 'title', 160),
            body: asString(it.body, 'body'),
            kind,
            tags: asTags(it.tags),
            importance: asImportance(it.importance, records.get(old)?.importance ?? 3),
          },
        });
      } else if (type === 'add') {
        const kind = VALID_KINDS.has(String(it.kind)) ? (String(it.kind) as Kind) : 'fact';
        out.push({
          type,
          reason,
          origin: 'llm',
          confidence,
          payload: {
            title: asString(it.title, 'title', 160),
            body: asString(it.body, 'body'),
            kind,
            tags: asTags(it.tags),
            importance: asImportance(it.importance, 3),
          },
        });
      } else if (type === 'archive') {
        const id = String(it.id ?? '');
        if (!records.has(id)) continue;
        out.push({ type, reason, origin: 'llm', confidence, payload: { id } });
      }
    } catch {
      // skip invalid proposal item
    }
  }
  return out;
}

async function extractInboxWithLlm(cfg: LlmConfig, text: string): Promise<NewRecordInput[]> {
  const raw = (await chatJson(cfg, {
    system:
      '你是工作记忆整理器。把输入的工作记录整理为 0-5 条可复用的长期记忆候选。只输出 JSON：' +
      '{"memories":[{"kind":"fact|decision|preference|constraint|pitfall|procedure","title":"一句话标题","body":"结论+证据+为什么","tags":["..."],"importance":1}]}。' +
      '不要编造；不要输出任何密钥、token、密码；无法提取则返回空数组。',
    user: text.slice(0, 6000),
    maxTokens: 900,
  })) as { memories?: unknown } | null;
  if (!Array.isArray(raw?.memories)) return [];
  const out: NewRecordInput[] = [];
  for (const item of raw!.memories.slice(0, 5)) {
    try {
      const it = item as Record<string, unknown>;
      const kind = VALID_KINDS.has(String(it.kind)) ? (String(it.kind) as Kind) : 'fact';
      out.push({
        kind,
        title: asString(it.title, 'title', 160),
        body: asString(it.body, 'body'),
        tags: asTags(it.tags),
        importance: asImportance(it.importance, 3),
        confidence: 0.6,
        status: 'pending_review',
        source: { type: 'inbox', ref: 'consolidate' },
      });
    } catch {
      // skip
    }
  }
  return out;
}

async function proposeFromLlm(cfg: LlmConfig, store: Store): Promise<Omit<Proposal, 'id' | 'schema' | 'created_at' | 'status'>[]> {
  const active = store.listRecords().filter((r) => r.status === 'active' && r.sensitivity !== 'private');
  if (active.length < 2) return [];
  const pending = store.listProposals().slice(0, 12);
  const payload = {
    records: active.slice(0, 80).map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      body: r.body.slice(0, 320),
      tags: r.tags,
      importance: r.importance,
      confidence: r.confidence,
      created_at: r.created_at,
      pinned: r.pinned,
    })),
    pending: pending.map((p) => {
      const pl = p.payload;
      let detail = '';
      if (p.type === 'merge') {
        const remove = Array.isArray(pl.remove) ? pl.remove.map(String).join(',') : '';
        detail = `keep=${String(pl.keep ?? '')} remove=${remove}`;
      } else if (p.type === 'supersede' || p.type === 'add') {
        detail = `${String(pl.title ?? '')}：${String(pl.body ?? '').slice(0, 160)}`;
      } else if (p.type === 'archive') {
        detail = `id=${String(pl.id ?? '')}`;
      }
      return { type: p.type, origin: p.origin, reason: p.reason, detail };
    }),
  };
  const raw = await chatJson(cfg, {
    system:
      '你是 Dao Nebula Memory 的记忆整合器。输入是已去敏的记忆条目。找出重复、矛盾/过时、可提升的长期事实或流程，提出少量高价值提案。\n' +
      '只输出 JSON：{"proposals":[{"type":"merge","keep":"id","remove":["id"],"confidence":0.9,"reason":"..."},' +
      '{"type":"supersede","old":"id","title":"...","body":"...","kind":"fact|decision|preference|constraint|pitfall|procedure","tags":[],"importance":3,"confidence":0.9,"reason":"..."},' +
      '{"type":"add","title":"...","body":"...","kind":"...","tags":[],"importance":3,"confidence":0.9,"reason":"..."},' +
      '{"type":"archive","id":"id","confidence":0.9,"reason":"..."}]}\n' +
      '规则：只能引用输入 records 里的 active id；最多 8 条；没有必要时返回空数组；confidence 为 0-1，表示你对该操作正确的把握，不确定就给出低值。\n' +
      'pending 中列出的是尚未处理的提案，不要重复提出相同或近似的提案。\n' +
      '不要提出关于整合过程、LLM 配置/可用性、用户情绪或对话过程本身的元记忆；add/supersede 只保留对未来有复用价值的事实、决策、偏好、约束、流程或坑，body 包含结论与依据。不要输出密钥或敏感信息。',
    user: JSON.stringify(payload),
    maxTokens: 1400,
  });
  return sanitizeProposals(raw, store);
}

export interface ConsolidateOptions {
  stores?: Store[];
  apply?: boolean; // accepted for CLI compatibility; safe proposals are auto-applied according to autoApply/confidence
  /** 覆盖配置里的 autoApply；false 时只清理重复/失效/过期提案。 */
  autoApply?: boolean;
  ifIdle?: boolean;
  useLlm?: boolean;
  actor?: string;
  now?: Date;
  idleMinutes?: number;
}

export async function consolidate(ws: NebulaWorkspace, opts: ConsolidateOptions = {}): Promise<ConsolidationReport> {
  const now = opts.now ?? new Date();
  const stores = opts.stores ?? readStores(ws, 'all');
  const resolved = resolveLlm();
  const cfg = opts.useLlm === false ? null : resolved.config;
  const autoApply = opts.autoApply ?? ws.config.autoApply ?? true;
  const actor = opts.actor ?? 'consolidate';
  const report: ConsolidationReport = {
    ran: false,
    at: now.toISOString(),
    llmUsed: Boolean(cfg),
    llmMode: resolved.info.mode,
    llmSource: cfg ? resolved.info.source : null,
    llmModel: cfg ? (resolved.info.model ?? null) : null,
    ...(opts.useLlm !== false && !cfg && resolved.info.reason ? { llmReason: resolved.info.reason } : {}),
    autoApply,
    stores: [],
    errors: [],
  };

  for (const store of stores) {
    const sr: StoreConsolidationReport = {
      store: store.dir,
      name: store.name,
      ran: false,
      expired: [],
      inboxProcessed: 0,
      proposed: [],
      autoApplied: [],
      autoRejected: [],
      pendingProposals: 0,
      profileUpdated: false,
    };
    report.stores.push(sr);

    if (opts.ifIdle) {
      const idleMs = (opts.idleMinutes ?? ws.config.idleMinutes ?? 10) * 60_000;
      const last = store.lastActivity();
      if (last === 0) {
        sr.skippedReason = '无活动记录';
        continue;
      }
      if (now.getTime() - last < idleMs) {
        sr.skippedReason = '尚未空闲';
        continue;
      }
    }
    sr.ran = true;
    report.ran = true;

    const absorb = (res: ProcessProposalsResult): void => {
      sr.autoApplied.push(...res.applied);
      sr.autoRejected.push(...res.rejected);
      report.errors.push(...res.errors);
    };

    // 1. Structural: expire records whose TTL passed.
    for (const r of store.listRecords()) {
      if (r.status === 'active' && r.expires_at && new Date(r.expires_at).getTime() <= now.getTime()) {
        archiveRecord(store, r.id, { actor: 'consolidate', reason: 'TTL 过期自动归档' });
        sr.expired.push(r.id);
      }
    }

    // 2. Inbox notes → redact → LLM summary (or pending episode fallback).
    if (fs.existsSync(store.inboxDir)) {
      const processedDir = path.join(store.inboxDir, 'processed');
      for (const name of fs.readdirSync(store.inboxDir)) {
        const file = path.join(store.inboxDir, name);
        if (!fs.statSync(file).isFile()) continue;
        if (!/\.(md|txt|json)$/i.test(name)) continue;
        const raw = fs.readFileSync(file, 'utf8');
        let inboxText = raw;
        let inboxFindings: Record<string, number> = {};
        try {
          const parsed = JSON.parse(raw) as { text?: unknown; findings?: unknown };
          if (parsed && typeof parsed.text === 'string') {
            inboxText = parsed.text;
            if (parsed.findings && typeof parsed.findings === 'object') {
              for (const [k, v] of Object.entries(parsed.findings as Record<string, unknown>)) {
                const n = Number(v);
                if (Number.isFinite(n) && n > 0) inboxFindings[k] = Math.floor(n);
              }
            }
          }
        } catch {
          // 非 JSON 收件箱文件按纯文本处理
        }
        const redaction = redactText(inboxText);
        const redacted = redaction.text.trim();
        if (redacted) {
          let created = false;
          if (cfg) {
            try {
              const candidates = await extractInboxWithLlm(cfg, redacted);
              for (const c of candidates) {
                const rec = addRecord(store, c, { actor: 'consolidate', scope: store.scopeDefault });
                sr.proposed.push(rec.id);
                created = true;
              }
            } catch (err) {
              report.errors.push(`${store.name}: inbox LLM 失败：${err instanceof Error ? err.message : String(err)}`);
            }
          }
          if (!created) {
            const rec = addRecord(
              store,
              {
                kind: 'episode',
                title: `收件箱：${name.replace(/\.[^.]+$/, '')}`,
                body: redacted.slice(0, 4000),
                status: 'pending_review',
                confidence: 0.5,
                source: { type: 'inbox', ref: name },
                importance: 2,
                priorFindings: { ...inboxFindings, ...redaction.findings },
              },
              { actor: 'consolidate', scope: store.scopeDefault },
            );
            sr.proposed.push(rec.id);
          }
        }
        fs.mkdirSync(processedDir, { recursive: true });
        const dest = path.join(processedDir, `${Date.now()}_${name}`);
        fs.renameSync(file, dest);
        sr.inboxProcessed++;
      }
    }

    // 3. Clean up / auto-apply proposals that were already queued before this run.
    absorb(processProposals(store, { autoApply, now, actor }));

    // 4. Heuristic duplicate proposals; auto-applied or queued per autoApply.
    const existingSigs = new Set(
      store.listProposals().map((p) => signatureOf({ type: p.type, payload: p.payload })),
    );
    for (const dup of findHeuristicDuplicates(store)) {
      const payload = { keep: dup.keep, remove: dup.remove };
      const sig = signatureOf({ type: 'merge', payload });
      if (existingSigs.has(sig)) continue;
      const p = store.createProposal({ type: 'merge', reason: dup.reason, origin: 'heuristic', confidence: 1, payload });
      existingSigs.add(sig);
      sr.proposed.push(p.id);
    }
    absorb(processProposals(store, { autoApply, now, actor }));

    // 5. LLM proposals (only when the active record set changed since last LLM run).
    if (cfg) {
      const key = activeCacheKey(store);
      const force = process.env.DAO_NEBULA_LLM_FORCE === '1';
      if (force || store.readCache('llm-consolidate') !== key) {
        try {
          const props = await proposeFromLlm(cfg, store);
          const currentSigs = new Set(
            store.listProposals().map((p) => signatureOf({ type: p.type, payload: p.payload })),
          );
          for (const p of props) {
            const sig = signatureOf({ type: p.type, payload: p.payload });
            if (currentSigs.has(sig)) continue;
            const created = store.createProposal(p);
            currentSigs.add(sig);
            sr.proposed.push(created.id);
          }
          // Apply/cleanup newly generated proposals, then cache against the resulting active set
          // so auto-applied changes do not immediately trigger another LLM call.
          absorb(processProposals(store, { autoApply, now, actor }));
          store.writeCache('llm-consolidate', activeCacheKey(store));
        } catch (err) {
          report.errors.push(`${store.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 6. Profile + index are derived; refresh unconditionally.
    sr.pendingProposals = store.listProposals().length;
    sr.profileUpdated = updateProfile(store, now);
    refreshIndex(store);
    store.touch();
  }
  return report;
}

export function findProposalInStores(stores: Store[], id: string): { store: Store; proposal: Proposal } | null {
  for (const s of stores) {
    const p = s.listProposals().find((x) => x.id === id);
    if (p) return { store: s, proposal: p };
  }
  return null;
}

export interface ApplyProposalResult {
  proposal: Proposal;
  applied: string[];
  created: string[];
}

export function applyProposal(
  store: Store,
  proposalId: string,
  opts: { actor?: string; now?: Date } = {},
): ApplyProposalResult {
  const proposal = store.listProposals().find((p) => p.id === proposalId);
  if (!proposal) throw new Error(`未找到提案 ${proposalId}`);
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const applied: string[] = [];
  const created: string[] = [];
  const payload = proposal.payload;

  if (proposal.type === 'merge') {
    const keep = String(payload.keep ?? '');
    const remove = Array.isArray(payload.remove) ? payload.remove.map(String) : [];
    const keepRec = store.getRecord(keep);
    if (!keepRec) throw new Error(`合并目标不存在：${keep}`);
    for (const rid of remove) {
      if (rid === keep) continue;
      const rec = store.getRecord(rid);
      if (!rec) continue;
      if (rec.id === keepRec.id) continue;
      rec.status = 'superseded';
      rec.superseded_by = keepRec.id;
      rec.valid_to = nowIso;
      rec.updated_at = nowIso;
      store.writeRecord(rec);
      store.appendJournal({
        op: 'supersede',
        id: rec.id,
        actor: opts.actor,
        data: { new: keepRec.id, reason: proposal.reason, viaProposal: proposal.id },
      });
      applied.push(rec.id);
    }
  } else if (proposal.type === 'supersede') {
    const old = String(payload.old ?? '');
    const input: NewRecordInput = {
      title: String(payload.title ?? ''),
      body: String(payload.body ?? ''),
      kind: payload.kind as Kind | undefined,
      tags: asTags(payload.tags),
      importance: asImportance(payload.importance, 3),
      confidence: 0.75,
    };
    const res = supersedeRecord(store, old, input, { actor: opts.actor, reason: proposal.reason });
    applied.push(res.old.id);
    created.push(res.next.id);
  } else if (proposal.type === 'add') {
    const input: NewRecordInput = {
      title: String(payload.title ?? ''),
      body: String(payload.body ?? ''),
      kind: payload.kind as Kind | undefined,
      tags: asTags(payload.tags),
      importance: asImportance(payload.importance, 3),
      confidence: 0.75,
      status: 'active',
      source: { type: 'consolidation', ref: proposal.id },
    };
    const rec = addRecord(store, input, { actor: opts.actor, scope: store.scopeDefault });
    created.push(rec.id);
    applied.push(rec.id);
  } else if (proposal.type === 'archive') {
    const id = String(payload.id ?? '');
    archiveRecord(store, id, { actor: opts.actor, reason: proposal.reason });
    applied.push(id);
  } else {
    throw new Error(`未知提案类型：${String(proposal.type)}`);
  }

  store.removeProposal(proposalId);
  store.appendJournal({
    op: 'proposal_apply',
    id: proposalId,
    actor: opts.actor,
    data: { type: proposal.type, applied, created },
  });
  updateProfile(store, now);
  refreshIndex(store);
  store.touch();
  return { proposal, applied, created };
}

export function rejectProposal(store: Store, proposalId: string, opts: { actor?: string; reason?: string } = {}): void {
  const proposal = store.listProposals().find((p) => p.id === proposalId);
  if (!proposal) throw new Error(`未找到提案 ${proposalId}`);
  store.removeProposal(proposalId);
  store.appendJournal({
    op: 'proposal_reject',
    id: proposalId,
    actor: opts.actor,
    data: { type: proposal.type, reason: opts.reason ?? '' },
  });
  store.touch();
}
