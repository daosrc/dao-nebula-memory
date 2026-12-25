import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, writeConfig } from '@dao-nebula/core';

const LABEL = 'com.dao-nebula.memory';
export const cliEntry = fileURLToPath(import.meta.url).replace(/scheduler\.js$/, 'index.js');

function plistPath(): string {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function uid(): string {
  return String(typeof process.getuid === 'function' ? process.getuid() : 501);
}

function runQuiet(cmd: string, args: string[]): { ok: boolean; out: string } {
  try {
    const out = execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, out };
  } catch (err) {
    return { ok: false, out: err instanceof Error ? err.message : String(err) };
  }
}

export function buildPlist(intervalMinutes: number): string {
  const node = process.execPath;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(node)}</string>
    <string>--disable-warning=ExperimentalWarning</string>
    <string>${xmlEscape(cliEntry)}</string>
    <string>consolidate</string>
    <string>--all</string>
    <string>--if-idle</string>
    <string>--quiet</string>
  </array>
  <key>StartInterval</key>
  <integer>${Math.max(1, Math.round(intervalMinutes)) * 60}</integer>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(path.join(os.homedir(), '.dao-nebula', 'scheduler.out.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(path.join(os.homedir(), '.dao-nebula', 'scheduler.err.log'))}</string>
</dict>
</plist>
`;
}

export function installScheduler(opts: { intervalMinutes?: number; idleMinutes?: number } = {}): string[] {
  const messages: string[] = [];
  const interval = opts.intervalMinutes ?? 15;
  if (opts.idleMinutes !== undefined) {
    writeConfig({ idleMinutes: opts.idleMinutes });
    messages.push(`idleMinutes = ${opts.idleMinutes}`);
  }
  if (process.platform !== 'darwin') {
    throw new Error('scheduler install 目前只支持 macOS launchd；其他系统请用 cron 定时运行：dn consolidate --all --if-idle --quiet');
  }
  const dir = path.join(os.homedir(), 'Library', 'LaunchAgents');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(os.homedir(), '.dao-nebula'), { recursive: true });
  fs.writeFileSync(plistPath(), buildPlist(interval), 'utf8');
  messages.push(`写入 ${plistPath()}`);
  runQuiet('launchctl', ['bootout', `gui/${uid()}/${LABEL}`]);
  let res = runQuiet('launchctl', ['bootstrap', `gui/${uid()}`, plistPath()]);
  if (!res.ok) res = runQuiet('launchctl', ['load', '-w', plistPath()]);
  if (!res.ok) throw new Error(`launchctl 加载失败：${res.out}`);
  messages.push(`已加载 LaunchAgent ${LABEL}，每 ${interval} 分钟检查一次（仅当距上次记忆活动超过 ${readConfig().idleMinutes} 分钟才整合）`);
  return messages;
}

export function uninstallScheduler(): string[] {
  const messages: string[] = [];
  if (process.platform === 'darwin') {
    runQuiet('launchctl', ['bootout', `gui/${uid()}/${LABEL}`]);
    runQuiet('launchctl', ['unload', '-w', plistPath()]);
  }
  if (fs.existsSync(plistPath())) {
    fs.unlinkSync(plistPath());
    messages.push(`已删除 ${plistPath()}`);
  } else {
    messages.push('未安装 LaunchAgent');
  }
  return messages;
}

export function schedulerStatus(): { installed: boolean; loaded: boolean; plist: string; detail: string } {
  const p = plistPath();
  const installed = fs.existsSync(p);
  let loaded = false;
  let detail = '';
  if (process.platform === 'darwin' && installed) {
    const res = runQuiet('launchctl', ['print', `gui/${uid()}/${LABEL}`]);
    loaded = res.ok;
    detail = res.ok ? 'launchctl 已加载' : '已写入 plist 但 launchctl 未加载';
  }
  return { installed, loaded, plist: p, detail };
}
