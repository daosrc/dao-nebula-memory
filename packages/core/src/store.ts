import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { newId, nowIso } from './ids.js';
import { mergeFindings, redactFields } from './redact.js';
import { SCHEMA_VERSION, SENSITIVITIES, STATUSES, KINDS } from './types.js';
import type {
  JournalEvent,
  Kind,
  MemoryRecord,
  NewRecordInput,
  Proposal,
  RedactionSummary,
  Sensitivity,
  Source,
  Status,
} from './types.js';

export interface StoreInitOptions {
  name?: string;
  kind?: 'project' | 'global';
}

function emptyRedaction(): RedactionSummary {
  return { redacted: false, findings: {} };
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function titleFromBody(body: string): string {
  const first = body
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').replace(/^\*\*|\*\*$/g, '').trim())
    .find((l) => l.length > 0);
  const t = (first ?? '未命名记忆').slice(0, 80);
  return t;
}

export function normalizeTags(tags: string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of tags ?? []) {
    const t = String(raw).trim().toLowerCase();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

export function createRecord(input: NewRecordInput, scope: string): MemoryRecord {
  const rawBody = String(input.body ?? '').trim();
  const rawTitle = input.title?.trim() || titleFromBody(rawBody);
  const redacted = redactFields({ title: rawTitle, body: rawBody, tags: normalizeTags(input.tags) });
  if (input.priorFindings && Object.keys(input.priorFindings).length > 0) {
    redacted.summary.findings = mergeFindings(input.priorFindings, redacted.summary.findings);
    redacted.summary.redacted = Object.keys(redacted.summary.findings).length > 0;
  }
  const title = redacted.value.title || titleFromBody(redacted.value.body);
  const now = nowIso();
  const kind: Kind = KINDS.includes(input.kind as Kind) ? (input.kind as Kind) : 'note';
  const status: Status = STATUSES.includes(input.status as Status) ? (input.status as Status) : 'active';
  const sensitivity: Sensitivity = SENSITIVITIES.includes(input.sensitivity as Sensitivity)
    ? (input.sensitivity as Sensitivity)
    : 'internal';
  const source: Source = input.source ?? { type: 'human' };
  return {
    id: newId('mem'),
    schema: SCHEMA_VERSION,
    kind,
    scope,
    status,
    title,
    body: redacted.value.body,
    tags: redacted.value.tags ?? [],
    created_at: now,
    updated_at: now,
    valid_from: now,
    valid_to: null,
    supersedes: input.supersedes ? [...new Set(input.supersedes)] : [],
    superseded_by: null,
    confidence: clamp(input.confidence ?? 0.8, 0, 1),
    importance: Math.round(clamp(input.importance ?? 3, 1, 5)),
    pinned: Boolean(input.pinned),
    source,
    expires_at: input.expires_at ?? null,
    sensitivity,
    redaction: redacted.summary,
  };
}

export function recordToMarkdown(rec: MemoryRecord): string {
  const fm: Record<string, unknown> = {
    id: rec.id,
    schema: rec.schema,
    kind: rec.kind,
    scope: rec.scope,
    status: rec.status,
    title: rec.title,
    tags: rec.tags,
    created_at: rec.created_at,
    updated_at: rec.updated_at,
    valid_from: rec.valid_from,
    valid_to: rec.valid_to,
    supersedes: rec.supersedes,
    superseded_by: rec.superseded_by,
    confidence: rec.confidence,
    importance: rec.importance,
    pinned: rec.pinned,
    source: rec.source,
    expires_at: rec.expires_at,
    sensitivity: rec.sensitivity,
    redaction: rec.redaction,
  };
  return `---\n${YAML.stringify(fm, { lineWidth: 0 }).trimEnd()}\n---\n\n${rec.body}\n`;
}

export function markdownToRecord(text: string): MemoryRecord | null {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return null;
  let fm: Record<string, unknown>;
  try {
    fm = YAML.parse(m[1]!) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!fm || typeof fm.id !== 'string') return null;
  const body = (m[2] ?? '').trim();
  const kind = KINDS.includes(fm.kind as Kind) ? (fm.kind as Kind) : 'note';
  const status = STATUSES.includes(fm.status as Status) ? (fm.status as Status) : 'active';
  const sensitivity = SENSITIVITIES.includes(fm.sensitivity as Sensitivity)
    ? (fm.sensitivity as Sensitivity)
    : 'internal';
  const created = typeof fm.created_at === 'string' ? fm.created_at : nowIso();
  return {
    id: fm.id,
    schema: typeof fm.schema === 'number' ? fm.schema : SCHEMA_VERSION,
    kind,
    scope: typeof fm.scope === 'string' ? fm.scope : 'project',
    status,
    title: typeof fm.title === 'string' ? fm.title : titleFromBody(body),
    body,
    tags: Array.isArray(fm.tags) ? fm.tags.map(String) : [],
    created_at: created,
    updated_at: typeof fm.updated_at === 'string' ? fm.updated_at : created,
    valid_from: typeof fm.valid_from === 'string' ? fm.valid_from : created,
    valid_to: typeof fm.valid_to === 'string' ? fm.valid_to : null,
    supersedes: Array.isArray(fm.supersedes) ? fm.supersedes.map(String) : [],
    superseded_by: typeof fm.superseded_by === 'string' ? fm.superseded_by : null,
    confidence: typeof fm.confidence === 'number' ? fm.confidence : 0.8,
    importance: typeof fm.importance === 'number' ? fm.importance : 3,
    pinned: Boolean(fm.pinned),
    source: (fm.source && typeof fm.source === 'object' ? fm.source : { type: 'human' }) as Source,
    expires_at: typeof fm.expires_at === 'string' ? fm.expires_at : null,
    sensitivity,
    redaction: (fm.redaction && typeof fm.redaction === 'object'
      ? fm.redaction
      : emptyRedaction()) as RedactionSummary,
  };
}

const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

export class Store {
  readonly dir: string;
  readonly scopeDefault: string;
  readonly name: string;

  constructor(dir: string, scopeDefault: string, name?: string) {
    this.dir = path.resolve(dir);
    this.scopeDefault = scopeDefault;
    this.name = name ?? scopeDefault.replace(/^project:/, '');
  }

  get exists(): boolean {
    return fs.existsSync(path.join(this.dir, 'manifest.json'));
  }

  get recordsDir(): string {
    return path.join(this.dir, 'records');
  }
  get journalDir(): string {
    return path.join(this.dir, 'journal');
  }
  get proposalsDir(): string {
    return path.join(this.dir, 'proposals');
  }
  get inboxDir(): string {
    return path.join(this.dir, 'inbox');
  }
  get cacheDir(): string {
    return path.join(this.dir, 'cache');
  }
  get indexFile(): string {
    return path.join(this.dir, 'index.sqlite');
  }
  get profileFile(): string {
    return path.join(this.dir, 'profile.md');
  }

  init(opts: StoreInitOptions = {}): void {
    fs.mkdirSync(this.recordsDir, { recursive: true });
    fs.mkdirSync(this.journalDir, { recursive: true });
    fs.mkdirSync(this.proposalsDir, { recursive: true });
    fs.mkdirSync(this.inboxDir, { recursive: true });
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const manifestFile = path.join(this.dir, 'manifest.json');
    if (!fs.existsSync(manifestFile)) {
      fs.writeFileSync(
        manifestFile,
        JSON.stringify(
          {
            schema: SCHEMA_VERSION,
            name: opts.name ?? this.name,
            kind: opts.kind ?? (this.scopeDefault === 'global' ? 'global' : 'project'),
            created_at: nowIso(),
          },
          null,
          2,
        ) + '\n',
        'utf8',
      );
    }
    const gitignore = path.join(this.dir, '.gitignore');
    if (!fs.existsSync(gitignore)) {
      fs.writeFileSync(gitignore, 'index.sqlite\nindex.sqlite-*\ncache/\n*.lock\ninbox/processed/\n', 'utf8');
    }
  }

  assertExists(): void {
    if (!this.exists) {
      throw new Error(`记忆库尚未创建：${this.dir}。首次写入会自动初始化，或手动运行 dn init${this.scopeDefault === 'global' ? ' --global' : ''}`);
    }
  }

  recordPath(id: string): string {
    if (!ID_RE.test(id)) throw new Error(`非法记忆 id：${id}`);
    return path.join(this.recordsDir, `${id}.md`);
  }

  listRecords(): MemoryRecord[] {
    if (!fs.existsSync(this.recordsDir)) return [];
    const out: MemoryRecord[] = [];
    for (const name of fs.readdirSync(this.recordsDir)) {
      if (!name.endsWith('.md')) continue;
      try {
        const rec = markdownToRecord(fs.readFileSync(path.join(this.recordsDir, name), 'utf8'));
        if (rec) out.push(rec);
      } catch {
        // skip unreadable record
      }
    }
    out.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    return out;
  }

  getRecord(id: string): MemoryRecord | null {
    const p = this.recordPath(id);
    if (!fs.existsSync(p)) return null;
    return markdownToRecord(fs.readFileSync(p, 'utf8'));
  }

  writeRecord(rec: MemoryRecord): void {
    fs.mkdirSync(this.recordsDir, { recursive: true });
    fs.writeFileSync(this.recordPath(rec.id), recordToMarkdown(rec), 'utf8');
  }

  deleteRecord(id: string): void {
    const p = this.recordPath(id);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  appendJournal(event: Omit<JournalEvent, 'ts'> & { ts?: string }): void {
    fs.mkdirSync(this.journalDir, { recursive: true });
    const ts = event.ts ?? nowIso();
    const file = path.join(this.journalDir, `${ts.slice(0, 7)}.jsonl`);
    fs.appendFileSync(file, JSON.stringify({ ts, ...event }) + '\n', 'utf8');
  }

  readJournal(limit = 100): JournalEvent[] {
    if (!fs.existsSync(this.journalDir)) return [];
    const files = fs
      .readdirSync(this.journalDir)
      .filter((f) => f.endsWith('.jsonl'))
      .sort()
      .reverse();
    const out: JournalEvent[] = [];
    for (const f of files) {
      const lines = fs.readFileSync(path.join(this.journalDir, f), 'utf8').split('\n').filter(Boolean).reverse();
      for (const line of lines) {
        try {
          out.push(JSON.parse(line) as JournalEvent);
          if (out.length >= limit) return out;
        } catch {
          // ignore malformed line
        }
      }
    }
    return out;
  }

  listProposals(): Proposal[] {
    if (!fs.existsSync(this.proposalsDir)) return [];
    const out: Proposal[] = [];
    for (const name of fs.readdirSync(this.proposalsDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        out.push(JSON.parse(fs.readFileSync(path.join(this.proposalsDir, name), 'utf8')) as Proposal);
      } catch {
        // ignore
      }
    }
    out.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    return out;
  }

  createProposal(input: Omit<Proposal, 'id' | 'schema' | 'created_at' | 'status'>): Proposal {
    fs.mkdirSync(this.proposalsDir, { recursive: true });
    const p: Proposal = {
      id: newId('prop'),
      schema: SCHEMA_VERSION,
      created_at: nowIso(),
      status: 'pending',
      ...input,
    };
    fs.writeFileSync(path.join(this.proposalsDir, `${p.id}.json`), JSON.stringify(p, null, 2) + '\n', 'utf8');
    this.appendJournal({ op: 'proposal_create', id: p.id, data: { type: p.type, origin: p.origin } });
    return p;
  }

  removeProposal(id: string): void {
    if (!ID_RE.test(id)) throw new Error(`非法提案 id：${id}`);
    const p = path.join(this.proposalsDir, `${id}.json`);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  readProfile(): string {
    try {
      return fs.readFileSync(this.profileFile, 'utf8');
    } catch {
      return '';
    }
  }

  writeProfile(content: string): void {
    fs.writeFileSync(this.profileFile, content, 'utf8');
  }

  touch(): void {
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(path.join(this.cacheDir, 'last-activity'), String(Date.now()), 'utf8');
    } catch {
      // best effort
    }
  }

  lastActivity(): number {
    try {
      return Number(fs.readFileSync(path.join(this.cacheDir, 'last-activity'), 'utf8')) || 0;
    } catch {
      return 0;
    }
  }

  readCache(key: string): string | null {
    try {
      return fs.readFileSync(path.join(this.cacheDir, `${key}.txt`), 'utf8');
    } catch {
      return null;
    }
  }

  writeCache(key: string, value: string): void {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.writeFileSync(path.join(this.cacheDir, `${key}.txt`), value, 'utf8');
  }
}

export interface AppContext {
  cwd: string;
  repoRoot: string;
  isRepo: boolean;
  projectDir: string;
  globalDir: string;
  config: import('./paths.js').NebulaConfig;
}

export function storeFor(dir: string, kind: 'project' | 'global'): Store {
  if (kind === 'global') return new Store(dir, 'global', 'global');
  const name = path.basename(path.dirname(dir));
  return new Store(dir, `project:${name}`, name);
}
