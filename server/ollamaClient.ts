import type { BotProfile, ChatMessage, ChatUsage, ModelInfo, ServiceHealth, StudioConfig } from './types.js';

export interface OllamaChatResult {
  ok: boolean;
  text: string;
  model: string;
  usage?: ChatUsage;
  error?: string;
}

/**
 * Local offline Ollama client (`http://127.0.0.1:11434`).
 * Zero cost, unlimited offline iterations for quick tasks.
 */
export class OllamaClient {
  private getConfig: () => StudioConfig;

  constructor(getConfig: () => StudioConfig) {
    this.getConfig = getConfig;
  }

  private base(): string {
    return (this.getConfig().ollamaUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
  }

  async probe(): Promise<ServiceHealth['ollama']> {
    const url = this.base();
    try {
      const resp = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(1500) });
      if (!resp.ok) return { reachable: false, url, models: [], error: `HTTP ${resp.status}` };
      const data = (await resp.json()) as { models?: Array<{ name?: string }> };
      const models = (data.models ?? []).map((m) => String(m.name ?? '')).filter(Boolean);
      return { reachable: true, url, models };
    } catch (err) {
      return { reachable: false, url, models: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const health = await this.probe();
    return health.models.map((name) => ({
      id: `ollama/${name}`,
      provider: 'ollama',
      label: `${name} (Local)`,
      tier: 'local',
      inputPricePerM: 0,
      outputPricePerM: 0,
      pricingLabel: 'LOCAL · $0 ∞',
      capabilities: /vl|vision|llava/i.test(name) ? ['coding', 'vision'] : ['coding', 'fast'],
      note: 'Běží kompletně lokálně na tvém PC bez limitů (Ollama)',
    }));
  }

  async chat(bot: BotProfile, history: ChatMessage[], userText: string): Promise<OllamaChatResult> {
    const modelName = bot.model.replace(/^ollama\//, '');
    const messages = [
      { role: 'system', content: bot.systemPrompt },
      ...history
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-14)
        .map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: userText },
    ];
    try {
      const resp = await fetch(`${this.base()}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: modelName, messages, stream: false }),
        signal: AbortSignal.timeout(180000),
      });
      if (!resp.ok) {
        const txt = await resp.text();
        return { ok: false, text: '', model: bot.model, error: `Ollama HTTP ${resp.status}: ${txt.slice(0, 220)}` };
      }
      const data = (await resp.json()) as {
        message?: { content?: string };
        prompt_eval_count?: number;
        eval_count?: number;
      };
      return {
        ok: true,
        text: data.message?.content?.trim() || '(Prázdná odpověď z Ollamy)',
        model: bot.model,
        usage: {
          inputTokens: Number(data.prompt_eval_count ?? 0),
          outputTokens: Number(data.eval_count ?? 0),
          costUsd: 0,
          provider: 'ollama',
        },
      };
    } catch (err) {
      return { ok: false, text: '', model: bot.model, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
