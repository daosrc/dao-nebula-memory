import type { RedactionSummary } from './types.js';

export interface RedactionResult {
  text: string;
  findings: Record<string, number>;
  redacted: boolean;
}

export type RedactionMode = 'strict' | 'loose';

function bump(findings: Record<string, number>, kind: string, n = 1): void {
  if (n <= 0) return;
  findings[kind] = (findings[kind] ?? 0) + n;
}

function shannonEntropy(s: string): number {
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

const TYPE_WORDS = new Set([
  'string', 'number', 'boolean', 'unknown', 'any', 'void', 'undefined', 'null', 'true', 'false',
  'object', 'array', 'record', 'function', 'required', 'optional', 'readonly', 'token', 'secret',
  'password', 'none', 'auto', 'inherit', 'inline', 'block', 'default', 'strict', 'bearer', 'basic',
  'prompt', 'lazy', 'always', 'never', 'optional', 'this', 'that', 'value', 'config',
]);

const STRONG_KEY = /(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|session[_-]?id)/i;
const WEAK_KEY = /(?:token|auth|cookie|signature|sign)/i;

/**
 * Remove credentials and tokens from free-form text before anything is stored,
 * indexed, summarized or embedded. Findings contain only categories and counts.
 */
export function redactText(input: string): RedactionResult {
  const findings: Record<string, number> = {};
  let text = String(input ?? '');

  const apply = (kind: string, re: RegExp, replacer: (...args: string[]) => string): void => {
    text = text.replace(re, (...args: unknown[]) => {
      const groups = args.slice(0, -2) as string[];
      const whole = groups[0] ?? '';
      const replaced = replacer(...groups);
      if (replaced !== whole) bump(findings, kind);
      return replaced;
    });
  };

  // 1. PEM private keys
  apply(
    'private_key',
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    () => '⟨redacted:private_key⟩',
  );

  // 2. JWTs
  apply(
    'jwt',
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    () => '⟨redacted:jwt⟩',
  );

  // 3. Well-known token prefixes
  apply(
    'token',
    /\b(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}|rk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{20,})\b/g,
    () => '⟨redacted:token⟩',
  );

  // 4. Authorization: Bearer/Basic <credentials>
  apply(
    'authorization',
    /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{8,})/gi,
    (_m, scheme) => `${scheme} ⟨redacted:authorization⟩`,
  );

  // 5. Credentials embedded in URLs: scheme://user:pass@host
  apply(
    'url_credentials',
    /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi,
    (_m, scheme) => `${scheme}⟨redacted:url_credentials⟩@`,
  );

  // 6. Assignment forms: password=..., API_KEY=..., token: ...
  text = text.replace(
    /\b([A-Za-z_][A-Za-z0-9_.-]*)\s*([:=])\s*(["']?)([^\s"'`,;]{4,})\3/g,
    (whole, key: string, sep: string, quote: string, value: string) => {
      if (!STRONG_KEY.test(key) && !WEAK_KEY.test(key)) return whole;
      const lower = value.toLowerCase();
      if (TYPE_WORDS.has(lower)) return whole;
      if (
        value.startsWith('process.env') ||
        value.startsWith('import.meta') ||
        value.startsWith('$') ||
        value.startsWith('{') ||
        value.startsWith('<') ||
        value.startsWith('%') ||
        value.startsWith('⟨redacted') ||
        value.includes('${')
      ) {
        return whole;
      }
      // Unquoted all-lowercase identifiers are usually variable names / references,
      // except for strong secret keys where we always redact.
      if (!quote && !STRONG_KEY.test(key) && /^[a-z_]+$/.test(value)) return whole;
      bump(findings, 'credential');
      return `${key}${sep}${quote}⟨redacted:credential⟩${quote}`;
    },
  );

  // 7. High-entropy opaque tokens (letters + digits, mixed case not required)
  text = text.replace(/\b[A-Za-z0-9_-]{24,}\b/g, (tok) => {
    if (/^[0-9a-fA-F]+$/.test(tok)) return tok; // git SHAs / hex digests
    if (/^[0-9A-HJKMNP-TV-Z]{26}$/.test(tok)) return tok; // ULID
    if (tok.startsWith('mem_')) return tok;
    if (!/[A-Za-z]/.test(tok) || !/[0-9]/.test(tok)) return tok;
    if (/^[a-z]+(?:-[a-z]+)+$/.test(tok)) return tok; // kebab words
    if (shannonEntropy(tok) < 4.0) return tok;
    bump(findings, 'high_entropy');
    return '⟨redacted:high_entropy⟩';
  });

  return { text, findings, redacted: Object.keys(findings).length > 0 };
}

export function summarizeRedaction(findings: Record<string, number>): RedactionSummary {
  return { redacted: Object.keys(findings).length > 0, findings };
}

export function mergeFindings(...parts: Record<string, number>[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of parts) for (const [k, v] of Object.entries(p)) out[k] = (out[k] ?? 0) + v;
  return out;
}

export function redactFields<T extends { title?: string; body?: string; tags?: string[] }>(
  input: T,
): { value: T; summary: RedactionSummary } {
  const findings: Record<string, number> = {};
  const titleRes = input.title !== undefined ? redactText(input.title) : undefined;
  const bodyRes = input.body !== undefined ? redactText(input.body) : undefined;
  const tags = input.tags?.map((t) => {
    const r = redactText(t);
    Object.assign(findings, mergeFindings(findings, r.findings));
    return r.text;
  });
  if (titleRes) Object.assign(findings, mergeFindings(findings, titleRes.findings));
  if (bodyRes) Object.assign(findings, mergeFindings(findings, bodyRes.findings));
  const value = {
    ...input,
    ...(titleRes ? { title: titleRes.text } : {}),
    ...(bodyRes ? { body: bodyRes.text } : {}),
    ...(tags ? { tags } : {}),
  } as T;
  return { value, summary: summarizeRedaction(findings) };
}

export function looksSensitive(input: string): boolean {
  const r = redactText(input);
  return r.redacted;
}
