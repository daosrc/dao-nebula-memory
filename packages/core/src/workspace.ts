import fs from 'node:fs';
import path from 'node:path';
import {
  findRepoRoot,
  globalMemoryDir,
  isInitialized,
  projectMemoryDir,
  readConfig,
  registerProject,
  slugify,
  type NebulaConfig,
} from './paths.js';
import { Store, storeFor } from './store.js';

export type StoreSelector = 'all' | 'project' | 'global';

export interface NebulaWorkspace {
  cwd: string;
  repoRoot: string;
  isRepo: boolean;
  projectDir: string;
  globalDir: string;
  config: NebulaConfig;
  projectStore: Store;
  globalStore: Store;
}

function canonicalPath(p: string): string {
  let cur = path.resolve(p);
  const tail: string[] = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  try {
    cur = fs.realpathSync(cur);
  } catch {
    // keep resolved path
  }
  return path.join(cur, ...tail);
}

export function openWorkspace(cwd: string = process.cwd()): NebulaWorkspace {
  const { root, isRepo } = findRepoRoot(cwd);
  const globalDir = globalMemoryDir();
  let projectDir = projectMemoryDir(cwd);
  let projectStore: Store;
  if (canonicalPath(projectDir) === canonicalPath(globalDir)) {
    // 非 git 目录且工作目录恰好是家目录（或 DAO_NEBULA_GLOBAL_DIR 指向同一处）时，
    // <cwd>/.dao-nebula 会与全局库 ~/.dao-nebula 重合。把项目库挪到全局目录下的独立子库，避免两个作用域互相污染。
    const name = path.basename(root) || 'project';
    projectDir = path.join(globalDir, 'projects', slugify(name));
    projectStore = new Store(projectDir, `project:${name}`, name);
  } else {
    projectStore = storeFor(projectDir, 'project');
  }
  const globalStore = new Store(globalDir, 'global', 'global');
  return {
    cwd,
    repoRoot: root,
    isRepo,
    projectDir,
    globalDir,
    config: readConfig(),
    projectStore,
    globalStore,
  };
}

export function projectInitialized(ws: NebulaWorkspace): boolean {
  return isInitialized(ws.projectDir);
}

export function globalInitialized(ws: NebulaWorkspace): boolean {
  return isInitialized(ws.globalDir);
}

export function ensureProject(ws: NebulaWorkspace): Store {
  if (!ws.projectStore.exists) {
    ws.projectStore.init({ name: path.basename(ws.repoRoot), kind: 'project' });
  }
  registerProject(ws.repoRoot);
  return ws.projectStore;
}

export function ensureGlobal(ws: NebulaWorkspace): Store {
  if (!ws.globalStore.exists) ws.globalStore.init({ name: 'global', kind: 'global' });
  return ws.globalStore;
}

export function readStores(ws: NebulaWorkspace, selector: StoreSelector = 'all'): Store[] {
  const out: Store[] = [];
  if ((selector === 'all' || selector === 'project') && ws.projectStore.exists) out.push(ws.projectStore);
  if ((selector === 'all' || selector === 'global') && ws.globalStore.exists) out.push(ws.globalStore);
  return out;
}

/** Resolve the store to write to. Default: project store (auto-initialized). */
export function writeStore(ws: NebulaWorkspace, scope?: 'project' | 'global'): Store {
  if (scope === 'global') return ensureGlobal(ws);
  return ensureProject(ws);
}

export function allWritableStores(ws: NebulaWorkspace): Store[] {
  const stores: Store[] = [];
  if (ws.projectStore.exists) stores.push(ws.projectStore);
  if (ws.globalStore.exists) stores.push(ws.globalStore);
  return stores;
}
