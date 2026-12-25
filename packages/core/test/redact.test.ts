import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactText, redactFields } from '../src/redact.js';

// 测试用的伪造凭据：运行时拼接，避免仓库被密钥扫描器误报。
const FAKE_SK = ['sk-proj', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');
const FAKE_GH = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz1234567890';
const FAKE_SK2 = ['sk', '1234567890abcdefghijklmnop'].join('-');
const FAKE_JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'].join('.');

test('redacts well-known token prefixes', () => {
  const input = `key=${FAKE_SK} and ${FAKE_GH}`;
  const r = redactText(input);
  assert.equal(r.redacted, true);
  assert.ok(!r.text.includes('abcdefghijklmnop'));
  assert.ok(r.text.includes('⟨redacted:token⟩'));
  assert.ok((r.findings.token ?? 0) >= 2);
});

test('redacts JWT, bearer, url credentials, private key and assignments', () => {
  const jwt = FAKE_JWT;
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----';
  const input = [
    `Authorization: Bearer abcdef1234567890xyz`,
    `jwt=${jwt}`,
    `postgres://admin:supersecret@db.internal:5432/app`,
    `password=hunter2`,
    `API_KEY=my-real-api-key-1234`,
    pem,
  ].join('\n');
  const r = redactText(input);
  assert.ok(!r.text.includes(jwt));
  assert.ok(!r.text.includes('supersecret'));
  assert.ok(!r.text.includes('hunter2'));
  assert.ok(!r.text.includes('my-real-api-key-1234'));
  assert.ok(!r.text.includes('MIIEowIBAAKCAQEA'));
  assert.ok(r.text.includes('⟨redacted:jwt⟩'));
  assert.ok(r.text.includes('⟨redacted:private_key⟩'));
  assert.ok(r.text.includes('⟨redacted:url_credentials⟩'));
});

test('redacts high-entropy opaque tokens', () => {
  const token = 'aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW';
  const r = redactText(`临时访问令牌 ${token} 请勿外传`);
  assert.equal(r.redacted, true);
  assert.ok(!r.text.includes(token));
  assert.ok(r.text.includes('⟨redacted:high_entropy⟩'));
});

test('does not redact normal code, git SHAs, ids or Chinese prose', () => {
  const samples = [
    '登录态改用 httpOnly cookie remember_token，不再存 localStorage。',
    'const token: string = getToken(); // token: string',
    'token = remember_token',
    'commit 9f2c1d4e8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d',
    'mem_01J9Z3ABCDEFGHJKMNPQRSTVW',
    'ID: ses_abc123def456',
    'src/components/auth/login-form.tsx',
  ];
  for (const s of samples) {
    const r = redactText(s);
    assert.equal(r.redacted, false, `should not redact: ${s} -> ${r.text} (${JSON.stringify(r.findings)})`);
    assert.equal(r.text, s);
  }
});

test('redactFields returns findings counts and sanitized fields', () => {
  const res = redactFields({
    title: `使用 ${FAKE_SK2} 调用`,
    body: `token=${FAKE_GH}`,
    tags: ['auth', 'token=abcdef123456'],
  });
  assert.equal(res.summary.redacted, true);
  assert.ok(!res.value.title.includes('sk-12345'));
  assert.ok(!res.value.body.includes('ghp_'));
  assert.ok(res.summary.findings.token >= 1);
});
