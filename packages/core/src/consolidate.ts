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
  proposed: string[];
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

function findHeuristicDuplicates(store: Store): { keep: string; remove: string[]; reason: string }[] {
  const active = store.listRecords().filter((r) => r.status === 'active');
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
      return a.created_at < b.created_at ? 1 : -1;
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
  const records = new Map(store.listRecords().map((r) => [r.id, r]));
  const out: Omit<Proposal, 'id' | 'schema' | 'created_at' | 'status'>[] = [];
  for (const item of list.slice(0, 12)) {
    try {
      const it = item as Record<string, unknown>;
      const type = it.type;
      const reason = typeof it.reason === 'string' ? it.reason.slice(0, 300) : 'LLM 整合提案';
      if (type === 'merge') {
        const keep = String(it.keep ?? '');
        const remove = Array.isArray(it.remove) ? it.remove.map(String).filter((x) => x !== keep) : [];
        if (!records.has(keep) || remove.length === 0 || !remove.every((id) => records.has(id))) continue;
        out.push({ type, reason, origin: 'llm', payload: { keep, remove } });
      } else if (type === 'supersede') {
        const old = String(it.old ?? '');
        if (!records.has(old)) continue;
        const kind = VALID_KINDS.has(String(it.kind)) ? (String(it.kind) as Kind) : 'fact';
        out.push({
          type,
          reason,
          origin: 'llm',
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
        out.push({ type, reason, origin: 'llm', payload: { id } });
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
  const pending = store.listProposals();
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
    pending: pending.map((p) => ({ type: p.type, reason: p.reason })),
  };
  const raw = await chatJson(cfg, {
    system:
      '你是 Dao Nebula Memory 的记忆整合器。输入是已去敏的记忆条目。找出重复、矛盾/过时、可提升的长期事实或流程，提出少量高价值提案。\n' +
      '只输出 JSON：{"proposals":[{"type":"merge","keep":"id","remove":["id"],"reason":"..."},' +
      '{"type":"supersede","old":"id","title":"...","body":"...","kind":"fact|decision|preference|constraint|pitfall|procedure","tags":[],"importance":3,"reason":"..."},' +
      '{"type":"add","title":"...","body":"...","kind":"...","tags":[],"importance":3,"reason":"..."},' +
      '{"type":"archive","id":"id","reason":"..."}]}\n' +
      '规则：只能引用输入里的 id；最多 8 条；没有必要时返回空数组；不要输出密钥或敏感信息；body 要包含结论与依据。',
    user: JSON.stringify(payload),
    maxTokens: 1400,
  });
  return sanitizeProposals(raw, store);
}

export interface ConsolidateOptions {
  stores?: Store[];
  apply?: boolean; // accepted for CLI compatibility; LLM proposals always require review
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
  const report: ConsolidationReport = {
    ran: false,
    at: now.toISOString(),
    llmUsed: Boolean(cfg),
    llmMode: resolved.info.mode,
    llmSource: cfg ? resolved.info.source : null,
    llmModel: cfg ? (resolved.info.model ?? null) : null,
    ...(opts.useLlm !== false && !cfg && resolved.info.reason ? { llmReason: resolved.info.reason } : {}),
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

    // 3. Heuristic duplicate proposals, skipping duplicates already queued.
    const existing = store.listProposals();
    const existingSigs = new Set(existing.map((p) => signatureOf({ type: p.type, payload: p.payload })));
    for (const dup of findHeuristicDuplicates(store)) {
      const payload = { keep: dup.keep, remove: dup.remove };
      if (existingSigs.has(signatureOf({ type: 'merge', payload }))) continue;
      const p = store.createProposal({ type: 'merge', reason: dup.reason, origin: 'heuristic', payload });
      sr.proposed.push(p.id);
    }

    // 4. LLM proposals (only when the active record set changed since last LLM run).
    if (cfg) {
      const active = store.listRecords().filter((r) => r.status === 'active' && r.sensitivity !== 'private');
      const key = createHash('sha1')
        .update(active.map((r) => `${r.id}:${r.updated_at}`).sort().join('\n'))
        .digest('hex');
      const force = process.env.DAO_NEBULA_LLM_FORCE === '1';
      if (force || store.readCache('llm-consolidate') !== key) {
        try {
          const props = await proposeFromLlm(cfg, store);
          for (const p of props) {
            if (existingSigs.has(signatureOf({ type: p.type, payload: p.payload }))) continue;
            const created = store.createProposal(p);
            sr.proposed.push(created.id);
          }
          store.writeCache('llm-consolidate', key);
        } catch (err) {
          report.errors.push(`${store.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 5. Profile + index are derived; refresh unconditionally.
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
