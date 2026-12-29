// Snapshots a local Dao Nebula store into a SANITIZED, graph-only data file for the promo site.
// All record IDs, labels, tag names, session names and timestamps are replaced/dropped.
// Usage: node --disable-warning=ExperimentalWarning site/scripts/snapshot-graph.mjs <store-dir> [name]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, buildGraph } from '../../packages/core/dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const storeDir = process.argv[2];
if (!storeDir) {
  console.error('用法: node --disable-warning=ExperimentalWarning site/scripts/snapshot-graph.mjs <store-dir> [name]');
  process.exit(1);
}
const sourceName = process.argv[3] || path.basename(path.dirname(path.resolve(storeDir)));

const store = new Store(path.resolve(storeDir), `project:${sourceName}`, sourceName);
const graph = buildGraph([store]);

const KIND_LABELS = {
  fact: '事实', decision: '决策', preference: '偏好', constraint: '约束',
  pitfall: '踩坑', procedure: '流程', handoff: '交接', episode: '情景', note: '笔记',
};
const pad = (n, width = 4) => String(n).padStart(width, '0');

// 1) Map every original tag name to an opaque alias. Nebula.js locates tag hubs with `tag:${tagName}`
//    (using record.tags), so keep that internal convention while dropping the original tag text.
const tagAlias = new Map();
let tagSeq = 0;
for (const raw of graph.nodes) {
  if (raw.type !== 'tag') continue;
  const name = raw.id.startsWith('tag:') ? raw.id.slice(4) : raw.label.replace(/^#/, '');
  tagAlias.set(name, `t-${pad(++tagSeq, 2)}`);
}

// 2) Rebuild nodes with anonymous IDs/labels and only fields needed for rendering.
const idMap = new Map();
const rawLabels = [];
const nodes = [];
let recordSeq = 0;
let privateSeq = 0;
let sessionSeq = 0;
const kindSeq = {};

for (const raw of graph.nodes) {
  if (raw.type === 'tag') {
    const name = raw.id.startsWith('tag:') ? raw.id.slice(4) : raw.label.replace(/^#/, '');
    const alias = tagAlias.get(name);
    const newId = `tag:${alias}`;
    idMap.set(raw.id, newId);
    nodes.push({ id: newId, type: 'tag', label: `标签 #${alias.slice(2)}` });
    rawLabels.push(raw.label);
    continue;
  }

  if (raw.type === 'session') {
    sessionSeq += 1;
    const newId = `session:s-${pad(sessionSeq, 3)}`;
    idMap.set(raw.id, newId);
    nodes.push({ id: newId, type: 'session', label: `会话 #${pad(sessionSeq, 3)}` });
    rawLabels.push(raw.label);
    continue;
  }

  if (raw.type === 'record') {
    recordSeq += 1;
    const newId = `mem-a${pad(recordSeq, 4)}`;
    idMap.set(raw.id, newId);
    const isPrivate = raw.sensitivity === 'private';
    let label;
    if (isPrivate) {
      privateSeq += 1;
      label = `🔒 私密条目 #${pad(privateSeq, 3)}`;
    } else {
      const kind = raw.kind || 'note';
      kindSeq[kind] = (kindSeq[kind] || 0) + 1;
      label = `${KIND_LABELS[kind] || '记忆'} #${pad(kindSeq[kind])}`;
    }
    const tags = isPrivate
      ? []
      : [...new Set((raw.tags || []).map((t) => tagAlias.get(t)).filter(Boolean))];
    nodes.push({
      id: newId,
      type: 'record',
      label,
      kind: raw.kind,
      status: raw.status,
      importance: raw.importance,
      pinned: Boolean(raw.pinned),
      sensitivity: isPrivate ? 'private' : 'internal',
      tags,
    });
    rawLabels.push(raw.label);
    continue;
  }
}

// 3) Rebuild edges against the anonymous IDs.
const rawIds = graph.edges.map((e) => e.id).filter(Boolean);
const edges = [];
let edgeSeq = 0;
for (const edge of graph.edges) {
  const source = idMap.get(edge.source);
  const target = idMap.get(edge.target);
  if (!source || !target) continue;
  edges.push({ id: `e-${pad(++edgeSeq)}`, source, target, type: edge.type });
}

const snapshot = {
  source: 'dao-graph-test',
  sanitized: true,
  graph: {
    nodes,
    edges,
    // Counts only; dao-graph-test exposes records/tags/sessions/pending, all safe aggregate numbers.
    stats: {
      records: graph.stats.records,
      tags: graph.stats.tags,
      sessions: graph.stats.sessions,
      pending: graph.stats.pending,
    },
  },
};
const payload = `// Generated SANITIZED snapshot for the promo site from the "${sourceName}" store.\n// Node IDs, labels, tag names, session names and timestamps are anonymized/dropped. Do not edit by hand.\nwindow.NEBULA_GRAPH = ${JSON.stringify(snapshot)};\n`;

// 4) Guard: none of the original identifying labels, IDs, tag names or session names may appear in the output.
//    Tokens are checked in the form they would leak (e.g. "#tag" / "tag:name"), and generic
//    structural vocabulary that the snapshot itself must contain is skipped to avoid false positives.
const STRUCTURAL = new Set([
  'graph', 'review', 'note', 'session', 'tag', 'record', 'supersede',
  'active', 'pending_review', 'superseded', 'archived',
  'fact', 'decision', 'preference', 'constraint', 'pitfall', 'procedure', 'handoff', 'episode',
  'internal', 'private', 'public',
]);
const forbidden = new Set();
const addForbidden = (value) => {
  const s = String(value || '').trim();
  if (s.length < 4) return;
  if (STRUCTURAL.has(s.toLowerCase())) return;
  forbidden.add(s);
};
for (const raw of graph.nodes) {
  if (raw.type === 'record') {
    const label = String(raw.label || '').trim();
    if (!label.startsWith('🔒')) addForbidden(label);
    addForbidden(raw.id);
  } else if (raw.type === 'session') {
    addForbidden(raw.label);
    addForbidden(raw.id);
  } else if (raw.type === 'tag') {
    const name = raw.id.startsWith('tag:') ? raw.id.slice(4) : raw.label.replace(/^#/, '');
    addForbidden(name);
    if (name.length >= 2) { addForbidden(`#${name}`); addForbidden(`tag:${name}`); }
  }
}
for (const id of rawIds) addForbidden(id);
// Only inspect snapshot string values (not JSON keys or the header), so generic words such as
// "node"/"note" cannot mask a real leak or trigger a false positive.
const valueBlob = (() => {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(snapshot);
  return out.join('\n');
})();
const leaked = [...forbidden].filter((s) => valueBlob.includes(s));
if (leaked.length) {
  console.error(`脱敏校验失败：快照里仍出现 ${leaked.length} 个原始片段，已中止写入。`);
  process.exit(1);
}
// Also guard against common secret patterns slipping in through any future field.
const secretPattern = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk|ghp|gho|ghs|glpat|AKIA)[-_A-Za-z0-9]{10,}\b|Bearer\s+[A-Za-z0-9._-]{12,})/;
if (secretPattern.test(payload)) {
  console.error('脱敏校验失败：快照里匹配到疑似密钥模式，已中止写入。');
  process.exit(1);
}

const out = path.join(repoRoot, 'site/assets/graph-data.js');
fs.writeFileSync(out, payload, 'utf8');
const hiddenPrivate = nodes.filter((n) => n.type === 'record' && n.sensitivity === 'private').length;
console.log(`Wrote sanitized ${out} (${(Buffer.byteLength(payload) / 1024).toFixed(0)} KB): ${graph.stats.records} records (${hiddenPrivate} private placeholder), ${graph.stats.tags} tags, ${graph.stats.sessions} sessions, ${edges.length} edges; leak check passed (${forbidden.size} raw tokens checked).`);
