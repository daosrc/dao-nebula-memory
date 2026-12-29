import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import {
  deleteStoredLlmApiKey,
  describeLlmConfig,
  describeLlmEnvConfig,
  readConfig,
  resolveLlm,
  resolveLlmConfig,
  storeLlmApiKey,
  writeConfig,
} from '../src/index.js';

// 伪造凭据：运行时拼接，避免被密钥扫描器误报。
const FAKE_KEY = ['test-agent', 'key-abcdefghijklmnopqrstuvwxyz'].join('-');
const FAKE_ENV_KEY = ['test-env', 'key-zyxwvutsrqponmlkjihgfedcba'].join('-');

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function clearLlmEnv(): void {
  delete process.env.DAO_NEBULA_LLM_BASE_URL;
  delete process.env.DAO_NEBULA_LLM_API_KEY;
  delete process.env.DAO_NEBULA_LLM_MODEL;
  delete process.env.DAO_NEBULA_LLM_FORCE;
  // 测试默认不读写真实登录钥匙串。
  process.env.DAO_NEBULA_KEYCHAIN = path.join(tempDir('nebula-empty-keychain-'), 'missing.keychain-db');
}

function createTempKeychain(): string | null {
  if (process.platform !== 'darwin') return null;
  const kc = path.join(tempDir('nebula-keychain-'), 'test.keychain-db');
  const create = spawnSync('security', ['create-keychain', '-p', 'testpass', kc], { encoding: 'utf8' });
  if (create.status !== 0) return null;
  const unlock = spawnSync('security', ['unlock-keychain', '-p', 'testpass', kc], { encoding: 'utf8' });
  if (unlock.status !== 0) return null;
  return kc;
}

function removeTempKeychain(kc: string): void {
  spawnSync('security', ['delete-keychain', kc], { encoding: 'utf8' });
  fs.rmSync(path.dirname(kc), { recursive: true, force: true });
}

function setEnvMode(): void {
  process.env.DAO_NEBULA_LLM_BASE_URL = 'https://env.example.test/v1';
  process.env.DAO_NEBULA_LLM_API_KEY = FAKE_KEY;
  process.env.DAO_NEBULA_LLM_MODEL = 'env-model';
}

function setupAgentDir(opts: { credential?: string | null } = {}): { configDir: string; dataDir: string; dbFile: string } {
  const base = tempDir('nebula-agent-');
  const configDir = path.join(base, 'config');
  const dataDir = path.join(base, 'data');
  const stateDir = path.join(base, 'state');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  // 含注释与尾随逗号的 JSONC，验证 OpenCode 配置解析。
  const opencodeJson = `{
    // OpenCode V2 provider config
    "providers": {
      "qiniu": {
        "name": "Qiniu AI",
        "settings": {
          "baseURL": "https://api.example.test/v1",
        },
        "models": {
          "deepseek-v4.1-flash": { "modelID": "deepseek/deepseek-v4.1-flash" },
        },
      },
    },
  }`;
  fs.writeFileSync(path.join(configDir, 'opencode.json'), opencodeJson, 'utf8');

  const dbFile = path.join(dataDir, 'opencode.db');
  const db = new DatabaseSync(dbFile);
  db.exec(`
    CREATE TABLE credential (id TEXT, integration_id TEXT, value TEXT, active INTEGER, time_updated INTEGER);
    CREATE TABLE session_v2 (id TEXT, model TEXT, time_updated INTEGER);
  `);
  const value = opts.credential === undefined ? JSON.stringify({ key: FAKE_KEY }) : opts.credential;
  if (value !== null) {
    db.prepare('INSERT INTO credential VALUES (?, ?, ?, ?, ?)').run('cred_1', 'qiniu', value, 1, 100);
  }
  db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?)').run(
    'ses_test',
    JSON.stringify({ providerID: 'qiniu', modelID: 'deepseek-v4.1-flash' }),
    200,
  );
  db.close();

  process.env.OPENCODE_CONFIG_DIR = configDir;
  process.env.OPENCODE_DATA_DIR = dataDir;
  process.env.OPENCODE_STATE_DIR = stateDir;
  process.env.OPENCODE_DB = dbFile;
  process.env.DAO_NEBULA_AGENT_SESSION_ID = 'ses_test';
  return { configDir, dataDir, dbFile };
}

test('config autoApply defaults to true, persists boolean, and falls back on invalid values', () => {
  process.env.DAO_NEBULA_GLOBAL_DIR = tempDir('nebula-llm-global-');
  const configFile = path.join(process.env.DAO_NEBULA_GLOBAL_DIR, 'config.json');
  assert.equal(readConfig().autoApply, true);
  assert.equal(writeConfig({ autoApply: false }).autoApply, false);
  assert.equal(readConfig().autoApply, false);
  fs.writeFileSync(configFile, JSON.stringify({ autoApply: 'nope' }), 'utf8');
  assert.equal(readConfig().autoApply, true);
  writeConfig({ autoApply: true });
  assert.equal(readConfig().autoApply, true);
});

test('llmMode config defaults to agent, persists env, and rejects unknown values', () => {
  process.env.DAO_NEBULA_GLOBAL_DIR = tempDir('nebula-llm-global-');
  const configFile = path.join(process.env.DAO_NEBULA_GLOBAL_DIR, 'config.json');

  assert.equal(readConfig().llmMode, 'agent');

  const saved = writeConfig({ llmMode: 'env' });
  assert.equal(saved.llmMode, 'env');
  assert.equal(readConfig().llmMode, 'env');
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).llmMode, 'env');

  fs.writeFileSync(configFile, JSON.stringify({ llmMode: 'unknown' }), 'utf8');
  assert.equal(readConfig().llmMode, 'agent');

  writeConfig({ llmMode: 'agent' });
  assert.equal(readConfig().llmMode, 'agent');
});

test('env mode reads DAO_NEBULA_LLM_* and describeLlmConfig never exposes the key', () => {
  process.env.DAO_NEBULA_GLOBAL_DIR = tempDir('nebula-llm-global-');
  clearLlmEnv();

  const missing = describeLlmConfig('env');
  assert.equal(missing.mode, 'env');
  assert.equal(missing.configured, false);
  assert.equal(missing.source, 'env');
  assert.match(missing.reason ?? '', /DAO_NEBULA_LLM_BASE_URL/);

  setEnvMode();
  const status = describeLlmConfig('env');
  assert.equal(status.configured, true);
  assert.equal(status.source, 'env');
  assert.equal(status.model, 'env-model');
  assert.equal(status.baseUrl, 'https://env.example.test/v1');
  assert.ok(!('apiKey' in status));
  assert.ok(!JSON.stringify(status).includes(FAKE_KEY));

  const resolved = resolveLlm('env');
  assert.equal(resolved.config?.apiKey, FAKE_KEY);
  assert.equal(resolved.config?.source, 'env');
  assert.equal(resolveLlmConfig('env')?.model, 'env-model');
});

test('env mode manual form values persist non-secret config and store API key only in keychain', (t) => {
  const kc = createTempKeychain();
  if (!kc) {
    t.skip('macOS keychain unavailable');
    return;
  }
  try {
    const globalDir = tempDir('nebula-manual-global-');
    process.env.DAO_NEBULA_GLOBAL_DIR = globalDir;
    clearLlmEnv();
    process.env.DAO_NEBULA_KEYCHAIN = kc;

    const specialKey = ['sk-test', 'quote"slash\\end'].join('-');
    writeConfig({
      llmMode: 'env',
      llmEnvBaseUrl: 'https://manual.example.test/v1',
      llmEnvModel: 'manual-model',
    });
    const stored = storeLlmApiKey(specialKey);
    assert.deepEqual(stored, { ok: true });
    const configRaw = fs.readFileSync(path.join(globalDir, 'config.json'), 'utf8');
    assert.ok(!configRaw.includes(specialKey));
    assert.ok(!configRaw.includes('apiKey'));

    const status = describeLlmConfig('env');
    assert.equal(status.configured, true);
    assert.equal(status.model, 'manual-model');
    assert.equal(status.baseUrl, 'https://manual.example.test/v1');
    assert.ok(!JSON.stringify(status).includes(specialKey));

    const form = describeLlmEnvConfig();
    assert.equal(form.baseUrl, 'https://manual.example.test/v1');
    assert.equal(form.model, 'manual-model');
    assert.equal(form.apiKeyStored, true);
    assert.equal(form.apiKeyFromEnv, false);
    assert.ok(!JSON.stringify(form).includes(specialKey));
    assert.equal(resolveLlmConfig('env')?.apiKey, specialKey);

    // 表单保存的值优先于进程环境变量。
    setEnvMode();
    process.env.DAO_NEBULA_LLM_API_KEY = FAKE_ENV_KEY;
    assert.equal(describeLlmConfig('env').model, 'manual-model');
    assert.equal(resolveLlmConfig('env')?.apiKey, specialKey);

    // 删除钥匙串凭据后回退到环境变量。
    deleteStoredLlmApiKey();
    assert.equal(describeLlmEnvConfig().apiKeyStored, false);
    assert.equal(resolveLlmConfig('env')?.apiKey, FAKE_ENV_KEY);
    delete process.env.DAO_NEBULA_LLM_API_KEY;
    assert.equal(describeLlmConfig('env').configured, false);
  } finally {
    removeTempKeychain(kc);
  }
});

test('agent mode resolves OpenCode JSONC provider, session model and local credential at runtime', () => {
  process.env.DAO_NEBULA_GLOBAL_DIR = tempDir('nebula-llm-global-');
  clearLlmEnv();
  setupAgentDir();

  const status = describeLlmConfig('agent');
  assert.equal(status.mode, 'agent');
  assert.equal(status.configured, true);
  assert.equal(status.source, 'agent');
  assert.equal(status.providerID, 'qiniu');
  assert.equal(status.providerName, 'Qiniu AI');
  assert.equal(status.modelKey, 'deepseek-v4.1-flash');
  assert.equal(status.model, 'deepseek/deepseek-v4.1-flash');
  assert.equal(status.baseUrl, 'https://api.example.test/v1');
  assert.ok(!('apiKey' in status));
  assert.ok(!JSON.stringify(status).includes(FAKE_KEY));

  const cfg = resolveLlmConfig('agent');
  assert.equal(cfg?.apiKey, FAKE_KEY);
  assert.equal(cfg?.source, 'agent');
});

test('agent mode does not silently fall back to env and reports missing credential', () => {
  process.env.DAO_NEBULA_GLOBAL_DIR = tempDir('nebula-llm-global-');
  clearLlmEnv();
  setEnvMode();

  // 缺少 OpenCode 配置：即便 env 变量齐全，agent 模式仍应报告未配置。
  const emptyConfigDir = tempDir('nebula-empty-opencode-');
  process.env.OPENCODE_CONFIG_DIR = emptyConfigDir;
  process.env.OPENCODE_DATA_DIR = tempDir('nebula-empty-data-');
  process.env.OPENCODE_STATE_DIR = tempDir('nebula-empty-state-');
  process.env.OPENCODE_DB = path.join(process.env.OPENCODE_DATA_DIR, 'missing.db');
  const missing = resolveLlm('agent');
  assert.equal(missing.config, null);
  assert.equal(missing.info.mode, 'agent');
  assert.equal(missing.info.configured, false);
  assert.equal(missing.info.source, 'agent');
  assert.match(missing.reason ?? '', /未找到 OpenCode 配置/);
  assert.equal(resolveLlmConfig('agent'), null);

  // 配置和会话都有，但凭据库没有该 provider 的 key。
  setupAgentDir({ credential: null });
  const noCred = resolveLlm('agent');
  assert.equal(noCred.config, null);
  assert.equal(noCred.info.configured, false);
  assert.equal(noCred.info.providerID, 'qiniu');
  assert.equal(noCred.info.model, 'deepseek-v4.1-flash');
  assert.match(noCred.reason ?? '', /未找到可用凭据/);
});
