import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { globalMemoryDir } from '@dao-nebula/core';

const PLUGIN_DIR_NAME = 'dao-nebula-memory';
const PLUGIN_CONFIG_ENTRY = `./plugins/${PLUGIN_DIR_NAME}`;

function opencodeDir(): string {
  return process.env.OPENCODE_CONFIG_DIR || path.join(os.homedir(), '.config', 'opencode');
}

function opencodeConfigPath(): string {
  return path.join(opencodeDir(), 'opencode.json');
}

function pluginSourceDir(cliEntry: string): string {
  // plugins ship inside the @dao-nebula/cli package next to dist/ so that
  // `dn plugin install` works both in the repo and from an npm install.
  return path.resolve(path.dirname(cliEntry), '..', 'plugins', 'opencode', PLUGIN_DIR_NAME);
}

function pluginDestDir(): string {
  return path.join(opencodeDir(), 'plugins', PLUGIN_DIR_NAME);
}

function runtimeConfigPath(): string {
  return path.join(globalMemoryDir(), 'opencode-plugin.json');
}

function backupOnce(file: string, suffix: string): string | null {
  if (!fs.existsSync(file)) return null;
  const backup = `${file}.bak-${suffix}`;
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  return fs.existsSync(backup) ? backup : null;
}

function readOpencodeConfig(): Record<string, unknown> {
  const file = opencodeConfigPath();
  if (!fs.existsSync(file)) return {};
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`无法解析 ${file}`);
  return parsed as Record<string, unknown>;
}

function writeOpencodeConfig(data: Record<string, unknown>): void {
  const dir = opencodeDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(opencodeConfigPath(), JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export interface PluginStatus {
  pluginSource: string;
  linked: boolean;
  linkTarget: string | null;
  configFile: string;
  configEntry: boolean;
  runtimeConfig: string;
  runtimeReady: boolean;
  uiAutoStart: false;
}

export function opencodePluginStatus(cliEntry: string): PluginStatus {
  const source = pluginSourceDir(cliEntry);
  const dest = pluginDestDir();
  let linked = false;
  let linkTarget: string | null = null;
  try {
    const stat = fs.lstatSync(dest);
    if (stat.isSymbolicLink()) {
      linkTarget = fs.readlinkSync(dest);
      linked = path.resolve(path.dirname(dest), linkTarget) === source;
    }
  } catch {
    // not installed
  }
  let configEntry = false;
  try {
    const cfg = readOpencodeConfig();
    configEntry = Array.isArray(cfg.plugins) && cfg.plugins.includes(PLUGIN_CONFIG_ENTRY);
  } catch {
    // ignore malformed config
  }
  let runtimeReady = false;
  try {
    const rt = JSON.parse(fs.readFileSync(runtimeConfigPath(), 'utf8')) as { cli?: string; node?: string };
    runtimeReady = Boolean(rt.cli && rt.node && fs.existsSync(rt.cli) && fs.existsSync(rt.node) && fs.existsSync(source));
  } catch {
    // ignore
  }
  return {
    pluginSource: source,
    linked,
    linkTarget,
    configFile: opencodeConfigPath(),
    configEntry,
    runtimeConfig: runtimeConfigPath(),
    runtimeReady,
    uiAutoStart: false,
  };
}

export function installOpencodePlugin(cliEntry: string, opts: { force?: boolean } = {}): string[] {
  const messages: string[] = [];
  const source = pluginSourceDir(cliEntry);
  if (!fs.existsSync(path.join(source, 'index.ts'))) {
    throw new Error(`未找到插件源码 ${source}（请先 pnpm build 并确认在完整仓库中运行）`);
  }
  const ocDir = opencodeDir();
  fs.mkdirSync(path.join(ocDir, 'plugins'), { recursive: true });

  const dest = pluginDestDir();
  let existing: fs.Stats | null = null;
  try {
    existing = fs.lstatSync(dest);
  } catch {
    // not installed
  }
  if (existing?.isSymbolicLink()) {
    const target = path.resolve(path.dirname(dest), fs.readlinkSync(dest));
    if (target === source) {
      messages.push(`插件链接已存在：${dest} → ${source}`);
    } else if (opts.force) {
      fs.unlinkSync(dest);
      fs.symlinkSync(source, dest, 'dir');
      messages.push(`已更新插件链接：${dest} → ${source}`);
    } else {
      throw new Error(`插件链接已指向别处：${dest} → ${target}（加 --force 覆盖）`);
    }
  } else if (existing) {
    if (!opts.force) throw new Error(`${dest} 已存在且不是本插件链接（加 --force 会先备份原目录）`);
    const backup = `${dest}.bak-${Date.now()}`;
    fs.renameSync(dest, backup);
    fs.symlinkSync(source, dest, 'dir');
    messages.push(`已备份原目录到 ${backup}`);
    messages.push(`已创建插件链接：${dest} → ${source}`);
  } else {
    fs.symlinkSync(source, dest, 'dir');
    messages.push(`已创建插件链接：${dest} → ${source}`);
  }

  const cfg = readOpencodeConfig();
  const plugins = Array.isArray(cfg.plugins) ? cfg.plugins.filter((p): p is string => typeof p === 'string') : [];
  if (!plugins.includes(PLUGIN_CONFIG_ENTRY)) {
    const backup = backupOnce(opencodeConfigPath(), 'dao-nebula-plugin');
    if (backup) messages.push(`备份 OpenCode 配置：${backup}`);
    cfg.plugins = [...plugins, PLUGIN_CONFIG_ENTRY];
    writeOpencodeConfig(cfg);
    messages.push(`已把 ${PLUGIN_CONFIG_ENTRY} 加入 ${opencodeConfigPath()} 的 plugins（保留其他插件）`);
  } else {
    messages.push(`OpenCode 配置已包含 ${PLUGIN_CONFIG_ENTRY}`);
  }

  fs.mkdirSync(globalMemoryDir(), { recursive: true });
  fs.writeFileSync(
    runtimeConfigPath(),
    JSON.stringify({ node: process.execPath, cli: cliEntry, plugin: source, installedAt: new Date().toISOString() }, null, 2) +
      '\n',
    'utf8',
  );
  messages.push(`已写入插件运行时配置：${runtimeConfigPath()}`);
  messages.push('重启 OpenCode 后生效；自动记忆不启动网页服务，管理页只在运行 dn ui 时临时启动。');
  return messages;
}

export function uninstallOpencodePlugin(cliEntry: string): string[] {
  const messages: string[] = [];
  const source = pluginSourceDir(cliEntry);
  const dest = pluginDestDir();
  let removed = false;
  try {
    const stat = fs.lstatSync(dest);
    if (stat.isSymbolicLink()) {
      const target = path.resolve(path.dirname(dest), fs.readlinkSync(dest));
      if (target === source) {
        fs.unlinkSync(dest);
        removed = true;
        messages.push(`已移除插件链接：${dest}`);
      } else {
        messages.push(`保留插件链接（指向其他目录）：${dest} → ${target}`);
      }
    } else {
      messages.push(`保留 ${dest}（不是本插件创建的链接）`);
    }
  } catch {
    messages.push('插件链接未安装');
  }

  try {
    const file = opencodeConfigPath();
    if (fs.existsSync(file)) {
      const cfg = readOpencodeConfig();
      if (Array.isArray(cfg.plugins) && cfg.plugins.includes(PLUGIN_CONFIG_ENTRY)) {
        const backup = backupOnce(file, 'dao-nebula-plugin');
        if (backup) messages.push(`备份 OpenCode 配置：${backup}`);
        cfg.plugins = cfg.plugins.filter((p) => p !== PLUGIN_CONFIG_ENTRY);
        writeOpencodeConfig(cfg);
        messages.push(`已从 ${file} 的 plugins 移除 ${PLUGIN_CONFIG_ENTRY}`);
      }
    }
  } catch (err) {
    messages.push(`未能更新 OpenCode 配置：${err instanceof Error ? err.message : String(err)}`);
  }

  const rt = runtimeConfigPath();
  if (fs.existsSync(rt)) {
    fs.unlinkSync(rt);
    messages.push(`已删除 ${rt}`);
  }
  if (!removed && !messages.some((m) => m.includes('未安装'))) {
    // keep messages from config/runtime cleanup
  } else if (removed) {
    messages.push('重启 OpenCode 后完全停用自动记忆插件');
  }
  return messages;
}
