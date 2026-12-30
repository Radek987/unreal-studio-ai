import type { BotProfile, ChatMessage, ChatUsage, ModelInfo, ServiceHealth, StudioConfig } from './types.js';

export const OPENROUTER_FREE_FALLBACK = [
  'openrouter/free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'nvidia/nemotron-3.5-lightning:free',
  'z-ai/glm-5.3:free',
  'prime-intellect/intellect-4:free',
];

export interface OpenRouterChatResult {
  ok: boolean;
  text: string;
  model: string;
  usage?: ChatUsage;
  error?: string;
}

/**
 * OpenRouter client focused on `:free` zero-cost fallback models.
 */
export class OpenRouterClient {
  private getConfig: () => StudioConfig;
  private cachedFree: ModelInfo[] = [];
  private cachedAt = 0;

  constructor(getConfig: () => StudioConfig) {
    this.getConfig = getConfig;
  }

  resolveApiKey(): { key: string; source: 'config' | 'env' | 'none' } {
    const cfg = this.getConfig();
    if (cfg.openRouterApiKey?.trim()) return { key: cfg.openRouterApiKey.trim(), source: 'config' };
    if (process.env.OPENROUTER_API_KEY?.trim()) return { key: process.env.OPENROUTER_API_KEY.trim(), source: 'env' };
    return { key: '', source: 'none' };
  }

  getHealth(): ServiceHealth['openRouter'] {
    const { key, source } = this.resolveApiKey();
    return {
      configured: Boolean(key),
      source,
      freeCount: this.cachedFree.length || OPENROUTER_FREE_FALLBACK.length,
    };
  }

  async listFreeModels(): Promise<ModelInfo[]> {
    if (this.cachedFree.length > 0 && Date.now() - this.cachedAt < 5 * 60 * 1000) {
      return this.cachedFree;
    }
    try {
      const resp = await fetch('https://openrouter.ai/api/v1/models', {
        signal: AbortSignal.timeout(4500),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as {
        data?: Array<{
          id: string;
          name?: string;
          pricing?: { prompt?: string; completion?: string };
        }>;
      };
      const free = (data.data ?? [])
        .filter((m) => {
          const p = Number(m.pricing?.prompt ?? 1);
          const c = Number(m.pricing?.completion ?? 1);
          return m.id.endsWith(':free') || m.id === 'openrouter/free' || (p === 0 && c === 0);
        })
        .slice(0, 28)
        .map<ModelInfo>((m) => ({
          id: `openrouter/${m.id}`,
          provider: 'openrouter',
          label: `${(m.name || m.id).replace(/\s*\(free\)/i, '')} (OR)`,
          tier: 'free',
          inputPricePerM: 0,
          outputPricePerM: 0,
          pricingLabel: 'FREE · $0/M (OR)',
          capabilities: /vl|vision|gemma/i.test(m.id) ? ['coding', 'vision'] : ['coding', 'fast'],
          note: 'OpenRouter :free tier (veřejný rate limit)',
        }));

      if (free.length > 0) {
        this.cachedFree = free;
        this.cachedAt = Date.now();
        return free;
      }
    } catch {
      // fall through
    }
    return OPENROUTER_FREE_FALLBACK.map((id) => ({
      id: `openrouter/${id}`,
      provider: 'openrouter',
      label: `${id.split('/').pop()} (OR)`,
      tier: 'free',
      inputPricePerM: 0,
      outputPricePerM: 0,
      pricingLabel: 'FREE · $0/M (OR)',
      capabilities: ['coding'],
    }));
  }

  async chat(bot: BotProfile, history: ChatMessage[], userText: string): Promise<OpenRouterChatResult> {
    const { key } = this.resolveApiKey();
    if (!key) {
      return {
        ok: false,
        text: '',
        model: bot.model,
        error: 'Chybí OPENROUTER_API_KEY. Vlož jej v Settings → Modely & Předplatné.',
      };
    }

    const upstreamModel = bot.model.replace(/^openrouter\//, '');
    const messages = [
      { role: 'system', content: bot.systemPrompt },
      ...history
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-14)
        .map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: userText },
    ];

    try {
      const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          'http-referer': 'http://127.0.0.1:43100',
          'x-title': 'Unreal Studio',
        },
        body: JSON.stringify({
          model: upstreamModel,
          messages,
          temperature: 0.4,
        }),
        signal: AbortSignal.timeout(120000),
      });
      if (!resp.ok) {
        const txt = await resp.text();
        return { ok: false, text: '', model: bot.model, error: `OpenRouter HTTP ${resp.status}: ${txt.slice(0, 260)}` };
      }
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      return {
        ok: true,
        text: data.choices?.[0]?.message?.content?.trim() || '(Prázdná odpověď z OpenRouter)',
        model: bot.model,
        usage: {
          inputTokens: Number(data.usage?.prompt_tokens ?? 0),
          outputTokens: Number(data.usage?.completion_tokens ?? 0),
          costUsd: 0,
          provider: 'openrouter',
        },
      };
    } catch (err) {
      return { ok: false, text: '', model: bot.model, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
