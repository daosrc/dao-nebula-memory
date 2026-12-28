// Snapshots a local Dao Nebula store into a graph-only data file for the promo site.
// Usage: node --disable-warning=ExperimentalWarning site/scripts/snapshot-graph.mjs <store-dir> [name]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, buildGraph } from '../../packages/core/dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const storeDir = process.argv[2];
const name = process.argv[3] || path.basename(path.dirname(path.resolve(storeDir || '.')));
if (!storeDir) {
  console.error('用法: node site/scripts/snapshot-graph.mjs <store-dir> [name]');
  process.exit(1);
}

const store = new Store(path.resolve(storeDir), `project:${name}`, name);
const graph = buildGraph([store]);

// Keep only fields the galaxy renderer needs (no record bodies, details, or full metadata).
const nodes = graph.nodes.map((n) => n.type === 'record'
  ? {
      id: n.id, type: n.type, label: n.label, kind: n.kind, status: n.status,
      importance: n.importance, pinned: n.pinned, sensitivity: n.sensitivity,
      tags: n.tags, created_at: n.created_at, valid_from: n.valid_from, valid_to: n.valid_to,
    }
  : { id: n.id, type: n.type, label: n.label });
const edges = graph.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, type: e.type }));
const snapshot = { generatedAt: graph.generatedAt, store: name, graph: { nodes, edges, stats: graph.stats } };

const out = path.join(repoRoot, 'site/assets/graph-data.js');
const payload = `// Generated snapshot for the promo site from the "${name}" store. Do not edit by hand.\nwindow.NEBULA_GRAPH = ${JSON.stringify(snapshot)};\n`;
fs.writeFileSync(out, payload, 'utf8');
console.log(`Wrote ${out} (${(Buffer.byteLength(payload) / 1024).toFixed(0)} KB): ${graph.stats.records} records, ${graph.stats.tags} tags, ${graph.stats.sessions} sessions, ${graph.stats.pending} pending, ${edges.length} edges`);
