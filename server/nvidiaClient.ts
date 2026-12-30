import fs from 'node:fs';
import path from 'node:path';
import type { BotProfile, ChatMessage, ChatUsage, ServiceHealth, StudioConfig } from './types.js';

export const CURATED_NVIDIA_MODELS = [
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'nvidia/nemotron-3.5-bolt-e4b',
  'nvidia/cosmos-reason2-8b',
  'bigcode/starcoder2-15b',
  'poolside/laguna-xs-2.1',
  'moonshotai/kimi-k3.1-pro',
  'z-ai/glm-5.3-flash',
  'minimaxai/minimax-m3.1-flash',
  'qwen/qwen4-35b-a3b',
  'stepfun-ai/step-5-preview',
  'thinkingmachines/inkling-2-small',
  'thinkingmachines/inkling-2-mini',
  'nvidia/riva-translate-4b-instruct-v2',
  'google/gemma-3-12b-it',
];

export const NVIDIA_IMAGE_ENDPOINTS = [
  { id: 'flux.2-klein-4b', label: 'FLUX.2 Klein 4B (Fast)', url: 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.2-klein-4b' },
  { id: 'flux.1-schnell', label: 'FLUX.1 Schnell (4 steps)', url: 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell' },
  { id: 'flux.1-dev', label: 'FLUX.1 Dev (Quality)', url: 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-dev' },
  { id: 'sd3-medium', label: 'Stable Diffusion 3 Medium', url: 'https://ai.api.nvidia.com/v1/genai/stabilityai/stable-diffusion-3-medium' },
] as const;

export const NVIDIA_TRELLIS_URL = 'https://ai.api.nvidia.com/v1/genai/microsoft/trellis';

export interface NvidiaGenResult {
  ok: boolean;
  path?: string;
  bytes?: number;
  base64Preview?: string;
  endpoint?: string;
  error?: string;
}

export interface NvidiaChatResult {
  ok: boolean;
  text: string;
  model: string;
  usage?: ChatUsage;
  aborted?: boolean;
  error?: string;
}

export interface NvidiaToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface NvidiaChatOptions {
  contextSummary?: string;
  signal?: AbortSignal;
  tools?: ReadonlyArray<NvidiaToolSpec>;
  executeTool?: (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; output: string }>;
  onToolEvent?: (evt: { name: string; status: 'ok' | 'error'; summary: string }) => void;
  onProgress?: (label: string) => void;
  onThinking?: (thought: string) => void;
  onStream?: (evt: { delta?: string; thinkingDelta?: string; model?: string }) => void;
}

function splitThinking(raw: string): { visible: string } {
  const visible = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  return { visible };
}

function noVisibleAnswerMessage(finishReason: string | null, maxTokens: number): string {
  if (finishReason === 'length') {
    return `The provider reported finish_reason=length at the effective max_tokens budget of ${maxTokens}; no user-visible final answer was returned. Try a shorter request or lower reasoning effort.`;
  }
  const reason = finishReason ? ` (finish_reason=${finishReason})` : ' (finish_reason not provided)';
  return `The provider returned no user-visible final answer${reason}. Token exhaustion was not confirmed. Try a shorter request or retry; internal reasoning was not included.`;
}

function truncationWarning(maxTokens: number): string {
  return `\n\nNote: the provider reported finish_reason=length at the effective max_tokens budget of ${maxTokens}; this answer may be incomplete.`;
}

interface RawToolCall {
  name: string;
  args: Record<string, unknown>;
}

function tryParseInlineToolCall(text: string): RawToolCall | null {
  const trimmed = text.trim();
  const match = trimmed.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  const candidate = match ? match[1] : trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed : null;
  if (!candidate) return null;
  try {
    const parsed = JSON.parse(candidate) as { tool?: unknown; name?: unknown; arguments?: unknown; args?: unknown };
    const name = typeof parsed.tool === 'string' ? parsed.tool : typeof parsed.name === 'string' ? parsed.name : null;
    if (!name) return null;
    const rawArgs = parsed.arguments ?? parsed.args ?? {};
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
    return { name, args };
  } catch {
    return null;
  }
}

/**
 * Direct OpenAI-compatible client for NVIDIA Build / NIM free developer API
 * (`https://integrate.api.nvidia.com/v1`).
 * Allows running Nemotron models immediately inside Unreal Studio even before
 * OpenCode CLI is installed, AND feeds the provider block exported to `opencode.json`.
 */
export class NvidiaClient {
  private getConfig: () => StudioConfig;

  constructor(getConfig: () => StudioConfig) {
    this.getConfig = getConfig;
  }

  resolveApiKey(): { key: string; source: 'config' | 'env' | 'none' } {
    const cfg = this.getConfig();
    if (cfg.nvidiaApiKey?.trim()) return { key: cfg.nvidiaApiKey.trim(), source: 'config' };
    if (process.env.NVIDIA_API_KEY?.trim()) return { key: process.env.NVIDIA_API_KEY.trim(), source: 'env' };
    return { key: '', source: 'none' };
  }

  getHealth(): ServiceHealth['nvidia'] {
    const cfg = this.getConfig();
    const { key, source } = this.resolveApiKey();
    return {
      configured: Boolean(key),
      source,
      baseUrl: cfg.nvidiaApiBaseUrl || 'https://integrate.api.nvidia.com/v1',
    };
  }

  async listModels(): Promise<string[]> {
    const cfg = this.getConfig();
    const { key } = this.resolveApiKey();
    if (!key) return CURATED_NVIDIA_MODELS;

    try {
      const base = (cfg.nvidiaApiBaseUrl || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');
      const resp = await fetch(`${base}/models`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(4000),
      });
      if (!resp.ok) return CURATED_NVIDIA_MODELS;
      const data = (await resp.json()) as { data?: Array<{ id?: string }> };
      const fetched = (data.data ?? [])
        .map((m) => String(m.id ?? ''))
        .filter((id) => id.includes('nemotron') || id.startsWith('nvidia/'));
      return [...new Set([...CURATED_NVIDIA_MODELS, ...fetched])];
    } catch {
      return CURATED_NVIDIA_MODELS;
    }
  }

  async chat(
    bot: BotProfile,
    history: ChatMessage[],
    userText: string,
    opts?: NvidiaChatOptions,
  ): Promise<NvidiaChatResult> {
    const cfg = this.getConfig();
    const { key } = this.resolveApiKey();
    if (!key) {
      return {
        ok: false,
        text: '',
        model: bot.model,
        error: 'Chybí NVIDIA_API_KEY. Zadej klíč (nvapi-...) v Settings nebo jako proměnnou prostředí NVIDIA_API_KEY.',
      };
    }

    const base = (cfg.nvidiaApiBaseUrl || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');
    const systemText = opts?.contextSummary
      ? `${bot.systemPrompt}\n\nLIVE STUDIO CONTEXT (already loaded — respond in the user's language, e.g. Czech):\n${opts.contextSummary}`
      : `${bot.systemPrompt}\n\nRespond naturally in the user's language (e.g. Czech). Do NOT output raw JSON tool calls as plain text.`;

    const openAiTools = opts?.tools?.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));

    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: systemText },
      ...history
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && !tryParseInlineToolCall(m.content))
        .slice(-14)
        .map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: userText },
    ];

    let totalIn = 0;
    let totalOut = 0;
    const configuredSteps = Math.min(Math.max(Number(cfg.modelMaxToolSteps ?? 100), 1), 150);
    const configuredMaxTokens = Math.min(Math.max(Number(cfg.modelMaxTokens ?? 8192), 512), 32768);
    const configuredTemp = Math.min(Math.max(Number(cfg.modelTemperature ?? 0.4), 0), 1.5);
    const configuredEffort = cfg.modelReasoningEffort || 'medium';
    const effortTokenBudget: Record<string, number> = {
      low: 2048,
      medium: configuredMaxTokens,
      high: Math.max(configuredMaxTokens, 16384),
      ultra: Math.max(configuredMaxTokens, 24576),
    };
    const effectiveMaxTokens = effortTokenBudget[configuredEffort] ?? configuredMaxTokens;
    const maxSteps = opts?.executeTool ? configuredSteps : 1;

    const fallbackChain = [
      bot.model,
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'poolside/laguna-xs-2.1',
      'nvidia/nemotron-3-ultra-550b-a55b',
    ].filter((m, idx, arr) => arr.indexOf(m) === idx);
    let activeModel = bot.model;
    let fallbackIdx = 0;

    try {
      for (let step = 0; step < maxSteps; step++) {
        if (opts?.signal?.aborted) {
          return {
            ok: false,
            aborted: true,
            text: '',
            model: activeModel,
            usage: { inputTokens: totalIn, outputTokens: totalOut, costUsd: 0, provider: 'nvidia' },
            error: 'Zrušeno uživatelem.',
          };
        }
        opts?.onProgress?.(`Krok ${step + 1}/${maxSteps} — přemýšlí (${activeModel.split('/').pop()} · ${configuredEffort.toUpperCase()})…`);
        const bodyPayload: Record<string, unknown> = {
          model: activeModel,
          messages,
          temperature: configuredTemp,
          max_tokens: effectiveMaxTokens,
          stream: Boolean(opts?.onStream),
        };
        if (opts?.onStream) {
          bodyPayload.stream_options = { include_usage: true };
        }
        if (openAiTools && openAiTools.length > 0 && opts?.executeTool) {
          bodyPayload.tools = openAiTools;
          bodyPayload.tool_choice = 'auto';
        }

        const timeoutSig = AbortSignal.timeout(120000);
        const combinedSig = opts?.signal ? AbortSignal.any([opts.signal, timeoutSig]) : timeoutSig;
        const resp = await fetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${key}`,
          },
          body: JSON.stringify(bodyPayload),
          signal: combinedSig,
        });

        if (!resp.ok) {
          const errBody = await resp.text();
          // Auto-fallback to the next verified fast FREE model on rate limit / server error / unavailable
          if ((resp.status === 429 || resp.status >= 500 || resp.status === 404) && fallbackIdx + 1 < fallbackChain.length) {
            fallbackIdx += 1;
            const prev = activeModel;
            activeModel = fallbackChain[fallbackIdx];
            opts?.onProgress?.(`Fallback: ${prev.split('/').pop()} vrátil HTTP ${resp.status} → zkouším ${activeModel.split('/').pop()}…`);
            step -= 1;
            continue;
          }
          return {
            ok: false,
            text: '',
            model: activeModel,
            error: `NVIDIA API HTTP ${resp.status}: ${errBody.slice(0, 260)}`,
          };
        }

        let contentAcc = '';
        let finishReason: string | null = null;
        const toolCallMap = new Map<number, { id?: string; function: { name: string; arguments: string } }>();
        const isSse = (resp.headers.get('content-type') ?? '').includes('text/event-stream');

        if (opts?.onStream && isSse && resp.body) {
          const reader = resp.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() ?? '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;
              const payloadStr = trimmed.slice(5).trim();
              if (!payloadStr || payloadStr === '[DONE]') continue;
              try {
                const chunk = JSON.parse(payloadStr) as {
                  choices?: Array<{
                    finish_reason?: string | null;
                    delta?: {
                      content?: string | null;
                      reasoning_content?: string | null;
                      tool_calls?: Array<{
                        index?: number;
                        id?: string;
                        function?: { name?: string; arguments?: string };
                      }>;
                    };
                  }>;
                  usage?: { prompt_tokens?: number; completion_tokens?: number };
                };
                if (chunk.usage) {
                  totalIn += Number(chunk.usage.prompt_tokens ?? 0);
                  totalOut += Number(chunk.usage.completion_tokens ?? 0);
                }
                const choice = chunk.choices?.[0];
                if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason;
                const delta = choice?.delta;
                if (!delta) continue;
                if (typeof delta.content === 'string' && delta.content.length > 0) {
                  contentAcc += delta.content;
                  opts.onStream({ delta: delta.content, model: activeModel });
                }
                if (Array.isArray(delta.tool_calls)) {
                  for (const tc of delta.tool_calls) {
                    const idx = Number(tc.index ?? 0);
                    const cur = toolCallMap.get(idx) ?? { id: tc.id, function: { name: '', arguments: '' } };
                    if (tc.id) cur.id = tc.id;
                    if (tc.function?.name) cur.function.name += tc.function.name;
                    if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
                    toolCallMap.set(idx, cur);
                  }
                }
              } catch {
                // ignore partial SSE chunk
              }
            }
          }
        } else {
          const data = (await resp.json()) as {
            choices?: Array<{
              finish_reason?: string | null;
              message?: {
                content?: string | null;
                reasoning_content?: string | null;
                tool_calls?: Array<{
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          totalIn += Number(data.usage?.prompt_tokens ?? 0);
          totalOut += Number(data.usage?.completion_tokens ?? 0);
          const choice = data.choices?.[0];
          finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
          const m0 = choice?.message;
          contentAcc = typeof m0?.content === 'string' ? m0.content : '';
          if (Array.isArray(m0?.tool_calls)) {
            m0.tool_calls.forEach((tc, i) => {
              toolCallMap.set(i, {
                id: tc.id,
                function: { name: tc.function?.name ?? '', arguments: tc.function?.arguments ?? '' },
              });
            });
          }
        }

        const msg = {
          content: contentAcc || null,
          tool_calls: [...toolCallMap.values()],
        };
        const nativeCalls = msg.tool_calls;

        // 1. Native OpenAI function/tool calls
        if (nativeCalls.length > 0 && opts?.executeTool) {
          messages.push({
            role: 'assistant',
            content: msg?.content ?? null,
            tool_calls: nativeCalls,
          });
          for (const call of nativeCalls) {
            if (opts?.signal?.aborted) {
              return {
                ok: false,
                aborted: true,
                text: '',
                model: bot.model,
                usage: { inputTokens: totalIn, outputTokens: totalOut, costUsd: 0, provider: 'nvidia' },
                error: 'Zrušeno uživatelem.',
              };
            }
            const name = call.function?.name || '';
            let args: Record<string, unknown> = {};
            try {
              args = call.function?.arguments ? (JSON.parse(call.function.arguments) as Record<string, unknown>) : {};
            } catch {
              args = {};
            }
            const shortArgs = JSON.stringify(args).slice(0, 90);
            opts?.onProgress?.(`Krok ${step + 1}/${maxSteps} — nástroj ${name}(${shortArgs === '{}' ? '' : shortArgs})…`);
            const res = await opts.executeTool(name, args);
            const preview = res.output.replace(/\s+/g, ' ').trim().slice(0, 140);
            opts.onToolEvent?.({
              name,
              status: res.ok ? 'ok' : 'error',
              summary: `${shortArgs !== '{}' ? `${shortArgs} → ` : ''}${preview || (res.ok ? 'OK' : 'Error')}`,
            });
            messages.push({
              role: 'tool',
              tool_call_id: call.id || `call_${step}_${name}`,
              content: res.output.slice(0, 6000),
            });
          }
          continue;
        }

        const rawContent = (msg?.content ?? '').trim();
        const { visible } = splitThinking(rawContent);
        const content = visible || rawContent;

        // 2. Fallback: model printed raw `{"tool": "...", "arguments": {...}}` as plain text
        const inlineCall = opts?.executeTool ? tryParseInlineToolCall(content) : null;
        if (inlineCall && opts?.executeTool) {
          if (opts?.signal?.aborted) {
            return {
              ok: false,
              aborted: true,
              text: '',
              model: bot.model,
              usage: { inputTokens: totalIn, outputTokens: totalOut, costUsd: 0, provider: 'nvidia' },
              error: 'Zrušeno uživatelem.',
            };
          }
          const shortArgs = JSON.stringify(inlineCall.args).slice(0, 90);
          opts?.onProgress?.(`Krok ${step + 1}/${maxSteps} — nástroj ${inlineCall.name}(${shortArgs === '{}' ? '' : shortArgs})…`);
          const res = await opts.executeTool(inlineCall.name, inlineCall.args);
          const preview = res.output.replace(/\s+/g, ' ').trim().slice(0, 140);
          opts.onToolEvent?.({
            name: inlineCall.name,
            status: res.ok ? 'ok' : 'error',
            summary: `${shortArgs !== '{}' ? `${shortArgs} → ` : ''}${preview || (res.ok ? 'OK' : 'Error')}`,
          });
          messages.push({ role: 'assistant', content });
          messages.push({
            role: 'user',
            content: `TOOL RESULT for ${inlineCall.name}:\n${res.output.slice(0, 6000)}\n\nNow answer the user directly in plain text (same language as the user). Do NOT emit another JSON tool call unless another tool is strictly required.`,
          });
          continue;
        }

        const usage: ChatUsage = {
          inputTokens: totalIn,
          outputTokens: totalOut,
          costUsd: 0,
          provider: 'nvidia',
        };
        if (!visible) {
          return {
            ok: false,
            text: '',
            model: activeModel,
            usage,
            error: noVisibleAnswerMessage(finishReason, effectiveMaxTokens),
          };
        }
        return {
          ok: true,
          text: finishReason === 'length' ? `${visible}${truncationWarning(effectiveMaxTokens)}` : visible,
          model: activeModel,
          usage,
        };
      }

      // Final synthesis pass without tools so the bot summarizes its progress instead of discarding work.
      opts?.onProgress?.(`Dosažen limit ${maxSteps} kroků — sepisuji finální shrnutí…`);
      messages.push({
        role: 'user',
        content:
          `You have reached the ${maxSteps} tool-call step limit. Do NOT call any more tools. Summarize concisely in the user's language everything you already discovered, modified, and what remains to be done.`,
      });
      const finalResp = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: bot.model,
          messages,
          temperature: 0.4,
          max_tokens: 4096,
        }),
        signal: AbortSignal.timeout(120000),
      });
      let finalText = 'Dosáhl jsem limitu 100 tool-call kroků. Zkus dotaz rozdělit na menší část.';
      let finalFinishReason: string | null = null;
      if (finalResp.ok) {
        const finalData = (await finalResp.json()) as {
          choices?: Array<{ message?: { content?: string | null }; finish_reason?: string | null }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        totalIn += Number(finalData.usage?.prompt_tokens ?? 0);
        totalOut += Number(finalData.usage?.completion_tokens ?? 0);
        finalFinishReason = typeof finalData.choices?.[0]?.finish_reason === 'string'
          ? finalData.choices[0].finish_reason
          : null;
        const raw = (finalData.choices?.[0]?.message?.content ?? '').trim();
        const { visible } = splitThinking(raw);
        finalText = visible
          ? finalFinishReason === 'length' ? `${visible}${truncationWarning(4096)}` : visible
          : noVisibleAnswerMessage(finalFinishReason, 4096);
      }

      return {
        ok: true,
        text: finalText,
        model: bot.model,
        usage: { inputTokens: totalIn, outputTokens: totalOut, costUsd: 0, provider: 'nvidia' },
      };
    } catch (err) {
      if (opts?.signal?.aborted) {
        return {
          ok: false,
          aborted: true,
          text: '',
          model: bot.model,
          usage: { inputTokens: totalIn, outputTokens: totalOut, costUsd: 0, provider: 'nvidia' },
          error: 'Zrušeno uživatelem.',
        };
      }
      return {
        ok: false,
        text: '',
        model: bot.model,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Free NVIDIA Build Visual GenAI endpoint (FLUX / SD3) -> saves PNG file locally for UE/Blender reference.
   */
  async generateImage(opts: {
    prompt: string;
    modelId?: string;
    width?: number;
    height?: number;
    steps?: number;
    seed?: number;
    outputDir: string;
  }): Promise<NvidiaGenResult> {
    const { key } = this.resolveApiKey();
    if (!key) return { ok: false, error: 'Chybí NVIDIA_API_KEY.' };

    const ep = NVIDIA_IMAGE_ENDPOINTS.find((e) => e.id === opts.modelId) ?? NVIDIA_IMAGE_ENDPOINTS[1];
    try {
      const resp = await fetch(ep.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          prompt: opts.prompt,
          width: opts.width ?? 1024,
          height: opts.height ?? 1024,
          steps: opts.steps ?? (ep.id.includes('schnell') || ep.id.includes('klein') ? 4 : 25),
          seed: opts.seed ?? 0,
        }),
        signal: AbortSignal.timeout(90000),
      });

      if (!resp.ok) {
        const txt = await resp.text();
        return { ok: false, endpoint: ep.url, error: `NVIDIA GenAI HTTP ${resp.status}: ${txt.slice(0, 260)}` };
      }

      const data = (await resp.json()) as {
        b64_json?: string;
        image?: string;
        artifacts?: Array<{ base64?: string }>;
      };
      const b64 = data.artifacts?.[0]?.base64 || data.b64_json || data.image;
      if (!b64) {
        return { ok: false, endpoint: ep.url, error: 'Odpověď neobsahuje base64 obrázek.' };
      }

      const clean = b64.replace(/^data:image\/\w+;base64,/, '');
      const buf = Buffer.from(clean, 'base64');
      fs.mkdirSync(opts.outputDir, { recursive: true });
      const slug = opts.prompt.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32).replace(/^-|-$/g, '') || 'image';
      const outPath = path.join(opts.outputDir, `nv-${ep.id}-${slug}-${Date.now().toString(36)}.png`);
      fs.writeFileSync(outPath, buf);
      return {
        ok: true,
        path: outPath,
        bytes: buf.length,
        endpoint: ep.url,
        base64Preview: buf.length < 4_000_000 ? `data:image/png;base64,${clean}` : undefined,
      };
    } catch (err) {
      return { ok: false, endpoint: ep.url, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Free NVIDIA Build Microsoft TRELLIS endpoint -> Text/Image to 3D `.glb` mesh for Blender / UE 5.9.
   */
  async generate3dTrellis(opts: {
    prompt?: string;
    imageDataUrl?: string;
    seed?: number;
    outputDir: string;
  }): Promise<NvidiaGenResult> {
    const { key } = this.resolveApiKey();
    if (!key) return { ok: false, error: 'Chybí NVIDIA_API_KEY.' };

    const body = opts.imageDataUrl
      ? { image: opts.imageDataUrl, mode: 'image', output_format: 'glb', seed: opts.seed ?? 0, ss_sampling_steps: 25, slat_sampling_steps: 25 }
      : { prompt: opts.prompt ?? '', mode: 'text', output_format: 'glb', seed: opts.seed ?? 0, ss_sampling_steps: 25, slat_sampling_steps: 25 };

    try {
      const resp = await fetch(NVIDIA_TRELLIS_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(150000),
      });

      if (!resp.ok) {
        const txt = await resp.text();
        return { ok: false, endpoint: NVIDIA_TRELLIS_URL, error: `NVIDIA TRELLIS HTTP ${resp.status}: ${txt.slice(0, 260)}` };
      }

      const data = (await resp.json()) as {
        artifacts?: Array<{ base64?: string }>;
        glb?: string;
      };
      const b64 = data.artifacts?.[0]?.base64 || data.glb;
      if (!b64) {
        return { ok: false, endpoint: NVIDIA_TRELLIS_URL, error: 'TRELLIS odpověď neobsahuje GLB payload.' };
      }

      const buf = Buffer.from(b64, 'base64');
      fs.mkdirSync(opts.outputDir, { recursive: true });
      const slug = (opts.prompt || 'mesh').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32).replace(/^-|-$/g, '') || 'mesh';
      const outPath = path.join(opts.outputDir, `trellis-${slug}-${Date.now().toString(36)}.glb`);
      fs.writeFileSync(outPath, buf);
      return { ok: true, path: outPath, bytes: buf.length, endpoint: NVIDIA_TRELLIS_URL };
    } catch (err) {
      return { ok: false, endpoint: NVIDIA_TRELLIS_URL, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
