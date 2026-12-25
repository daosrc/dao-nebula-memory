import fs from 'node:fs';
import path from 'node:path';
import { updateProfile } from './consolidate.js';
import { refreshIndex } from './search.js';
import { markdownToRecord, normalizeTags, recordToMarkdown, titleFromBody } from './store.js';
import type { Store } from './store.js';
import { redactFields } from './redact.js';
import {
  KINDS,
  SCHEMA_VERSION,
  SENSITIVITIES,
  STATUSES,
  type JournalEvent,
  type Kind,
  type MemoryRecord,
  type Sensitivity,
  type Status,
} from './types.js';

export interface BundleManifest {
  kind: 'dao-nebula-memory-bundle';
  schema_version: number;
  exported_at: string;
  scopes: string[];
  counts: { records: number; journal: number };
}

export function exportBundle(stores: Store[], outDir: string): BundleManifest {
  fs.mkdirSync(outDir, { recursive: true });
  const records = new Map<string, MemoryRecord>();
  const journal: JournalEvent[] = [];
  const scopes: string[] = [];
  for (const s of stores) {
    scopes.push(s.scopeDefault);
    for (const r of s.listRecords()) if (!records.has(r.id)) records.set(r.id, r);
    journal.push(...s.readJournal(100_000));
  }
  journal.sort((a, b) => (a.ts < b.ts ? -1 : 1));
  const manifest: BundleManifest = {
    kind: 'dao-nebula-memory-bundle',
    schema_version: SCHEMA_VERSION,
    exported_at: new Date().toISOString(),
    scopes,
    counts: { records: records.size, journal: journal.length },
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(
    path.join(outDir, 'records.jsonl'),
    [...records.values()].map((r) => JSON.stringify(r)).join('\n') + (records.size ? '\n' : ''),
    'utf8',
  );
  fs.writeFileSync(
    path.join(outDir, 'journal.jsonl'),
    journal.map((e) => JSON.stringify(e)).join('\n') + (journal.length ? '\n' : ''),
    'utf8',
  );
  return manifest;
}

const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

function normalizeImportedRecord(raw: unknown): MemoryRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = String(r.id ?? '');
  if (!ID_RE.test(id)) return null;
  const body = typeof r.body === 'string' ? r.body.trim() : '';
  const title = typeof r.title === 'string' && r.title.trim() ? r.title.trim() : titleFromBody(body);
  const redacted = redactFields({
    title,
    body,
    tags: normalizeTags(Array.isArray(r.tags) ? r.tags.map(String) : []),
  });
  const now = new Date().toISOString();
  const createdAt = typeof r.created_at === 'string' ? r.created_at : now;
  const prevFindings =
    r.redaction && typeof r.redaction === 'object' && (r.redaction as { findings?: Record<string, number> }).findings
      ? (r.redaction as { findings: Record<string, number> }).findings
      : {};
  const findings: Record<string, number> = { ...prevFindings };
  for (const [k, v] of Object.entries(redacted.summary.findings)) findings[k] = (findings[k] ?? 0) + v;
  return {
    id,
    schema: SCHEMA_VERSION,
    kind: KINDS.includes(r.kind as Kind) ? (r.kind as Kind) : 'note',
    scope: typeof r.scope === 'string' ? r.scope : 'project',
    status: STATUSES.includes(r.status as Status) ? (r.status as Status) : 'active',
    title: redacted.value.title,
    body: redacted.value.body,
    tags: redacted.value.tags ?? [],
    created_at: createdAt,
    updated_at: typeof r.updated_at === 'string' ? r.updated_at : createdAt,
    valid_from: typeof r.valid_from === 'string' ? r.valid_from : createdAt,
    valid_to: typeof r.valid_to === 'string' ? r.valid_to : null,
    supersedes: Array.isArray(r.supersedes) ? r.supersedes.map(String) : [],
    superseded_by: typeof r.superseded_by === 'string' ? r.superseded_by : null,
    confidence: typeof r.confidence === 'number' ? Math.min(1, Math.max(0, r.confidence)) : 0.8,
    importance: typeof r.importance === 'number' ? Math.min(5, Math.max(1, Math.round(r.importance))) : 3,
    pinned: Boolean(r.pinned),
    source:
      r.source && typeof r.source === 'object'
        ? { type: String((r.source as { type?: unknown }).type ?? 'human'), ref: (r.source as { ref?: string }).ref }
        : { type: 'human' },
    expires_at: typeof r.expires_at === 'string' ? r.expires_at : null,
    sensitivity: SENSITIVITIES.includes(r.sensitivity as Sensitivity) ? (r.sensitivity as Sensitivity) : 'internal',
    redaction: { redacted: Object.keys(findings).length > 0, findings },
  };
}

export interface ImportReport {
  imported: number;
  updated: number;
  skipped: number;
  removed: number;
  redacted: number;
}

export function importBundle(store: Store, dir: string, mode: 'merge' | 'replace' = 'merge'): ImportReport {
  const manifestFile = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) throw new Error(`导入目录缺少 manifest.json：${dir}`);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Partial<BundleManifest>;
  if (manifest.kind && manifest.kind !== 'dao-nebula-memory-bundle') throw new Error('不是 Dao Nebula Memory 交换包');
  if (typeof manifest.schema_version === 'number' && manifest.schema_version > SCHEMA_VERSION) {
    throw new Error(`交换包 schema_version=${manifest.schema_version} 高于当前支持版本 ${SCHEMA_VERSION}`);
  }
  store.init();
  const lines = fs.existsSync(path.join(dir, 'records.jsonl'))
    ? fs.readFileSync(path.join(dir, 'records.jsonl'), 'utf8').split('\n').filter(Boolean)
    : [];
  const report: ImportReport = { imported: 0, updated: 0, skipped: 0, removed: 0, redacted: 0 };
  if (mode === 'replace' && fs.existsSync(store.recordsDir)) {
    for (const f of fs.readdirSync(store.recordsDir)) {
      if (f.endsWith('.md')) {
        fs.unlinkSync(path.join(store.recordsDir, f));
        report.removed++;
      }
    }
  }
  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      report.skipped++;
      continue;
    }
    const rec = normalizeImportedRecord(parsed);
    if (!rec) {
      report.skipped++;
      continue;
    }
    if (rec.redaction.redacted) report.redacted++;
    const existing = store.getRecord(rec.id);
    if (existing && mode === 'merge') {
      if (rec.updated_at > existing.updated_at) {
        store.writeRecord(rec);
        report.updated++;
      } else {
        report.skipped++;
      }
    } else {
      store.writeRecord(rec);
      report.imported++;
    }
  }
  store.appendJournal({
    op: 'import',
    data: { mode, imported: report.imported, updated: report.updated, skipped: report.skipped, redacted: report.redacted },
  });
  store.touch();
  updateProfile(store);
  refreshIndex(store);
  return report;
}

/** Read a single markdown record file (used by tests / debugging). */
export function readMarkdownFile(file: string): MemoryRecord | null {
  return markdownToRecord(fs.readFileSync(file, 'utf8'));
}

export { recordToMarkdown };
