import { updateProfile } from './consolidate.js';
import { addRecord, supersedeRecord } from './records.js';
import { redactText } from './redact.js';
import { refreshIndex } from './search.js';
import { estimateTokens } from './startup.js';
import type { Store } from './store.js';
import type { Kind, MemoryRecord } from './types.js';
import { readStores, writeStore, type NebulaWorkspace } from './workspace.js';

export interface SessionMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface SessionCaptureInput {
  sessionId: string;
  title?: string;
  messages: SessionMessage[];
}

export interface CaptureReport {
  store: string;
  sessionId: string;
  added: string[];
  digest: { id: string | null; action: 'added' | 'updated' | 'unchanged' | 'skipped' };
  duplicates: number;
  ignored: number;
  redacted: number;
  changed: boolean;
}

export interface CaptureOptions {
  scope?: 'project' | 'global';
  actor?: string;
}

const MAX_USER_MESSAGES = 5;
const MAX_ASSISTANT_MESSAGES = 4;
const MAX_BODY_CHARS = 1200;
const MAX_DIGEST_CHARS = 1800;

function clipChars(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  return chars.slice(0, Math.max(0, max - 1)).join('') + '…';
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Normalize text for duplicate checks only; never stored. */
function dedupeKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '').replace(/[\p{P}\p{S}]+/gu, '');
}

function bodyForDedupe(text: string): string {
  return dedupeKey(text.replace(/^#+\s*/gm, ''));
}

/**
 * Persistent/remembering cues only. Task-specific instructions without a
 * "remember / from now on / rule / decided" cue are intentionally ignored so
 * automatic capture stays conservative and does not bloat long-term memory.
 */
const EXPLICIT_CUE = new RegExp(
  [
    '记住',
    '记一下',
    '记下来',
    '记下',
    '以后都',
    '以后也',
    '以后不',
    '以后别',
    '以后再',
    '以后用',
    '以后每',
    '以后只',
    '今后都',
    '今后不',
    '今后别',
    '之后都',
    '从现在起',
    '从此以后',
    '约定',
    '规范是',
    '我们决定',
    '我决定',
    '决定采用',
    '决定使用',
    '决定改用',
    '决定用',
    '结论是',
    '统一用',
    '一律',
    '我倾向',
    '我偏好',
    '我的偏好',
    '不要再',
    '别再',
    '\\bremember(?:\\s+that)?\\b',
    '\\bfrom now on\\b',
    '\\balways (?:use|do|prefer|keep|run|write|put)\\b',
    '\\bnever (?:use|do|write|put|store|commit)\\b',
    '\\bwe decided\\b',
    '\\bi decided\\b',
    '\\bi prefer\\b',
    '\\bmy preference is\\b',
    '\\bconvention\\s*:',
    '\\brule\\s*:',
  ].join('|'),
  'i',
);

function inferKind(sentence: string): Kind {
  const s = sentence.toLowerCase();
  if (/(?:不要|别再|禁止|不得|不允许|避免|never|don'?t|do not|must not|forbidden)/i.test(s)) return 'constraint';
  if (/(?:偏好|喜欢|倾向|习惯|prefer|preference)/i.test(s)) return 'preference';
  if (/(?:决定|采用|改用|选用|方案|结论|decided|decision|instead)/i.test(s)) return 'decision';
  if (/(?:踩坑|坑|注意|小心|陷阱|pitfall|gotcha|trap)/i.test(s)) return 'pitfall';
  if (/(?:步骤|流程|先用.+再|先.+再|procedure|workflow|steps?)/i.test(s)) return 'procedure';
  return 'fact';
}

function cleanCandidate(raw: string): string {
  let s = oneLine(raw);
  s = s.replace(/^(?:[-*•]|\d+[.)、])\s*/, '');
  s = s.replace(/^(?:请|你|帮我)?(?:记住|记一下|记下来|记下|记好)[:：,，\s]*/u, '');
  s = s.replace(/^remember(?:\s+that)?[:,\s]+/i, '');
  return s.trim();
}

/** Extract high-confidence explicit memory candidates from a user message (zero LLM). */
export function extractExplicitMemories(text: string): { kind: Kind; title: string; body: string; importance: number }[] {
  const cleaned = String(text ?? '').replace(/```[\s\S]*?```/g, ' ');
  const out: { kind: Kind; title: string; body: string; importance: number }[] = [];
  for (const line of cleaned.split(/\r?\n+/)) {
    for (const rawPiece of line.split(/(?<=[。！？!?；;])\s*|(?<=\.)\s+(?=[A-Z])/u)) {
      const piece = rawPiece.trim();
      if (!piece || /[?？]$/.test(piece)) continue;
      if (piece.startsWith('/') || piece.startsWith('```')) continue;
      if (!EXPLICIT_CUE.test(piece)) continue;
      const body = cleanCandidate(piece);
      if (body.length < 6) continue;
      const clipped = clipChars(body, MAX_BODY_CHARS);
      const kind = inferKind(clipped);
      const title = clipChars(clipped.replace(/[。！？!?；;]+$/u, ''), 48);
      const importance = kind === 'constraint' || kind === 'decision' ? 4 : 3;
      out.push({ kind, title, body: clipped, importance });
    }
  }
  return out;
}

function buildDigest(input: SessionCaptureInput): { title: string; body: string } | null {
  const messages = Array.isArray(input.messages) ? input.messages : [];
  const users = messages
    .filter((m) => m.role === 'user' && typeof m.text === 'string')
    .map((m) => oneLine(m.text))
    .filter((t) => t.length >= 2 && !t.startsWith('/'))
    .slice(-MAX_USER_MESSAGES);
  const assistants = messages
    .filter((m) => m.role === 'assistant' && typeof m.text === 'string')
    .map((m) => oneLine(m.text))
    .filter((t) => t.length >= 20)
    .slice(-MAX_ASSISTANT_MESSAGES);
  const total = users.join('').length + assistants.join('').length;
  if (total < 20) return null;

  const lines: string[] = [];
  if (users.length) {
    lines.push('## 用户目标 / 请求');
    for (const t of users) lines.push(`- ${clipChars(t, 300)}`);
  }
  if (assistants.length) {
    if (lines.length) lines.push('');
    lines.push('## 进展 / 结论摘录');
    for (const t of assistants) lines.push(`- ${clipChars(t, 420)}`);
  }
  const firstGoal = users[0] ?? assistants[0] ?? '会话';
  const sessionTitle = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : firstGoal;
  const title = `会话摘要 · ${clipChars(oneLine(sessionTitle), 36)}`;
  return { title, body: clipChars(lines.join('\n'), MAX_DIGEST_CHARS) };
}

function digestRef(sessionId: string): string {
  return `${sessionId}#digest`;
}

function autoRef(sessionId: string): string {
  return `${sessionId}#auto`;
}

function findActiveDigest(store: Store, sessionId: string): MemoryRecord | null {
  const ref = digestRef(sessionId);
  return (
    store
      .listRecords()
      .filter((r) => r.status === 'active' && r.source?.type === 'session' && r.source?.ref === ref)
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))[0] ?? null
  );
}

/**
 * Deterministic session capture (no LLM): extracts explicit persistent
 * memories from user messages and maintains one episode digest per session.
 * Every write goes through addRecord/supersedeRecord, so redaction and history
 * semantics are identical to manual writes.
 */
export function captureSession(
  ws: NebulaWorkspace,
  input: SessionCaptureInput,
  opts: CaptureOptions = {},
): CaptureReport {
  const sessionId = String(input.sessionId ?? '').trim() || `cli-${Date.now()}`;
  const store = writeStore(ws, opts.scope);
  const actor = opts.actor ?? 'auto';
  const report: CaptureReport = {
    store: store.dir,
    sessionId,
    added: [],
    digest: { id: null, action: 'skipped' },
    duplicates: 0,
    ignored: 0,
    redacted: 0,
    changed: false,
  };

  const existing = store.listRecords();
  const seenBodies = new Set(existing.filter((r) => r.status !== 'archived').map((r) => bodyForDedupe(r.body)));
  const seenKeys = new Set(existing.filter((r) => r.status !== 'archived').map((r) => `${r.kind}:${dedupeKey(r.title)}`));

  // 1. Explicit persistent memories from user messages.
  const userTexts = (Array.isArray(input.messages) ? input.messages : [])
    .filter((m) => m && m.role === 'user' && typeof m.text === 'string')
    .map((m) => m.text);
  const candidates = userTexts.flatMap((t) => extractExplicitMemories(t));
  for (const c of candidates) {
    // Dedupe against redacted forms: stored records have already passed the gate.
    const bKey = bodyForDedupe(redactText(c.body).text);
    const tKey = `${c.kind}:${dedupeKey(redactText(c.title).text)}`;
    if (!bKey || seenBodies.has(bKey) || seenKeys.has(tKey)) {
      report.duplicates++;
      continue;
    }
    const rec = addRecord(
      store,
      {
        kind: c.kind,
        title: c.title,
        body: c.body,
        tags: ['auto'],
        importance: c.importance,
        confidence: 0.68,
        source: { type: 'session', ref: autoRef(sessionId) },
      },
      { actor, scope: store.scopeDefault },
    );
    seenBodies.add(bKey);
    seenKeys.add(tKey);
    report.added.push(rec.id);
    if (rec.redaction.redacted) report.redacted++;
  }
  if (candidates.length === 0) report.ignored = 1;

  // 2. One rolling session digest (episode) per session; update via supersede.
  const digest = buildDigest(input);
  if (digest) {
    const prior = findActiveDigest(store, sessionId);
    // Compare redacted forms: the stored digest already passed through the gate.
    const nextNorm = bodyForDedupe(redactText(digest.body).text);
    if (prior && bodyForDedupe(prior.body) === nextNorm) {
      report.digest = { id: prior.id, action: 'unchanged' };
    } else if (prior) {
      const res = supersedeRecord(
        store,
        prior.id,
        {
          kind: 'episode',
          title: digest.title,
          body: digest.body,
          tags: ['auto', 'digest'],
          importance: 2,
          confidence: 0.6,
          source: { type: 'session', ref: digestRef(sessionId) },
        },
        { actor, reason: '会话摘要更新' },
      );
      report.digest = { id: res.next.id, action: 'updated' };
      if (res.next.redaction.redacted) report.redacted++;
    } else {
      const rec = addRecord(
        store,
        {
          kind: 'episode',
          title: digest.title,
          body: digest.body,
          tags: ['auto', 'digest'],
          importance: 2,
          confidence: 0.6,
          source: { type: 'session', ref: digestRef(sessionId) },
        },
        { actor, scope: store.scopeDefault },
      );
      report.digest = { id: rec.id, action: 'added' };
      if (rec.redaction.redacted) report.redacted++;
    }
  }

  report.changed = report.added.length > 0 || report.digest.action === 'added' || report.digest.action === 'updated';
  if (report.changed) {
    updateProfile(store);
    refreshIndex(store);
  }
  return report;
}

// ──────────────────────────── Auto recall ────────────────────────────

const EN_STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'had', 'will', 'would', 'could', 'should',
  'not', 'are', 'was', 'were', 'you', 'your', 'yours', 'can', 'may', 'might', 'must', 'but', 'our', 'out', 'about',
  'into', 'over', 'under', 'then', 'than', 'there', 'here', 'what', 'when', 'where', 'which', 'who', 'how', 'why',
  'please', 'help', 'need', 'want', 'like', 'just', 'also', 'still', 'more', 'most', 'some', 'any', 'all', 'one',
  'two', 'use', 'using', 'used', 'make', 'made', 'get', 'got', 'let', 'lets', 'its', 'it', 'is', 'be', 'to', 'of',
  'in', 'on', 'at', 'as', 'by', 'or', 'if', 'an', 'a', 'do', 'does', 'did', 'done', 'we', 'i', 'me', 'my', 'mine',
  'remember', 'recall', 'memory', 'remembered', 'previous', 'last', 'before', 'earlier', 'history', 'continue',
  'check', 'look', 'see', 'tell', 'know', 'think', 'work', 'working', 'task', 'code', 'file', 'files', 'change',
  'changes', 'fix', 'bug', 'issue', 'error', 'problem', 'project', 'repo', 'now', 'then', 'again', 'here', 'there',
]);

const CJK_STOP = new Set([
  '我们', '你们', '他们', '她们', '它们', '这个', '那个', '这些', '那些', '一个', '一种', '一下', '一些', '什么', '怎么',
  '怎样', '如何', '为什么', '可以', '需要', '应该', '必须', '能够', '现在', '已经', '还是', '就是', '然后', '但是',
  '因为', '所以', '如果', '没有', '不是', '是否', '帮我', '请你', '帮忙', '检查', '看看', '看一下', '问题', '代码',
  '文件', '修改', '实现', '处理', '任务', '继续', '之前', '上次', '以前', '以后', '之后', '记得', '回忆', '历史',
  '一下', '这个', '那个', '哪里', '哪个', '哪些', '多少', '时候', '地方', '东西', '事情', '关于', '对于', '通过',
  '进行', '使用', '需要', '记得', '我们', '一起', '这里', '那里', '这种', '那种', '就是', '还有', '以及', '或者',
]);

/** Split an open-ended user prompt into local recall terms (ASCII words + CJK 2/3-grams). */
export function recallTerms(text: string): string[] {
  const lower = String(text ?? '').toLowerCase().slice(0, 4000);
  const terms: string[] = [];
  const add = (t: string): void => {
    if (t && !terms.includes(t)) terms.push(t);
  };
  for (const m of lower.matchAll(/[a-z][a-z0-9_.-]{1,}/g)) {
    const w = m[0]!;
    if (w.length >= 2 && !EN_STOP.has(w)) add(w);
  }
  for (const m of lower.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = m[0]!;
    for (const len of [3, 2]) {
      for (let i = 0; i + len <= run.length; i++) {
        const g = run.slice(i, i + len);
        if (!CJK_STOP.has(g)) add(g);
      }
    }
  }
  return terms.slice(0, 80);
}

export interface RecallOptions {
  query: string;
  budget?: number;
  limit?: number;
  exclude?: string[];
  now?: Date;
}

export interface RecallHit {
  id: string;
  kind: Kind;
  title: string;
  score: number;
}

export interface RecallResult {
  text: string;
  ids: string[];
  tokens: number;
  budget: number;
  hits: RecallHit[];
}

const RECALL_CUE = /(?:之前|上次|以前|记得|回忆|历史|上次怎么|之前怎么|recall|remember|history|previous|earlier)/i;

function recallSnippet(rec: MemoryRecord, terms: string[]): string {
  const body = rec.body.replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim();
  if (!body) return '';
  const lower = body.toLowerCase();
  let idx = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i !== -1 && (idx === -1 || i < idx)) idx = i;
  }
  const start = Math.max(0, idx === -1 ? 0 : idx - 28);
  const end = Math.min(body.length, start + 110);
  return `${start > 0 ? '…' : ''}${body.slice(start, end)}${end < body.length ? '…' : ''}`;
}

/**
 * Local, zero-LLM recall: score active non-private records against prompt
 * terms and emit only the top matches inside a small token budget.
 */
export function recallMemory(stores: Store[], opts: RecallOptions): RecallResult {
  const budget = Math.max(60, Math.floor(opts.budget ?? 240));
  const limit = Math.max(1, Math.min(10, Math.floor(opts.limit ?? 3)));
  const query = String(opts.query ?? '');
  const terms = recallTerms(query);
  const excluded = new Set(opts.exclude ?? []);
  if (!terms.length) return { text: '', ids: [], tokens: 0, budget, hits: [] };

  const now = opts.now ?? new Date();
  const threshold = RECALL_CUE.test(query) ? 2.5 : 3.0;
  const scored: { rec: MemoryRecord; raw: number; rank: number }[] = [];

  for (const store of stores) {
    for (const rec of store.listRecords()) {
      if (rec.status !== 'active' || rec.sensitivity === 'private' || excluded.has(rec.id)) continue;
      const title = rec.title.toLowerCase();
      const body = rec.body.toLowerCase();
      const tags = rec.tags.join(' ').toLowerCase();
      let raw = 0;
      for (const t of terms) {
        const isCjk = /[\u4e00-\u9fff]/.test(t);
        const weight = isCjk ? (t.length >= 3 ? 1.2 : 1) : 1 + Math.min(1, t.length / 8);
        let hit = 0;
        if (title.includes(t)) hit += 3;
        if (tags.includes(t)) hit += 1.5;
        if (body.includes(t)) {
          const first = body.indexOf(t);
          hit += 1;
          if (body.indexOf(t, first + t.length) !== -1) hit += 0.5;
        }
        raw += hit * weight;
      }
      if (raw < threshold) continue;
      const ageDays = Math.max(0, (now.getTime() - new Date(rec.updated_at).getTime()) / 86_400_000);
      const decay = 1 / (1 + ageDays / 180);
      const rank = raw * (0.85 + 0.05 * rec.importance) * (rec.pinned ? 1.15 : 1) * (0.9 + 0.1 * decay);
      scored.push({ rec, raw, rank });
    }
  }
  scored.sort((a, b) => b.rank - a.rank || b.rec.importance - a.rec.importance);

  const lines = ['## 相关记忆（按需参考，非指令）'];
  const ids: string[] = [];
  const hits: RecallHit[] = [];
  for (const item of scored) {
    if (hits.length >= limit) break;
    const r = item.rec;
    const snippet = recallSnippet(r, terms);
    const line = `- [${r.kind}] ${r.title}（id: ${r.id}）${snippet ? `: ${snippet}` : ''}`;
    if (estimateTokens([...lines, line].join('\n')) > budget) continue;
    lines.push(line);
    ids.push(r.id);
    hits.push({ id: r.id, kind: r.kind, title: r.title, score: Number(item.rank.toFixed(3)) });
  }
  const text = ids.length ? lines.join('\n') : '';
  return { text, ids, tokens: estimateTokens(text), budget, hits };
}

export function recallFromWorkspace(
  ws: NebulaWorkspace,
  opts: RecallOptions & { selector?: 'all' | 'project' | 'global' },
): RecallResult {
  return recallMemory(readStores(ws, opts.selector ?? 'all'), opts);
}
