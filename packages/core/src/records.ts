import { newId, nowIso } from './ids.js';
import { createRecord } from './store.js';
import type { Store } from './store.js';
import type { MemoryRecord, NewRecordInput } from './types.js';

export interface OpOptions {
  actor?: string;
}

export function addRecord(store: Store, input: NewRecordInput, opts: OpOptions & { scope?: string } = {}): MemoryRecord {
  const rec = createRecord(input, opts.scope ?? store.scopeDefault);
  store.writeRecord(rec);
  store.appendJournal({
    op: 'add',
    id: rec.id,
    actor: opts.actor,
    data: {
      kind: rec.kind,
      scope: rec.scope,
      title: rec.title,
      importance: rec.importance,
      redacted: rec.redaction.redacted,
    },
  });
  store.touch();
  return rec;
}

export function supersedeRecord(
  store: Store,
  oldId: string,
  input: NewRecordInput,
  opts: OpOptions & { reason?: string } = {},
): { old: MemoryRecord; next: MemoryRecord } {
  const old = store.getRecord(oldId);
  if (!old) throw new Error(`未找到记忆 ${oldId}`);
  if (old.status === 'superseded' && old.superseded_by) {
    throw new Error(`记忆 ${oldId} 已被 ${old.superseded_by} 替代；请对最新条目执行 supersede`);
  }
  const next = createRecord(
    {
      ...input,
      // 未显式给出的字段继承旧条目，避免 supersede 后丢失类型/标签/重要度
      title: input.title ?? old.title,
      kind: input.kind ?? old.kind,
      tags: input.tags ?? old.tags,
      importance: input.importance ?? old.importance,
      status: input.status ?? 'active',
      supersedes: [...new Set([...(input.supersedes ?? []), oldId])],
    },
    old.scope,
  );
  const ts = nowIso();
  store.writeRecord(next);
  old.status = 'superseded';
  old.superseded_by = next.id;
  old.valid_to = next.valid_from;
  old.updated_at = ts;
  store.writeRecord(old);
  store.appendJournal({
    op: 'supersede',
    id: oldId,
    actor: opts.actor,
    data: { new: next.id, reason: opts.reason ?? '', title: next.title, redacted: next.redaction.redacted },
  });
  store.touch();
  return { old, next };
}

export function archiveRecord(store: Store, id: string, opts: OpOptions & { reason?: string } = {}): MemoryRecord {
  const rec = store.getRecord(id);
  if (!rec) throw new Error(`未找到记忆 ${id}`);
  rec.status = 'archived';
  rec.updated_at = nowIso();
  store.writeRecord(rec);
  store.appendJournal({ op: 'archive', id, actor: opts.actor, data: { reason: opts.reason ?? '' } });
  store.touch();
  return rec;
}

export function approveRecord(store: Store, id: string, opts: OpOptions = {}): MemoryRecord {
  const rec = store.getRecord(id);
  if (!rec) throw new Error(`未找到记忆 ${id}`);
  if (rec.status !== 'pending_review') throw new Error(`记忆 ${id} 不在待审核状态`);
  rec.status = 'active';
  rec.updated_at = nowIso();
  store.writeRecord(rec);
  store.appendJournal({ op: 'approve', id, actor: opts.actor });
  store.touch();
  return rec;
}

export function rejectRecord(store: Store, id: string, opts: OpOptions & { reason?: string } = {}): void {
  const rec = store.getRecord(id);
  if (!rec) throw new Error(`未找到记忆 ${id}`);
  if (rec.status !== 'pending_review') throw new Error(`记忆 ${id} 不在待审核状态`);
  store.deleteRecord(id);
  store.appendJournal({ op: 'reject', id, actor: opts.actor, data: { title: rec.title, reason: opts.reason ?? '' } });
  store.touch();
}

export function setPinned(store: Store, id: string, pinned: boolean, opts: OpOptions = {}): MemoryRecord {
  const rec = store.getRecord(id);
  if (!rec) throw new Error(`未找到记忆 ${id}`);
  rec.pinned = pinned;
  rec.updated_at = nowIso();
  store.writeRecord(rec);
  store.appendJournal({ op: pinned ? 'pin' : 'unpin', id, actor: opts.actor });
  store.touch();
  return rec;
}

export function setStatus(store: Store, id: string, status: MemoryRecord['status'], opts: OpOptions = {}): MemoryRecord {
  const rec = store.getRecord(id);
  if (!rec) throw new Error(`未找到记忆 ${id}`);
  rec.status = status;
  rec.updated_at = nowIso();
  store.writeRecord(rec);
  store.appendJournal({ op: 'status', id, actor: opts.actor, data: { status } });
  store.touch();
  return rec;
}

/** Full supersede chain (oldest → newest) containing the record. */
export function historyRecords(store: Store, id: string): MemoryRecord[] {
  const seen = new Map<string, MemoryRecord>();
  const start = store.getRecord(id);
  if (!start) throw new Error(`未找到记忆 ${id}`);
  seen.set(start.id, start);
  const visitBack = (curId: string): void => {
    for (const prevId of store.getRecord(curId)?.supersedes ?? []) {
      if (seen.has(prevId)) continue;
      const prev = store.getRecord(prevId);
      if (!prev) continue;
      seen.set(prev.id, prev);
      visitBack(prev.id);
    }
  };
  visitBack(id);
  let current: MemoryRecord | undefined = start;
  while (current?.superseded_by) {
    const nxtId: string = current.superseded_by;
    if (seen.has(nxtId)) break;
    const nxt = store.getRecord(nxtId);
    if (!nxt) break;
    seen.set(nxt.id, nxt);
    current = nxt;
  }
  return [...seen.values()].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
}

export function findRecordInStores(stores: Store[], id: string): { store: Store; record: MemoryRecord } | null {
  for (const s of stores) {
    try {
      const r = s.getRecord(id);
      if (r) return { store: s, record: r };
    } catch {
      // invalid id shape
    }
  }
  return null;
}

export function newProposalId(): string {
  return newId('prop');
}
