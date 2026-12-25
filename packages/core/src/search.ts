import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Store } from './store.js';
import type { Kind, MemoryRecord, Status } from './types.js';

export interface SearchOptions {
  query: string;
  kinds?: Kind[];
  statuses?: Status[];
  asOf?: string;
  limit?: number;
  includePrivate?: boolean;
  now?: Date;
}

export interface SearchHit {
  record: MemoryRecord;
  score: number;
  relevance: number;
  recency: number;
  snippet: string;
}

const DAY_MS = 86_400_000;

function termsOf(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[\s,，、;；]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function fingerprintOf(store: Store): string {
  const dir = store.recordsDir;
  if (!fs.existsSync(dir)) return 'empty';
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
  const h = createHash('sha1');
  for (const f of files) {
    try {
      const st = fs.statSync(`${dir}/${f}`);
      h.update(`${f}:${st.mtimeMs}:${st.size}\n`);
    } catch {
      // ignore disappearing files
    }
  }
  return `${files.length}:${h.digest('hex')}`;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS docs (
      id TEXT PRIMARY KEY,
      title TEXT,
      body TEXT,
      tags TEXT,
      kind TEXT,
      status TEXT,
      scope TEXT,
      created_at TEXT,
      valid_from TEXT,
      valid_to TEXT,
      importance REAL,
      confidence REAL
    );
  `);
  try {
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(id UNINDEXED, title, body, tags, tokenize='trigram');`,
    );
  } catch {
    // Trigram tokenizer unavailable: fall back to unicode61; short CJK terms use LIKE/docs scan.
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(id UNINDEXED, title, body, tags, tokenize='unicode61');`);
  }
}

/** Rebuild the derived SQLite FTS5 index if the record files changed. */
export function refreshIndex(store: Store): void {
  if (!store.exists) return;
  const fp = fingerprintOf(store);
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(store.indexFile);
    initSchema(db);
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('fingerprint') as { value?: string } | undefined;
    if (row?.value === fp) {
      db.close();
      return;
    }
    const records = store.listRecords();
    db.exec('BEGIN');
    try {
      db.exec('DELETE FROM docs');
      db.exec('DELETE FROM fts');
      const insDoc = db.prepare(
        'INSERT INTO docs (id,title,body,tags,kind,status,scope,created_at,valid_from,valid_to,importance,confidence) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      );
      const insFts = db.prepare('INSERT INTO fts (id,title,body,tags) VALUES (?,?,?,?)');
      for (const r of records) {
        insDoc.run(
          r.id,
          r.title,
          r.body,
          r.tags.join(' '),
          r.kind,
          r.status,
          r.scope,
          r.created_at,
          r.valid_from,
          r.valid_to,
          r.importance,
          r.confidence,
        );
        insFts.run(r.id, r.title, r.body, r.tags.join(' '));
      }
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
        'fingerprint',
        fp,
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    db.close();
  } catch {
    try {
      db?.close();
    } catch {
      // ignore
    }
    // Corrupt index: rebuild from scratch on next call.
    try {
      if (fs.existsSync(store.indexFile)) fs.unlinkSync(store.indexFile);
    } catch {
      // ignore
    }
  }
}

function candidateIdsFromFts(store: Store, terms: string[]): Set<string> | null {
  const longTerms = terms.filter((t) => t.length >= 3);
  if (longTerms.length === 0) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(store.indexFile);
    const match = longTerms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ');
    const rows = db.prepare('SELECT id FROM fts WHERE fts MATCH ?').all(match) as { id: string }[];
    return new Set(rows.map((r) => r.id));
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

function eligibility(rec: MemoryRecord, opts: SearchOptions, now: Date): boolean {
  if (!opts.includePrivate && rec.sensitivity === 'private') return false;
  if (opts.kinds?.length && !opts.kinds.includes(rec.kind)) return false;
  if (opts.statuses?.length && !opts.statuses.includes(rec.status)) return false;
  if (rec.status === 'archived') return false;

  if (opts.asOf) {
    const at = new Date(opts.asOf).getTime();
    if (Number.isNaN(at)) return false;
    if (new Date(rec.created_at).getTime() > at) return false;
    if (new Date(rec.valid_from).getTime() > at) return false;
    if (rec.valid_to && new Date(rec.valid_to).getTime() <= at) return false;
    if (rec.status === 'pending_review' && !opts.statuses?.length) return false;
    return true;
  }

  if (opts.statuses?.length) return opts.statuses.includes(rec.status);
  return rec.status === 'active';
}

function scoreRecord(rec: MemoryRecord, terms: string[], now: Date): { score: number; relevance: number; recency: number } {
  const title = rec.title.toLowerCase();
  const body = rec.body.toLowerCase();
  const tags = rec.tags.join(' ').toLowerCase();
  let raw = 0;
  for (const t of terms) {
    let termScore = 0;
    if (title.includes(t)) termScore += 3;
    if (tags.includes(t)) termScore += 2;
    let idx = body.indexOf(t);
    let bodyHits = 0;
    while (idx !== -1 && bodyHits < 3) {
      bodyHits++;
      idx = body.indexOf(t, idx + t.length);
    }
    termScore += Math.min(bodyHits, 3);
    raw += termScore;
  }
  const relevance = terms.length === 0 ? 0 : Math.min(1, raw / (terms.length * 6));
  const ageDays = Math.max(0, (now.getTime() - new Date(rec.created_at).getTime()) / DAY_MS);
  const recency = Math.exp(-ageDays / 180);
  const score = (0.6 * relevance + 0.25 * recency + 0.15 * (rec.importance / 5)) * rec.confidence;
  return { score, relevance, recency };
}

function snippetOf(rec: MemoryRecord, terms: string[]): string {
  const body = rec.body.replace(/\s+/g, ' ').trim();
  if (!body) return '';
  const lower = body.toLowerCase();
  let idx = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i !== -1 && (idx === -1 || i < idx)) idx = i;
  }
  const start = Math.max(0, idx === -1 ? 0 : idx - 30);
  const end = Math.min(body.length, start + 120);
  return `${start > 0 ? '…' : ''}${body.slice(start, end)}${end < body.length ? '…' : ''}`;
}

export function searchStore(store: Store, opts: SearchOptions): SearchHit[] {
  if (!store.exists) return [];
  const query = opts.query.trim();
  if (!query) return [];
  refreshIndex(store);
  const terms = termsOf(query);
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 8;

  let candidates: Set<string> | null = candidateIdsFromFts(store, terms);
  let hits: SearchHit[] = [];
  const all = store.listRecords();

  const evaluate = (records: MemoryRecord[], requireAllTerms: boolean): SearchHit[] => {
    const out: SearchHit[] = [];
    for (const rec of records) {
      if (!eligibility(rec, opts, now)) continue;
      if (requireAllTerms) {
        const hay = `${rec.title} ${rec.body} ${rec.tags.join(' ')}`.toLowerCase();
        if (!terms.every((t) => hay.includes(t))) continue;
      }
      const s = scoreRecord(rec, terms, now);
      if (s.relevance <= 0) continue;
      out.push({ record: rec, score: s.score, relevance: s.relevance, recency: s.recency, snippet: snippetOf(rec, terms) });
    }
    return out;
  };

  if (candidates) {
    const filtered = all.filter((r) => candidates!.has(r.id));
    hits = evaluate(filtered, true);
  } else {
    hits = evaluate(all, true);
  }
  // Fallback: AND produced nothing (e.g. short CJK term not indexed) → try OR/substring scan.
  if (hits.length === 0) {
    hits = evaluate(all, false);
  }
  hits.sort((a, b) => b.score - a.score || b.record.importance - a.record.importance);
  return hits.slice(0, limit);
}

export function searchStores(stores: Store[], opts: SearchOptions): (SearchHit & { storeDir: string })[] {
  const limit = opts.limit ?? 8;
  const all: (SearchHit & { storeDir: string })[] = [];
  for (const s of stores) {
    for (const h of searchStore(s, { ...opts, limit })) all.push({ ...h, storeDir: s.dir });
  }
  all.sort((a, b) => b.score - a.score || new Date(b.record.created_at).getTime() - new Date(a.record.created_at).getTime());
  const seen = new Set<string>();
  const out: (SearchHit & { storeDir: string })[] = [];
  for (const h of all) {
    if (seen.has(h.record.id)) continue;
    seen.add(h.record.id);
    out.push(h);
    if (out.length >= limit) break;
  }
  return out;
}
