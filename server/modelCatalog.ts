import type { ModelInfo, ModelProviderId } from './types.js';

/**
 * Curated metadata + pricing labels for OpenCode v2 free tier and NVIDIA Build (NIM) free developer tier.
 * Unknown dynamic models returned by OpenCode / NVIDIA are enriched automatically by pattern.
 */
const KNOWN_MODELS: Record<string, Partial<ModelInfo>> = {
  // OpenCode v2 built-in FREE tier (no API key required!)
  'opencode/deepseek-v4.1-flash-free': {
    label: 'DeepSeek V4.1 Flash (Free)',
    tier: 'free',
    pricingLabel: 'FREE · $0/M',
    capabilities: ['coding', 'fast', 'tools'],
    note: 'Rychlý coding model zdarma v OpenCode (denní limit)',
  },
  'opencode/nemotron-3.5-super-vl-free': {
    label: 'Nemotron 3.5 Super VL (Free)',
    tier: 'free',
    pricingLabel: 'FREE · $0/M',
    capabilities: ['coding', 'vision', 'tools'],
    note: 'Multimodální (vision + kód) zdarma v OpenCode',
  },
  'opencode/nemotron-3.5-lightning-free': {
    label: 'Nemotron 3.5 Lightning (Free)',
    tier: 'free',
    pricingLabel: 'FREE · $0/M',
    capabilities: ['coding', 'fast', 'tools'],
    note: 'Extrémně rychlý pro rutinní kroky a koordinaci',
  },
  'opencode/big-pickle': {
    label: 'Big Pickle (Free)',
    tier: 'free',
    pricingLabel: 'FREE · $0/M',
    capabilities: ['coding', 'reasoning', 'tools'],
    note: 'Výchozí komunitní free model OpenCode',
  },
  'opencode/mimo-v2.6-flash-free': {
    label: 'MiMo V2.6 Flash (Free)',
    tier: 'free',
    pricingLabel: 'FREE · $0/M',
    capabilities: ['coding', 'fast', 'tools'],
  },
  'opencode/muse-ember-1.1-free': {
    label: 'Muse Ember 1.1 (Free)',
    tier: 'free',
    pricingLabel: 'FREE · $0/M',
    capabilities: ['coding', 'tools'],
  },
  'opencode/flint-v1.1-free': {
    label: 'Flint V1.1 (Free)',
    tier: 'free',
    pricingLabel: 'FREE · $0/M',
    capabilities: ['coding', 'tools'],
  },
  'opencode/hy4-flash-free': {
    label: 'HY4 Flash (Free)',
    tier: 'free',
    pricingLabel: 'FREE · $0/M',
    capabilities: ['fast', 'tools'],
  },
  'opencode/iceman-free': {
    label: 'Iceman (Free)',
    tier: 'free',
    pricingLabel: 'FREE · $0/M',
    capabilities: ['coding', 'tools'],
  },

  // NVIDIA Build (NIM) free developer API tier
  'nvidia/nemotron-3-ultra-550b-a55b': {
    label: 'Nemotron 3 Ultra 550B',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'reasoning', 'tools'],
    note: 'Nejsilnější NVIDIA Nemotron — skvělý pro @director a @cpp-dev',
  },
  'nvidia/nemotron-3.5-super-vl-120b-a12b': {
    label: 'Nemotron 3.5 Super VL 120B',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'vision', 'tools'],
    note: 'Vision + coding — skvělý pro @qa-playtest a kontrolu screenshotů',
  },
  'nvidia/nemotron-3.5-lightning-30b-a3b': {
    label: 'Nemotron 3.5 Lightning 30B',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'fast', 'tools'],
    note: 'Rychlý 30B MoE — ideální pro rychlé dotazy a @motion-ai',
  },
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning': {
    label: 'Nemotron 3 Nano Omni Reasoning',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['reasoning', 'fast'],
  },
  'nvidia/nemotron-3.5-bolt-e4b': {
    label: 'Nemotron 3.5 Bolt E4B',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['fast'],
  },
  'moonshotai/kimi-k3.1-pro': {
    label: 'Kimi K3.1 Pro (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'reasoning'],
  },
  'z-ai/glm-5.3-flash': {
    label: 'GLM 5.3 Flash (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'fast'],
  },
  'minimaxai/minimax-m3.1-flash': {
    label: 'MiniMax M3.1 Flash (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'fast'],
  },
  'qwen/qwen4-35b-a3b': {
    label: 'Qwen 4 35B-A3B (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'fast'],
  },
  'stepfun-ai/step-5-preview': {
    label: 'Step 5 Preview (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'reasoning'],
  },
  'google/gemma-3-12b-it': {
    label: 'Gemma 3 12B (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['fast', 'vision'],
  },
  'google/gemma-3-4b-it': {
    label: 'Gemma 3 4B (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['fast'],
  },
  'bigcode/starcoder2-15b': {
    label: 'StarCoder2 15B (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'fast'],
    note: 'Specialista na kód — vhodný pro menší C++ / Python skripty',
  },
  'poolside/laguna-xs-2.1': {
    label: 'Poolside Laguna XS 2.1 (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'fast'],
  },
  'nvidia/cosmos-reason2-8b': {
    label: 'Cosmos Reason 2 8B (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['reasoning', 'vision'],
    note: 'Fyzika & 3D svět — skvělý pro @level-env a prostorové uvažování',
  },
  'thinkingmachines/inkling-2-small': {
    label: 'Inkling 2 Small (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['coding', 'reasoning'],
  },
  'thinkingmachines/inkling-2-mini': {
    label: 'Inkling 2 Mini (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['fast', 'reasoning'],
  },
  'nvidia/riva-translate-4b-instruct-v2': {
    label: 'Riva Translate 4B (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['fast'],
    note: 'Rychlý překlad CS ↔ EN (lokalizace her / promptů)',
  },
  'perplexity-ai/pplx-decider-v1.3': {
    label: 'PPLX Decider v1.3 (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['reasoning', 'fast'],
  },
  'nvidia/nemotron-3.5-decision-8b': {
    label: 'Nemotron 3.5 Decision 8B (NIM)',
    tier: 'dev-free',
    pricingLabel: 'DEV FREE (NIM)',
    capabilities: ['reasoning', 'fast'],
  },
};

const SUBSCRIPTION_MODELS: ModelInfo[] = [
  {
    id: 'claude-code/sonnet',
    provider: 'claude-code',
    label: 'Claude Sonnet (Claude Code Sub)',
    tier: 'subscription',
    inputPricePerM: 0,
    outputPricePerM: 0,
    pricingLabel: 'SUB · $0 extra',
    capabilities: ['coding', 'vision', 'reasoning', 'tools'],
    note: 'Používá tvoje předplatné Claude Pro/Max přes lokální claude.exe (včetně Studio/UE MCP).',
  },
  {
    id: 'claude-code/opus',
    provider: 'claude-code',
    label: 'Claude Opus (Claude Code Sub)',
    tier: 'subscription',
    inputPricePerM: 0,
    outputPricePerM: 0,
    pricingLabel: 'SUB · $0 extra',
    capabilities: ['coding', 'vision', 'reasoning', 'tools'],
    note: 'Nejsilnější model pro architekturu & těžké C++ refaktory přes předplatné Claude.',
  },
  {
    id: 'claude-code/haiku',
    provider: 'claude-code',
    label: 'Claude Haiku (Claude Code Sub)',
    tier: 'subscription',
    inputPricePerM: 0,
    outputPricePerM: 0,
    pricingLabel: 'SUB · $0 extra',
    capabilities: ['coding', 'fast', 'tools'],
  },
];

export function buildCodexModelInfos(slugs: string[]): ModelInfo[] {
  return slugs.map((slug) => {
    const isFast = /luna|mini/i.test(slug);
    const isHeavy = /astra|6\.3|6\.2/i.test(slug);
    const capabilities: ModelInfo['capabilities'] = ['coding', 'tools'];
    if (isHeavy) capabilities.push('reasoning');
    if (isFast) capabilities.push('fast');
    return {
      id: `codex/${slug}`,
      provider: 'codex',
      label: `${slug} (Codex Sub)`,
      tier: 'subscription',
      inputPricePerM: 0,
      outputPricePerM: 0,
      pricingLabel: 'SUB · $0 extra',
      capabilities,
      note: 'Běží přes tvé ChatGPT předplatné v OpenAI Codex CLI (`codex exec -m ' + slug + '`).',
    };
  });
}

const PAID_EXAMPLES: ModelInfo[] = [
  {
    id: 'anthropic/claude-sonnet-4-5',
    provider: 'other',
    label: 'Claude Sonnet 4.5 (Paid key)',
    tier: 'paid',
    inputPricePerM: 3,
    outputPricePerM: 15,
    pricingLabel: '$3 / $15 / M',
    capabilities: ['coding', 'vision', 'reasoning', 'tools'],
    note: 'Vyžaduje vlastní Anthropic API klíč v OpenCode',
  },
  {
    id: 'openai/gpt-5',
    provider: 'other',
    label: 'GPT-5 (Paid key)',
    tier: 'paid',
    inputPricePerM: 1.25,
    outputPricePerM: 10,
    pricingLabel: '$1.25 / $10 / M',
    capabilities: ['coding', 'vision', 'reasoning', 'tools'],
    note: 'Vyžaduje vlastní OpenAI API klíč v OpenCode',
  },
  {
    id: 'google/gemini-2.5-pro',
    provider: 'other',
    label: 'Gemini 2.5 Pro (Paid/AI Studio)',
    tier: 'paid',
    inputPricePerM: 1.25,
    outputPricePerM: 10,
    pricingLabel: '$1.25 / $10 / M',
    capabilities: ['coding', 'vision', 'reasoning', 'tools'],
  },
];

export function detectProviderFromModel(modelId: string, sourceHint?: ModelProviderId): ModelProviderId {
  if (sourceHint && sourceHint !== 'other') return sourceHint;
  if (modelId.startsWith('claude-code/')) return 'claude-code';
  if (modelId.startsWith('codex/')) return 'codex';
  if (modelId.startsWith('openrouter/')) return 'openrouter';
  if (modelId.startsWith('ollama/')) return 'ollama';
  if (modelId.startsWith('opencode/')) return 'opencode';
  if (modelId.startsWith('nvidia/')) return 'nvidia';
  if (
    modelId.startsWith('moonshotai/') ||
    modelId.startsWith('z-ai/') ||
    modelId.startsWith('minimaxai/') ||
    modelId.startsWith('stepfun-ai/') ||
    modelId.startsWith('qwen/') ||
    modelId.startsWith('google/gemma-') ||
    modelId.startsWith('bigcode/') ||
    modelId.startsWith('poolside/') ||
    modelId.startsWith('thinkingmachines/') ||
    modelId.startsWith('perplexity-ai/')
  ) {
    return 'nvidia';
  }
  return 'other';
}

export function buildModelInfo(modelId: string, sourceHint?: ModelProviderId): ModelInfo {
  const known = KNOWN_MODELS[modelId];
  const provider = detectProviderFromModel(modelId, sourceHint);
  const short = modelId.split('/').pop() ?? modelId;
  const isFree =
    known?.tier === 'free' ||
    modelId.endsWith('-free') ||
    modelId.endsWith(':free') ||
    modelId === 'opencode/big-pickle';

  const tier: ModelInfo['tier'] = known?.tier ?? (provider === 'nvidia' ? 'dev-free' : isFree ? 'free' : 'paid');
  const capabilities: ModelInfo['capabilities'] = known?.capabilities ? [...known.capabilities] : ['coding'];
  if (!known?.capabilities) {
    if (/vl|vision|gemma-3/i.test(modelId)) capabilities.push('vision');
    if (/reason|ultra|pro|r1|thinking/i.test(modelId)) capabilities.push('reasoning');
    if (/flash|lightning|mini|bolt|4b|8b/i.test(modelId)) capabilities.push('fast');
    if (provider === 'opencode' || /nemotron/i.test(modelId)) capabilities.push('tools');
  }

  return {
    id: modelId,
    provider,
    label: known?.label ?? short,
    tier,
    inputPricePerM: known?.inputPricePerM ?? 0,
    outputPricePerM: known?.outputPricePerM ?? 0,
    pricingLabel:
      known?.pricingLabel ??
      (tier === 'free' ? 'FREE · $0/M' : tier === 'dev-free' ? 'DEV FREE (NIM)' : 'BYO API key'),
    capabilities: [...new Set(capabilities)],
    note: known?.note,
  };
}

export function mergeModelCatalog(
  opencodeIds: string[],
  nvidiaIds: string[],
  extraModels: ModelInfo[] = [],
): ModelInfo[] {
  const map = new Map<string, ModelInfo>();

  for (const id of opencodeIds) {
    const info = buildModelInfo(id, 'opencode');
    map.set(info.id, info);
  }
  for (const id of nvidiaIds) {
    // Skip embed/guard/detector-only models from chat dropdown
    if (/embed|guard|rerank|retriever|nvclip|video-detector|gliner2-pii|ising-calibration/i.test(id)) continue;
    const info = buildModelInfo(id, 'nvidia');
    if (!map.has(info.id)) {
      map.set(info.id, info);
    }
  }
  for (const ext of extraModels) {
    if (!map.has(ext.id)) map.set(ext.id, ext);
  }
  for (const s of SUBSCRIPTION_MODELS) {
    if (!map.has(s.id)) map.set(s.id, s);
  }
  for (const p of PAID_EXAMPLES) {
    if (!map.has(p.id)) map.set(p.id, p);
  }

  // Sort: OpenCode free -> Local Ollama -> NVIDIA dev-free -> Subscription -> Paid
  const rank = (m: ModelInfo) =>
    m.tier === 'free'
      ? 0
      : m.tier === 'local'
        ? 1
        : m.tier === 'dev-free'
          ? 2
          : m.tier === 'subscription'
            ? 3
            : 4;
  return [...map.values()].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}
