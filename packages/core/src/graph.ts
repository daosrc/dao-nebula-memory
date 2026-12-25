import type { Store } from './store.js';
import type { Kind, Sensitivity, Status } from './types.js';

export interface RecordGraphNode {
  id: string;
  type: 'record';
  label: string;
  kind: Kind;
  status: Status;
  scope: string;
  importance: number;
  confidence: number;
  created_at: string;
  updated_at: string;
  valid_from: string;
  valid_to: string | null;
  pinned: boolean;
  sensitivity: Sensitivity;
  redacted: boolean;
  tags: string[];
  store: string;
}

export interface TagGraphNode {
  id: string;
  type: 'tag';
  label: string;
}

export interface SessionGraphNode {
  id: string;
  type: 'session';
  label: string;
}

export type GraphNode = RecordGraphNode | TagGraphNode | SessionGraphNode;

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: 'supersedes' | 'tag' | 'session';
}

export interface MemoryGraph {
  generatedAt: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: { records: number; tags: number; sessions: number; pending: number };
}

function shortRef(ref: string): string {
  return ref.length > 14 ? `${ref.slice(0, 10)}…` : ref;
}

export function buildGraph(stores: Store[]): MemoryGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const seenRecord = new Set<string>();
  const records = [];
  for (const store of stores) {
    for (const r of store.listRecords()) {
      if (seenRecord.has(r.id)) continue;
      seenRecord.add(r.id);
      records.push({ r, storeName: store.name });
    }
  }

  const recordIds = new Set(records.map((x) => x.r.id));
  const tagCounts = new Map<string, number>();
  const sessionGroups = new Map<string, { id: string; created_at: string }[]>();

  for (const { r, storeName } of records) {
    const isPrivate = r.sensitivity === 'private';
    nodes.push({
      id: r.id,
      type: 'record',
      label: isPrivate ? '🔒 私密条目' : r.title,
      kind: r.kind,
      status: r.status,
      scope: r.scope,
      importance: r.importance,
      confidence: r.confidence,
      created_at: r.created_at,
      updated_at: r.updated_at,
      valid_from: r.valid_from,
      valid_to: r.valid_to,
      pinned: r.pinned,
      sensitivity: r.sensitivity,
      redacted: r.redaction.redacted,
      tags: isPrivate ? [] : r.tags,
      store: storeName,
    });
    if (!isPrivate) {
      for (const t of r.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      if (r.source?.ref) {
        const arr = sessionGroups.get(r.source.ref) ?? [];
        arr.push({ id: r.id, created_at: r.created_at });
        sessionGroups.set(r.source.ref, arr);
      }
    }
  }

  // Supersede chains (new → old)
  for (const { r } of records) {
    for (const oldId of r.supersedes) {
      if (!recordIds.has(oldId)) continue;
      edges.push({ id: `sup:${r.id}:${oldId}`, source: r.id, target: oldId, type: 'supersedes' });
    }
    if (r.superseded_by && recordIds.has(r.superseded_by)) {
      const eid = `sup:${r.superseded_by}:${r.id}`;
      if (!edges.some((e) => e.id === eid)) {
        edges.push({ id: eid, source: r.superseded_by, target: r.id, type: 'supersedes' });
      }
    }
  }

  // Tag hubs for tags used at least twice
  for (const [tag, count] of tagCounts) {
    if (count < 2) continue;
    const tagId = `tag:${tag}`;
    nodes.push({ id: tagId, type: 'tag', label: `#${tag}` });
    for (const { r } of records) {
      if (r.sensitivity === 'private') continue;
      if (r.tags.includes(tag)) {
        edges.push({ id: `tag:${r.id}:${tag}`, source: r.id, target: tagId, type: 'tag' });
      }
    }
  }

  // Session hubs for source.ref shared by >= 2 records
  let sessionNodes = 0;
  for (const [ref, arr] of sessionGroups) {
    if (arr.length < 2) continue;
    const sessionId = `session:${ref}`;
    nodes.push({ id: sessionId, type: 'session', label: shortRef(ref) });
    sessionNodes++;
    for (const item of arr) {
      edges.push({ id: `session:${item.id}:${ref}`, source: item.id, target: sessionId, type: 'session' });
    }
  }

  const stats = {
    records: records.length,
    tags: nodes.filter((n) => n.type === 'tag').length,
    sessions: sessionNodes,
    pending: records.filter((x) => x.r.status === 'pending_review').length,
  };
  return { generatedAt: new Date().toISOString(), nodes, edges, stats };
}
