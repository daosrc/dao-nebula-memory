import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function globalMemoryDir(): string {
  return process.env.DAO_NEBULA_GLOBAL_DIR || path.join(os.homedir(), '.dao-nebula');
}

export function findRepoRoot(cwd: string): { root: string; isRepo: boolean } {
  let dir = path.resolve(cwd);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return { root: dir, isRepo: true };
    const parent = path.dirname(dir);
    if (parent === dir) return { root: path.resolve(cwd), isRepo: false };
    dir = parent;
  }
}

export function projectMemoryDir(cwd: string): string {
  const { root } = findRepoRoot(cwd);
  return path.join(root, '.dao-nebula');
}

export function isInitialized(dir: string): boolean {
  return fs.existsSync(path.join(dir, 'manifest.json'));
}

export function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'project';
}

export type LlmMode = 'agent' | 'env';

export interface NebulaConfig {
  idleMinutes: number;
  autoArchiveDays: number;
  /** LLM 整合配置来源：agent = 运行时从当前 Agent 读取（默认，不落盘）；env = DAO_NEBULA_LLM_* 环境变量。 */
  llmMode: LlmMode;
  /** 是否自动应用高置信度、低风险提案，并清理过期/失效/重复提案（默认 true）。 */
  autoApply: boolean;
}

export const DEFAULT_CONFIG: NebulaConfig = {
  idleMinutes: 10,
  autoArchiveDays: 0,
  llmMode: 'agent',
  autoApply: true,
};

export function readConfig(): NebulaConfig {
  const file = path.join(globalMemoryDir(), 'config.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<NebulaConfig>;
    return {
      idleMinutes: typeof raw.idleMinutes === 'number' && raw.idleMinutes >= 0 ? raw.idleMinutes : DEFAULT_CONFIG.idleMinutes,
      autoArchiveDays: typeof raw.autoArchiveDays === 'number' ? raw.autoArchiveDays : DEFAULT_CONFIG.autoArchiveDays,
      llmMode: raw.llmMode === 'env' ? 'env' : 'agent',
      autoApply: typeof raw.autoApply === 'boolean' ? raw.autoApply : DEFAULT_CONFIG.autoApply,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function writeConfig(patch: Partial<NebulaConfig>): NebulaConfig {
  const dir = globalMemoryDir();
  fs.mkdirSync(dir, { recursive: true });
  const next = { ...readConfig(), ...patch };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

export interface RegistryEntry {
  path: string;
  name: string;
  lastSeen: string;
}

export function registryFile(): string {
  return path.join(globalMemoryDir(), 'projects.json');
}

export function readRegistry(): RegistryEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(registryFile(), 'utf8')) as { projects?: RegistryEntry[] };
    return (raw.projects ?? []).filter((p) => p && typeof p.path === 'string');
  } catch {
    return [];
  }
}

export function registerProject(repoRoot: string): void {
  try {
    const dir = globalMemoryDir();
    fs.mkdirSync(dir, { recursive: true });
    const list = readRegistry().filter((p) => p.path !== repoRoot);
    list.push({ path: repoRoot, name: path.basename(repoRoot), lastSeen: new Date().toISOString() });
    fs.writeFileSync(registryFile(), JSON.stringify({ projects: list }, null, 2) + '\n', 'utf8');
  } catch {
    // registry is best-effort
  }
}
