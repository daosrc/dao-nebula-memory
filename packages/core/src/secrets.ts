import { spawnSync } from 'node:child_process';

const KEYCHAIN_SERVICE = 'dao-nebula-memory.llm';
const KEYCHAIN_ACCOUNT = 'api-key';

function keychainPath(): string | null {
  const value = process.env.DAO_NEBULA_KEYCHAIN?.trim();
  return value || null;
}

interface SecurityResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function runSecurity(args: string[], input?: string): SecurityResult {
  if (process.platform !== 'darwin') return { ok: false, stdout: '', stderr: 'not-macos' };
  const res = spawnSync('/usr/bin/security', args, {
    input,
    encoding: 'utf8',
    timeout: 5000,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stdout = typeof res.stdout === 'string' ? res.stdout : '';
  const stderr = typeof res.stderr === 'string' ? res.stderr : '';
  if (res.error || res.status !== 0) return { ok: false, stdout, stderr };
  return { ok: true, stdout, stderr };
}

function quoteKeychainPath(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

/** 当前平台是否支持系统钥匙串（macOS）。 */
export function keychainAvailable(): boolean {
  return process.platform === 'darwin';
}

/** 仅检查是否已保存 API Key，不返回密钥内容。 */
export function hasStoredLlmApiKey(): boolean {
  return readStoredLlmApiKey() !== null;
}

/** 从 macOS 系统钥匙串读取手动保存的 LLM API Key；读取失败返回 null。 */
export function readStoredLlmApiKey(): string | null {
  if (process.platform !== 'darwin') return null;
  const args = ['find-generic-password', '-a', KEYCHAIN_ACCOUNT, '-s', KEYCHAIN_SERVICE, '-w'];
  const kc = keychainPath();
  if (kc) args.push(kc);
  const res = runSecurity(args);
  if (!res.ok) return null;
  const value = res.stdout.trim();
  return value || null;
}

/**
 * 将 API Key 写入 macOS 系统钥匙串（不落盘到配置/记忆库，也不出现在进程参数中）。
 * 通过 `security -i` 从标准输入传入命令，并以十六进制 `-X` 传递密钥，避免命令行暴露。
 */
export function storeLlmApiKey(apiKey: string): { ok: true } | { ok: false; reason: string } {
  const value = apiKey.trim();
  if (!value) return { ok: false, reason: 'API Key 不能为空' };
  if (process.platform !== 'darwin') {
    return { ok: false, reason: '当前平台不支持 macOS 系统钥匙串，请改用 DAO_NEBULA_LLM_API_KEY 环境变量' };
  }
  const hex = Buffer.from(value, 'utf8').toString('hex');
  const kc = keychainPath();
  const command = `add-generic-password -U -a ${KEYCHAIN_ACCOUNT} -s ${KEYCHAIN_SERVICE} -X ${hex}${
    kc ? ` ${quoteKeychainPath(kc)}` : ''
  }\n`;
  const res = runSecurity(['-i'], command);
  if (!res.ok || readStoredLlmApiKey() !== value) {
    return { ok: false, reason: '写入系统钥匙串失败，请确认登录钥匙串已解锁后重试' };
  }
  return { ok: true };
}

/** 删除钥匙串中保存的 API Key（不存在时静默忽略）。 */
export function deleteStoredLlmApiKey(): void {
  if (process.platform !== 'darwin') return;
  const args = ['delete-generic-password', '-a', KEYCHAIN_ACCOUNT, '-s', KEYCHAIN_SERVICE];
  const kc = keychainPath();
  if (kc) args.push(kc);
  runSecurity(args);
}
