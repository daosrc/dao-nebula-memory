import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readConfig, type LlmMode } from './paths.js';
import { keychainAvailable, readStoredLlmApiKey } from './secrets.js';

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 配置来源：agent = 运行时从当前 Agent 读取；env = 环境变量。 */
  source?: 'agent' | 'env';
  providerID?: string;
  /** Agent 会话里选择的模型键（用于映射 provider.models[key].modelID）。 */
  modelKey?: string;
}

/** 可安全暴露给状态输出 / 仪表盘的 LLM 解析结果（不含密钥）。 */
export interface LlmStatus {
  mode: LlmMode;
  configured: boolean;
  source: 'agent' | 'env' | null;
  providerID?: string;
  providerName?: string;
  model?: string;
  modelKey?: string;
  baseUrl?: string;
  reason?: string;
}

interface AgentResolution {
  config: LlmConfig | null;
  providerID?: string;
  providerName?: string;
  model?: string;
  modelKey?: string;
  baseUrl?: string;
  reason?: string;
}

/** 可安全暴露给状态输出 / 仪表盘的 env 手动表单状态（不含密钥）。 */
export interface LlmEnvFormStatus {
  baseUrl: string;
  model: string;
  savedBaseUrl: string;
  savedModel: string;
  apiKeyStored: boolean;
  apiKeyFromEnv: boolean;
  keychainAvailable: boolean;
}

/**
 * LLM provider configured through environment variables or the settings form
 * (`llmMode=env`). Saved manual values take precedence over process env vars;
 * the API key is stored only in the OS keychain and never written to config.
 */
export function llmConfigFromEnv(): LlmConfig | null {
  const config = readConfig();
  const baseUrl = config.llmEnvBaseUrl || process.env.DAO_NEBULA_LLM_BASE_URL?.trim();
  const apiKey = readStoredLlmApiKey() ?? process.env.DAO_NEBULA_LLM_API_KEY?.trim();
  const model = config.llmEnvModel || process.env.DAO_NEBULA_LLM_MODEL?.trim();
  if (!baseUrl || !apiKey || !model) return null;
  return { baseUrl, apiKey, model, source: 'env' };
}

/** 供管理页回填手动配置表单；绝不返回 API Key 明文。 */
export function describeLlmEnvConfig(): LlmEnvFormStatus {
  const config = readConfig();
  return {
    baseUrl: config.llmEnvBaseUrl || process.env.DAO_NEBULA_LLM_BASE_URL?.trim() || '',
    model: config.llmEnvModel || process.env.DAO_NEBULA_LLM_MODEL?.trim() || '',
    savedBaseUrl: config.llmEnvBaseUrl,
    savedModel: config.llmEnvModel,
    apiKeyStored: readStoredLlmApiKey() !== null,
    apiKeyFromEnv: Boolean(process.env.DAO_NEBULA_LLM_API_KEY?.trim()),
    keychainAvailable: keychainAvailable(),
  };
}

function opencodeConfigDir(): string {
  return process.env.OPENCODE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.config', 'opencode');
}

function opencodeDataDir(): string {
  return process.env.OPENCODE_DATA_DIR?.trim() || path.join(os.homedir(), '.local', 'share', 'opencode');
}

function opencodeStateDir(): string {
  return (
    process.env.OPENCODE_STATE_DIR?.trim() ||
    path.join(process.env.XDG_STATE_HOME?.trim() || path.join(os.homedir(), '.local', 'state'), 'opencode')
  );
}

function opencodeDbPath(): string {
  return process.env.OPENCODE_DB?.trim() || path.join(opencodeDataDir(), 'opencode.db');
}

/** 去掉 JSONC 的注释和尾随逗号（保留字符串内容）。 */
function parseJsonc(text: string): unknown {
  let noComments = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inString) {
      noComments += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      noComments += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      noComments += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    noComments += ch;
  }
  // remove trailing commas outside strings
  let out = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i]!;
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j]!)) j++;
      if (noComments[j] === '}' || noComments[j] === ']') continue;
    }
    out += ch;
  }
  return JSON.parse(out) as unknown;
}

function readJsonFile(file: string): unknown {
  try {
    if (!fs.existsSync(file)) return undefined;
    return parseJsonc(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readOpencodeConfig(): Record<string, unknown> | undefined {
  const dir = opencodeConfigDir();
  for (const name of ['opencode.json', 'opencode.jsonc']) {
    const parsed = asObject(readJsonFile(path.join(dir, name)));
    if (parsed) return parsed;
  }
  return undefined;
}

function parseModelRef(value: unknown): { providerID: string; modelID: string } | null {
  let raw: unknown = value;
  if (typeof raw === 'string') {
    const original = raw;
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      const slash = original.indexOf('/');
      if (slash > 0) return { providerID: original.slice(0, slash), modelID: original.slice(slash + 1) };
      return null;
    }
  }
  const obj = asObject(raw);
  if (!obj) return null;
  const providerID = obj.providerID ?? obj.providerId ?? obj.provider;
  const modelID = obj.id ?? obj.modelID ?? obj.modelId ?? obj.model;
  if (typeof providerID === 'string' && providerID && typeof modelID === 'string' && modelID) {
    return { providerID, modelID };
  }
  return null;
}

/** 读取 OpenCode 当前（最近活跃或指定会话）的模型引用；仅查询，不写库。 */
function readOpencodeSessionModel(dbFile: string): { providerID: string; modelID: string } | null {
  if (!fs.existsSync(dbFile)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    const preferred = process.env.DAO_NEBULA_AGENT_SESSION_ID?.trim() || process.env.OPENCODE_SESSION_ID?.trim();
    for (const table of ['session_v2', 'session']) {
      try {
        if (preferred) {
          const row = db.prepare(`select model from ${table} where id = ? and model is not null limit 1`).get(preferred) as
            | { model?: unknown }
            | undefined;
          const parsed = parseModelRef(row?.model);
          if (parsed) return parsed;
        }
        const rows = db
          .prepare(`select model from ${table} where model is not null order by time_updated desc limit 5`)
          .all() as { model?: unknown }[];
        for (const row of rows) {
          const parsed = parseModelRef(row.model);
          if (parsed) return parsed;
        }
      } catch {
        // table may not exist on this OpenCode schema version
      }
    }
  } catch {
    // database locked / unreadable; fall back to state/config
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
  return null;
}

function readOpencodeFallbackModel(config: Record<string, unknown>): { providerID: string; modelID: string } | null {
  const state = asObject(readJsonFile(path.join(opencodeStateDir(), 'model.json')));
  const recent = state?.recent;
  if (Array.isArray(recent)) {
    for (const item of recent) {
      const obj = asObject(item);
      const providerID = obj?.providerID ?? obj?.providerId;
      const modelID = obj?.modelID ?? obj?.modelId ?? obj?.id;
      if (typeof providerID === 'string' && providerID && typeof modelID === 'string' && modelID) {
        return { providerID, modelID };
      }
    }
  }
  const rawModel = config.model ?? asObject(config.defaults)?.model;
  if (typeof rawModel === 'string') return parseModelRef(rawModel);
  return null;
}

function resolveConfigValue(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const envRef = trimmed.match(/^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/);
  if (envRef) return process.env[envRef[1]!]?.trim() || null;
  const fileRef = trimmed.match(/^\{file:(.+)\}$/);
  if (fileRef) {
    try {
      const file = fileRef[1]!.replace(/^~(?=\/|$)/, os.homedir());
      return fs.readFileSync(file, 'utf8').trim() || null;
    } catch {
      return null;
    }
  }
  return trimmed;
}

function keyFromCredentialValue(raw: unknown): string | null {
  if (typeof raw === 'string') {
    try {
      return keyFromCredentialValue(JSON.parse(raw) as unknown);
    } catch {
      return raw.trim() || null;
    }
  }
  const obj = asObject(raw);
  if (!obj) return null;
  for (const field of ['key', 'apiKey', 'api_key', 'access', 'access_token', 'accessToken', 'token']) {
    const value = obj[field];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/** 从 OpenCode 本地凭据库（不复制、不落盘）读取 provider 的 API key。 */
function readOpencodeCredential(dbFile: string, providerID: string): string | null {
  if (!fs.existsSync(dbFile)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    const rows = db
      .prepare('select value from credential where integration_id = ? order by active desc, time_updated desc limit 5')
      .all(providerID) as { value?: unknown }[];
    for (const row of rows) {
      const key = keyFromCredentialValue(row.value);
      if (key) return key;
    }
  } catch {
    // ignore and try V1 auth.json
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
  return null;
}

function readOpencodeAuthJson(providerID: string): string | null {
  const files = [path.join(opencodeDataDir(), 'auth.json'), path.join(opencodeConfigDir(), 'auth.json')];
  for (const file of files) {
    const auth = asObject(readJsonFile(file));
    if (!auth) continue;
    const key = keyFromCredentialValue(auth[providerID]);
    if (key) return key;
  }
  return null;
}

/**
 * 从当前 Agent（OpenCode）运行时读取 LLM 连接信息：
 * 最近/指定会话使用的模型 → provider.baseURL / models[].modelID → API key（进程内存，读取后不写盘）。
 */
function resolveAgentLlmConfig(): AgentResolution {
  const config = readOpencodeConfig();
  if (!config) {
    return { config: null, reason: `未找到 OpenCode 配置（${path.join(opencodeConfigDir(), 'opencode.json')}）` };
  }
  const dbFile = opencodeDbPath();
  const ref = readOpencodeSessionModel(dbFile) ?? readOpencodeFallbackModel(config);
  if (!ref) {
    return { config: null, reason: '未找到当前 Agent 会话使用的模型' };
  }
  const providers = asObject(config.providers) ?? asObject(config.provider);
  const provider = asObject(providers?.[ref.providerID]);
  if (!provider) {
    return { config: null, providerID: ref.providerID, model: ref.modelID, reason: `OpenCode 配置中没有 provider ${ref.providerID}` };
  }
  const settings = asObject(provider.settings) ?? asObject(provider.options) ?? {};
  const baseUrlRaw =
    settings.baseURL ??
    settings.baseUrl ??
    settings.base_url ??
    provider.baseURL ??
    provider.baseUrl ??
    asObject(provider.options)?.baseURL ??
    asObject(provider.options)?.baseUrl;
  const baseUrl = typeof baseUrlRaw === 'string' ? resolveConfigValue(baseUrlRaw) ?? baseUrlRaw.trim() : '';
  const providerName = typeof provider.name === 'string' ? provider.name : ref.providerID;
  if (!baseUrl) {
    return { config: null, providerID: ref.providerID, providerName, model: ref.modelID, reason: `provider ${ref.providerID} 缺少 OpenAI 兼容 baseURL` };
  }
  const apiKey =
    resolveConfigValue(settings.apiKey ?? settings.api_key) ??
    resolveConfigValue(asObject(provider.options)?.apiKey ?? asObject(provider.options)?.api_key) ??
    readOpencodeCredential(dbFile, ref.providerID) ??
    readOpencodeAuthJson(ref.providerID);
  if (!apiKey) {
    return { config: null, providerID: ref.providerID, providerName, model: ref.modelID, baseUrl, reason: `provider ${ref.providerID} 未找到可用凭据` };
  }
  const models = asObject(provider.models) ?? {};
  const entry = asObject(models[ref.modelID]) ?? asObject(models[ref.modelID.split('/').pop() ?? '']);
  const mappedModel = entry?.modelID ?? entry?.id ?? entry?.model;
  const model = typeof mappedModel === 'string' && mappedModel.trim() ? mappedModel.trim() : ref.modelID;
  return {
    config: {
      baseUrl,
      apiKey,
      model,
      source: 'agent',
      providerID: ref.providerID,
      modelKey: ref.modelID,
    },
    providerID: ref.providerID,
    providerName,
    model,
    modelKey: ref.modelID,
    baseUrl,
  };
}

/** 返回实际可用的 LLM 配置（含密钥，仅供运行时调用）；未就绪时返回 null，不静默回退其他模式。 */
export function resolveLlmConfig(mode?: LlmMode): LlmConfig | null {
  return resolveLlm(mode).config;
}

/** 便于整合流程一次性取得配置与脱敏状态；默认失败时不回退其他模式。 */
export function resolveLlm(
  mode: LlmMode = readConfig().llmMode,
): { config: LlmConfig | null; info: LlmStatus; reason?: string } {
  if (mode === 'env') {
    const config = llmConfigFromEnv();
    if (config) {
      return {
        config,
        info: { mode, configured: true, source: 'env', model: config.model, baseUrl: config.baseUrl },
      };
    }
    const reason =
      '环境变量模式尚未配置完整：请在管理页「设置」填写 Base URL、API Key 与模型并保存，或设置 DAO_NEBULA_LLM_BASE_URL / DAO_NEBULA_LLM_API_KEY / DAO_NEBULA_LLM_MODEL';
    return {
      config: null,
      reason,
      info: { mode, configured: false, source: 'env', reason },
    };
  }
  const r = resolveAgentLlmConfig();
  if (r.config) {
    return {
      config: r.config,
      info: {
        mode,
        configured: true,
        source: 'agent',
        providerID: r.providerID,
        providerName: r.providerName,
        model: r.config.model,
        modelKey: r.modelKey,
        baseUrl: r.config.baseUrl,
      },
    };
  }
  const reason = r.reason ?? '无法从当前 Agent 获取 LLM 配置';
  return {
    config: null,
    reason,
    info: {
      mode,
      configured: false,
      source: 'agent',
      providerID: r.providerID,
      providerName: r.providerName,
      model: r.model,
      modelKey: r.modelKey,
      baseUrl: r.baseUrl,
      reason,
    },
  };
}

/** 安全描述当前 LLM 配置状态（不含密钥），用于 CLI status 与仪表盘设置。 */
export function describeLlmConfig(mode?: LlmMode): LlmStatus {
  return resolveLlm(mode).info;
}

function sanitizeError(err: unknown, cfg: LlmConfig): string {
  let msg = err instanceof Error ? err.message : String(err);
  msg = msg.replaceAll(cfg.apiKey, '[secret]');
  if (msg.length > 300) msg = msg.slice(0, 300) + '…';
  return msg;
}

function extractJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function chatJson(
  cfg: LlmConfig,
  opts: { system: string; user: string; maxTokens?: number; timeoutMs?: number },
): Promise<unknown> {
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.1,
        max_tokens: opts.maxTokens ?? 1200,
        messages: [
          { role: 'system', content: opts.system },
          { role: 'user', content: opts.user },
        ],
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`LLM HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}`);
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content ?? '';
    const parsed = extractJson(content);
    if (parsed === null) throw new Error('LLM 返回内容不是合法 JSON');
    return parsed;
  } catch (err) {
    throw new Error(`LLM 调用失败：${sanitizeError(err, cfg)}`);
  }
}
