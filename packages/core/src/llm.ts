export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

/**
 * LLM provider is configured purely through environment variables.
 * The API key is never written to the memory store or logs.
 */
export function llmConfigFromEnv(): LlmConfig | null {
  const baseUrl = process.env.DAO_NEBULA_LLM_BASE_URL?.trim();
  const apiKey = process.env.DAO_NEBULA_LLM_API_KEY?.trim();
  const model = process.env.DAO_NEBULA_LLM_MODEL?.trim();
  if (!baseUrl || !apiKey || !model) return null;
  return { baseUrl, apiKey, model };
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
