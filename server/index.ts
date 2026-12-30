import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { ConfigStore } from './config.js';
import { analyzeMissionWav } from './audioAnalyzer.js';
import { StudioDatabase } from './db.js';
import { ElevenLabsClient } from './elevenLabsClient.js';
import { FreesoundClient } from './freesoundClient.js';
import { KimodoClient } from './kimodoClient.js';
import { LockGate } from './lockGate.js';
import { MemoryStore, type MemoryCategory } from './memoryStore.js';
import { UeMcpGuardProxy } from './mcpProxy.js';
import { buildCodexModelInfos, detectProviderFromModel, mergeModelCatalog } from './modelCatalog.js';
import { CURATED_NVIDIA_MODELS, NVIDIA_IMAGE_ENDPOINTS, NVIDIA_TRELLIS_URL, NvidiaClient } from './nvidiaClient.js';
import { OllamaClient } from './ollamaClient.js';
import { OpenCodeBridge } from './opencodeBridge.js';
import { OpenRouterClient } from './openRouterClient.js';
import { scanUeProject } from './projectScanner.js';
import { StudioBus } from './studioBus.js';
import { STUDIO_TOOLS, StudioMcpServer } from './studioMcp.js';
import { SubscriptionBridge } from './subscriptionBridge.js';
import type {
  BotId,
  ChatUsage,
  LockScope,
  ProjectIndex,
  ServiceHealth,
  StudioConfig,
  StudioEvent,
  StudioSnapshot,
  StudioTask,
  UeEditorHeartbeat,
  UsageTotals,
} from './types.js';

export interface StudioServerHandle {
  port: number;
  url: string;
  configStore: ConfigStore;
  bus: StudioBus;
  lockGate: LockGate;
  opencode: OpenCodeBridge;
  close: () => Promise<void>;
}

const LOCAL_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

function setCors(req: http.IncomingMessage, res: http.ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && LOCAL_ORIGIN_RE.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, mcp-session-id, X-Bot-Id');
    res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id');
  }
}

export async function startStudioServer(opts: { dataDir?: string; port?: number } = {}): Promise<StudioServerHandle> {
  const configStore = new ConfigStore(opts.dataDir);
  if (opts.port !== undefined) {
    configStore.update({ orchestratorPort: opts.port });
  }
  const initialCfg = configStore.get();
  const db = new StudioDatabase(configStore.dataDir);
  const bus = new StudioBus(db, initialCfg.defaultModel, initialCfg.botModels);

  let projectIndex: ProjectIndex | null = initialCfg.ueProjectPath ? scanUeProject(initialCfg.ueProjectPath) : null;
  let editorHeartbeat: UeEditorHeartbeat | null = null;

  const lockGate = new LockGate({
    defaultTtlMs: initialCfg.lockDefaultTtlMs,
    onLocksChanged: (locks) => bus.emitStudioEvent({ type: 'lock:update', payload: locks }),
    onCompileChanged: (status) => bus.emitStudioEvent({ type: 'compile:update', payload: status }),
    onBroadcast: (text, mentions, channel) => {
      bus.postMessage({ from: 'system', channel, mentions, content: text });
    },
  });

  const kimodo = new KimodoClient(() => configStore.get().kimodoUrl);
  const nvidia = new NvidiaClient(() => configStore.get());
  const openRouter = new OpenRouterClient(() => configStore.get());
  const ollama = new OllamaClient(() => configStore.get());
  const elevenLabs = new ElevenLabsClient(() => configStore.get());
  const freesound = new FreesoundClient(() => configStore.get());
  const subs = new SubscriptionBridge({
    dataDir: configStore.dataDir,
    getOrchestratorUrl: () => `http://127.0.0.1:${configStore.get().orchestratorPort}`,
    getProjectDir: () => configStore.get().ueProjectPath,
  });
  const ueProxy = new UeMcpGuardProxy(bus, lockGate, () => configStore.get().ueMcpUrl);
  const memoryStore = new MemoryStore(configStore.dataDir);
  const studioMcp = new StudioMcpServer(
    bus,
    lockGate,
    () => projectIndex,
    kimodo,
    () => path.join(configStore.dataDir, 'kimodo-exports'),
    nvidia,
    elevenLabs,
    freesound,
    () => editorHeartbeat,
    ueProxy,
    memoryStore,
    (task, creatorBotId) => {
      const cfgNow = configStore.get();
      if (!cfgNow.autoHandoffEnabled) return;
      if (!task.assignee || task.assignee === creatorBotId || !bus.getBot(task.assignee)) return;
      if (handoffInFlight.has(task.assignee)) return;
      handoffInFlight.add(task.assignee);
      setTimeout(() => {
        void dispatchPromptToBot(
          task.assignee!,
          `[AUTO-ASSIGNED TASK ${task.id}] from @${creatorBotId}\nTitle: ${task.title}${task.description ? `\nDetails: ${task.description}` : ''}\n\nCheck studio_status, start your part if ready, or post a blocker/proposal.`,
          { source: creatorBotId, hop: 1 },
        ).finally(() => {
          handoffInFlight.delete(task.assignee!);
        });
      }, 700);
    },
  );
  const opencode = new OpenCodeBridge(
    () => configStore.get(),
    () => bus.listBots(),
  );

  function safeConfig(): StudioConfig {
    const cfg = configStore.get();
    return {
      ...cfg,
      nvidiaApiKey: '',
      openRouterApiKey: '',
      elevenLabsApiKey: '',
      freesoundApiKey: '',
    };
  }

  let health: ServiceHealth = {
    ueMcp: { reachable: false, url: initialCfg.ueMcpUrl },
    opencode: { installed: false, running: false, url: initialCfg.opencodeServerUrl },
    nvidia: nvidia.getHealth(),
    openRouter: openRouter.getHealth(),
    ollama: { reachable: false, url: initialCfg.ollamaUrl, models: [] },
    freesound: freesound.getHealth(),
    claudeCode: { installed: false, loggedIn: false },
    codex: { installed: false, loggedIn: false },
    elevenLabs: elevenLabs.getHealth(),
    kimodo: { reachable: false, url: initialCfg.kimodoUrl },
    blenderMcp: {
      configured: Boolean(initialCfg.blenderMcpCommand),
      command: initialCfg.blenderMcpCommand,
      args: initialCfg.blenderMcpArgs,
      skillsFound: Boolean(initialCfg.blenderSkillsPath && fs.existsSync(initialCfg.blenderSkillsPath)),
    },
  };

  let healthInFlight: Promise<ServiceHealth> | null = null;
  let lastCliProbeAt = 0;

  async function refreshHealth(forceCliProbe = false): Promise<ServiceHealth> {
    if (healthInFlight) return healthInFlight;
    healthInFlight = (async () => {
      try {
        const cfg = configStore.get();
        const shouldProbeCli = forceCliProbe || Date.now() - lastCliProbeAt > 120_000;
        const [ue, oc, km, cc, cx, ol] = await Promise.all([
          ueProxy.probe(),
          opencode.probeServer(),
          kimodo.probe(),
          shouldProbeCli ? subs.probeClaude() : Promise.resolve(health.claudeCode),
          shouldProbeCli ? subs.probeCodex() : Promise.resolve(health.codex),
          ollama.probe(),
        ]);
        if (shouldProbeCli) lastCliProbeAt = Date.now();
        health = {
          ueMcp: ue,
          opencode: oc,
          nvidia: nvidia.getHealth(),
          openRouter: openRouter.getHealth(),
          ollama: ol,
          freesound: freesound.getHealth(),
          claudeCode: cc,
          codex: { ...cx, rateLimits: subs.readCodexRateLimits() },
          elevenLabs: elevenLabs.getHealth(),
          kimodo: km,
          blenderMcp: {
            configured: Boolean(cfg.blenderMcpCommand),
            command: cfg.blenderMcpCommand,
            args: cfg.blenderMcpArgs,
            skillsFound: Boolean(cfg.blenderSkillsPath && fs.existsSync(cfg.blenderSkillsPath)),
          },
        };
        bus.emitStudioEvent({ type: 'health:update', payload: health });
        return health;
      } finally {
        healthInFlight = null;
      }
    })();
    return healthInFlight;
  }

  let usage: UsageTotals = {
    totalCostUsd: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    byProvider: {},
  };

  function recordUsage(u?: ChatUsage): void {
    if (!u) return;
    usage.totalCostUsd += u.costUsd;
    usage.totalInputTokens += u.inputTokens;
    usage.totalOutputTokens += u.outputTokens;
    const cur = usage.byProvider[u.provider] ?? { costUsd: 0, inputTokens: 0, outputTokens: 0, calls: 0 };
    cur.costUsd += u.costUsd;
    cur.inputTokens += u.inputTokens;
    cur.outputTokens += u.outputTokens;
    cur.calls += 1;
    usage.byProvider[u.provider] = cur;
  }

  function getSnapshot(): StudioSnapshot {
    return {
      config: safeConfig(),
      health,
      bots: bus.listBots(),
      locks: lockGate.listLocks(),
      compileGate: lockGate.getCompileStatus(),
      tasks: bus.listTasks(),
      studioMessages: bus.readMessages({ limit: 150 }),
      mcpLogs: bus.getMcpLogs(150),
      projectIndex,
      usage,
      editorHeartbeat,
    };
  }

  const handoffInFlight = new Set<string>();
  const lastProgressAt = new Map<BotId, number>();
  const throttledProgress = (botId: BotId, label: string) => {
    const now = Date.now();
    const prev = lastProgressAt.get(botId) ?? 0;
    if (now - prev < 350) return;
    lastProgressAt.set(botId, now);
    bus.setBotState(botId, 'working', label);
  };
  const activeAbortControllers = new Map<BotId, AbortController>();

  function scheduleHandoffMentions(fromBotId: BotId, replyText: string, hop: number): void {
    const cfgNow = configStore.get();
    if (!cfgNow.autoHandoffEnabled) return;
    const maxHops = Math.min(Math.max(Number(cfgNow.autoHandoffMaxHops ?? 2), 1), 5);
    if (hop >= maxHops) return;

    const mentioned = bus
      .extractMentions(replyText)
      .filter((id) => id !== fromBotId && id !== 'all' && Boolean(bus.getBot(id)));
    if (mentioned.length === 0) return;

    for (const targetId of mentioned.slice(0, 2)) {
      if (handoffInFlight.has(targetId)) continue;
      handoffInFlight.add(targetId);
      const snippet = replyText.length > 700 ? `${replyText.slice(0, 700)}…` : replyText;
      bus.postMessage({
        from: fromBotId,
        channel: 'studio',
        to: targetId,
        mentions: [targetId],
        content: `[AUTO-HANDOFF ${hop + 1}/${maxHops}] ${snippet}`,
      });
      setTimeout(() => {
        void dispatchPromptToBot(
          targetId,
          `Teammate @${fromBotId} mentioned you on the studio board:\n\n"${snippet}"\n\nCheck studio_status, perform your part if actionable, or reply concisely with what you need.`,
          { source: fromBotId, hop: hop + 1 },
        ).finally(() => {
          handoffInFlight.delete(targetId);
        });
      }, 650);
    }
  }

  async function dispatchPromptToBot(
    botId: BotId,
    text: string,
    opts: { source: BotId | 'user'; hop: number },
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const bot = bus.getBot(botId);
    if (!bot) return { status: 404, body: { error: `Unknown bot: ${botId}` } };

    bus.addChatMessage({
      botId,
      role: opts.source === 'user' ? 'user' : 'system',
      content: opts.source === 'user' ? text : `[Handoff z @${opts.source} · krok ${opts.hop}]\n${text}`,
    });
    bus.setBotState(botId, 'working', `${opts.source === 'user' ? 'Processing' : `Handoff @${opts.source}`}: ${text.slice(0, 56)}`);

    if (opts.source === 'user') {
      const mentions = bus.extractMentions(text);
      if (mentions.length > 0) {
        bus.postMessage({
          from: 'user',
          channel: 'studio',
          to: botId,
          mentions: [...new Set([botId, ...mentions])],
          content: text,
        });
      }
    }

    const cfgNow = configStore.get();
    const detectedProvider = detectProviderFromModel(bot.model);
    const isPlanMode = bot.permissionMode === 'plan';
    const modeNote = isPlanMode
      ? '\n\n[MODE: PLAN ONLY — READ-ONLY. Do NOT modify assets, files, or trigger builds/generation. Propose a clear step-by-step plan.]'
      : '\n\n[MODE: AGENT — Full execution allowed with Studio locks.]';
    const effectiveUserText = `${text}`;
    const memoryBlock = memoryStore.buildPromptContext(botId, 3200);
    const planSafeBot = {
      ...bot,
      systemPrompt: `${bot.systemPrompt}${modeNote}${memoryBlock ? `\n\n${memoryBlock}` : ''}`,
    };
    const planBlockedTools = new Set([
      'studio_lock_acquire',
      'studio_request_compile',
      'studio_finish_compile',
      'kimodo_generate_motion',
      'kimodo_download_glb',
      'nvidia_generate_image',
      'nvidia_generate_3d',
      'elevenlabs_generate_sfx',
      'elevenlabs_generate_tts',
      'freesound_download_sfx',
      'fs_write_file',
      'fs_edit_file',
      'shell_exec',
      'ue_call_tool',
    ]);
    const availableToolsForMode = isPlanMode
      ? STUDIO_TOOLS.filter((t) => !planBlockedTools.has(t.name))
      : STUDIO_TOOLS;
    const useClaudeSub =
      cfgNow.activeProvider === 'claude-code' ||
      (cfgNow.activeProvider === 'auto' && detectedProvider === 'claude-code');
    const useCodexSub =
      cfgNow.activeProvider === 'codex' ||
      (cfgNow.activeProvider === 'auto' && detectedProvider === 'codex');
    const useOpenRouter =
      cfgNow.activeProvider === 'openrouter' ||
      (cfgNow.activeProvider === 'auto' && detectedProvider === 'openrouter');
    const useOllama =
      cfgNow.activeProvider === 'ollama' ||
      (cfgNow.activeProvider === 'auto' && detectedProvider === 'ollama');
    const useNvidiaDirect =
      cfgNow.activeProvider === 'nvidia' ||
      (cfgNow.activeProvider === 'auto' && detectedProvider === 'nvidia');

    const finishOk = (provider: 'opencode' | 'nvidia' | 'openrouter' | 'ollama' | 'claude-code' | 'codex', reply: string, model: string, usageData?: ChatUsage, label: string = provider) => {
      recordUsage(usageData);
      bus.addChatMessage({ botId, role: 'assistant', content: reply, model, provider, usage: usageData });
      bus.setBotState(botId, 'idle', `Ready (${label})`);
      scheduleHandoffMentions(botId, reply, opts.hop);
      return { status: 200, body: { ok: true, provider, reply, usage: usageData } };
    };

    if (useClaudeSub) {
      const ccRes = await subs.runClaude(planSafeBot, text);
      if (ccRes.ok) {
        if (ccRes.sessionId && ccRes.sessionId !== bot.sessionId) bus.updateBot(botId, { sessionId: ccRes.sessionId });
        return finishOk('claude-code', ccRes.text, ccRes.model, ccRes.usage, 'Claude Sub');
      }
      bus.addChatMessage({ botId, role: 'system', content: `Claude Code: ${ccRes.error}` });
      bus.setBotState(botId, 'error', ccRes.error?.slice(0, 80) ?? 'Claude error');
      return { status: 200, body: { ok: false, offline: true, reply: ccRes.error } };
    }

    if (useCodexSub) {
      const cxRes = await subs.runCodex(planSafeBot, text, {
        reasoningEffort: cfgNow.modelReasoningEffort ?? 'medium',
        onProgress: (label) => throttledProgress(botId, label),
        onThinking: (thought) => {
          bus.addChatMessage({
            botId,
            role: 'tool',
            toolName: 'Thinking',
            toolStatus: 'ok',
            content: thought,
          });
        },
        onToolEvent: (evt) => {
          bus.addChatMessage({
            botId,
            role: 'tool',
            toolName: evt.name,
            toolStatus: evt.status,
            content: evt.summary,
          });
        },
      });
      if (cxRes.ok) {
        health = { ...health, codex: { ...health.codex, rateLimits: subs.readCodexRateLimits() } };
        bus.emitStudioEvent({ type: 'health:update', payload: health });
        return finishOk('codex', cxRes.text, cxRes.model, cxRes.usage, 'Codex Sub');
      }
      bus.addChatMessage({ botId, role: 'system', content: `Codex: ${cxRes.error}` });
      bus.setBotState(botId, 'error', cxRes.error?.slice(0, 80) ?? 'Codex error');
      return { status: 200, body: { ok: false, offline: true, reply: cxRes.error } };
    }

    if (useOpenRouter) {
      const history = bus.getChatMessages(botId, 20);
      const orRes = await openRouter.chat(planSafeBot, history.slice(0, -1), text);
      if (orRes.ok) return finishOk('openrouter', orRes.text, orRes.model, orRes.usage, 'OpenRouter :free');
      bus.addChatMessage({ botId, role: 'system', content: `OpenRouter: ${orRes.error}` });
      bus.setBotState(botId, 'error', orRes.error?.slice(0, 80) ?? 'OpenRouter error');
      return { status: 200, body: { ok: false, offline: true, reply: orRes.error } };
    }

    if (useOllama) {
      const history = bus.getChatMessages(botId, 20);
      const olRes = await ollama.chat(planSafeBot, history.slice(0, -1), text);
      if (olRes.ok) return finishOk('ollama', olRes.text, olRes.model, olRes.usage, 'Ollama Local');
      bus.addChatMessage({ botId, role: 'system', content: `Ollama: ${olRes.error}` });
      bus.setBotState(botId, 'error', olRes.error?.slice(0, 80) ?? 'Ollama error');
      return { status: 200, body: { ok: false, offline: true, reply: olRes.error } };
    }

    if (useNvidiaDirect) {
      if (!nvidia.getHealth().configured) {
        const reply = 'NVIDIA API klíč není nastaven. Otevři **Settings**, vlož `nvapi-...` klíč, nebo přepni na **OC**.';
        bus.addChatMessage({ botId, role: 'system', content: reply });
        bus.setBotState(botId, 'idle', 'Waiting for NVIDIA key');
        return { status: 200, body: { ok: false, offline: true, reply } };
      }
      const history = bus.getChatMessages(botId, 20);
      const contextSummary = JSON.stringify({
        project: projectIndex
          ? {
              uprojectFile: projectIndex.uprojectFile,
              engineAssociation: projectIndex.engineAssociation,
              totalAssets: projectIndex.totalAssets,
              totalCppFiles: projectIndex.totalCppFiles,
              cppModules: projectIndex.cppModules.map((m) => ({ name: m.name, files: m.files, classes: m.classes.slice(0, 10) })),
              contentFolders: projectIndex.contentFolders.slice(0, 12),
            }
          : 'No UE 5.9 project selected yet (configure in Settings -> Engine & Cesty).',
        health: {
          ueMcpReachable: health.ueMcp.reachable,
          opencodeRunning: health.opencode.running,
          kimodoReachable: health.kimodo.reachable,
          kimodoModels: health.kimodo.availableModels,
        },
        activeLocks: lockGate.listLocks().length,
        activeTasks: bus.listTasks().filter((t) => t.status !== 'done').slice(0, 10).map((t) => ({ id: t.id, title: t.title, status: t.status, assignee: t.assignee })),
      });
      const abortCtrl = new AbortController();
      const prevCtrl = activeAbortControllers.get(botId);
      if (prevCtrl) prevCtrl.abort();
      activeAbortControllers.set(botId, abortCtrl);
      let nvRes;
      try {
        nvRes = await nvidia.chat(planSafeBot, history.slice(0, -1), effectiveUserText, {
          contextSummary,
          signal: abortCtrl.signal,
          tools: availableToolsForMode,
          executeTool: async (name, args) => {
            const rpc = await studioMcp.handleJsonRpc(botId, {
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name, arguments: args },
            });
            const body = rpc.body as { result?: { isError?: boolean; content?: Array<{ text?: string }> }; error?: { message?: string } };
            if (body?.error) return { ok: false, output: body.error.message ?? 'Tool error' };
            const output = body?.result?.content?.map((c) => c.text ?? '').join('\n') ?? '';
            return { ok: !body?.result?.isError, output };
          },
          onProgress: (label) => {
            throttledProgress(botId, label);
          },
          onStream: (evt) => {
            bus.emitStudioEvent({
              type: 'chat:stream',
              payload: { botId, delta: evt.delta, thinkingDelta: evt.thinkingDelta, model: evt.model },
            });
          },
          onThinking: (thought) => {
            bus.addChatMessage({
              botId,
              role: 'tool',
              toolName: 'Thinking',
              toolStatus: 'ok',
              content: thought,
            });
          },
          onToolEvent: (evt) => {
            bus.addChatMessage({
              botId,
              role: 'tool',
              toolName: evt.name,
              toolStatus: evt.status,
              content: evt.summary,
            });
          },
        });
      } finally {
        bus.emitStudioEvent({ type: 'chat:stream', payload: { botId, done: true } });
        if (activeAbortControllers.get(botId) === abortCtrl) {
          activeAbortControllers.delete(botId);
        }
      }
      if (nvRes.aborted) {
        bus.addChatMessage({ botId, role: 'system', content: '⏹ Běh zrušen uživatelem.' });
        bus.setBotState(botId, 'idle', 'Zrušeno');
        return { status: 200, body: { ok: false, aborted: true, reply: 'Zrušeno uživatelem.' } };
      }
      if (nvRes.ok) return finishOk('nvidia', nvRes.text, nvRes.model, nvRes.usage, 'NVIDIA NIM');
      bus.addChatMessage({ botId, role: 'system', content: `NVIDIA API error: ${nvRes.error}` });
      bus.setBotState(botId, 'error', nvRes.error?.slice(0, 80) ?? 'NVIDIA error');
      return { status: 502, body: { ok: false, error: nvRes.error } };
    }

    // OpenCode v2 execution path
    const ocHealth = await opencode.probeServer();
    if (!ocHealth.installed) {
      const reply = 'OpenCode CLI nebyl nalezen. Nainstaluj: `npm install -g @opencode/cli@latest`, nebo přepni na **NVIDIA** / **Codex**.';
      bus.addChatMessage({ botId, role: 'system', content: reply });
      bus.setBotState(botId, 'idle', 'OpenCode CLI missing');
      return { status: 200, body: { ok: false, offline: true, reply } };
    }

    const effectiveModel =
      cfgNow.activeProvider === 'opencode' && !bot.model.startsWith('opencode/') && !nvidia.getHealth().configured
        ? 'opencode/deepseek-v4.1-flash-free'
        : bot.model;

    const result = await opencode.sendPromptToBot(bot, text, {
      nvidiaApiKey: nvidia.resolveApiKey().key || undefined,
      modelOverride: effectiveModel,
      onToolEvent: (evt) => {
        bus.addChatMessage({
          botId,
          role: 'tool',
          toolName: evt.name,
          toolStatus: evt.status,
          content: evt.summary,
        });
      },
    });

    if (result.ok) {
      if (result.sessionId && result.sessionId !== bot.sessionId) bus.updateBot(botId, { sessionId: result.sessionId });
      return finishOk('opencode', result.text, result.model ?? effectiveModel, result.usage, 'OpenCode v2');
    }
    bus.addChatMessage({ botId, role: 'system', content: `OpenCode error: ${result.error}` });
    bus.setBotState(botId, 'error', result.error?.slice(0, 80) ?? 'Error');
    return { status: 502, body: { ok: false, error: result.error } };
  }

  // Seed welcome system message once if board is empty
  if (bus.readMessages({ limit: 1 }).length === 0) {
    bus.postMessage({
      from: 'system',
      channel: 'system',
      mentions: [],
      content:
        'Virtual Studio online. UE 5.9 Guard Proxy: /mcp/ue/<botId> | Coordination Bus: /mcp/studio/<botId> | Configure UE project & OpenCode in Settings.',
    });
  }

  const server = http.createServer(async (req, res) => {
    setCors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', `http://127.0.0.1:${configStore.get().orchestratorPort}`);
    const pathname = url.pathname;

    try {
      // --- Studio Coordination MCP endpoint (/mcp/studio/:botId) ---
      if (pathname === '/mcp/studio' || pathname.startsWith('/mcp/studio/')) {
        const botId = (pathname.split('/')[3] || String(req.headers['x-bot-id'] || 'director')).trim();
        if (req.method !== 'POST') {
          res.writeHead(405, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Use POST JSON-RPC 2.0' }));
          return;
        }
        const text = await readBody(req);
        const payload = text.trim() ? JSON.parse(text) : null;
        const result = await studioMcp.handleJsonRpc(botId, payload);
        if (result.body === null) {
          res.writeHead(result.status);
          res.end();
        } else {
          sendJson(res, result.status, result.body);
        }
        return;
      }

      // --- Guarded UE 5.9 MCP Proxy endpoint (/mcp/ue/:botId) ---
      if (pathname === '/mcp/ue' || pathname.startsWith('/mcp/ue/')) {
        const botId = (pathname.split('/')[3] || String(req.headers['x-bot-id'] || 'director')).trim();
        const bodyText = req.method === 'GET' || req.method === 'DELETE' ? '' : await readBody(req);
        const fwd = await ueProxy.forward(botId, req.method ?? 'POST', bodyText, req.headers);
        res.writeHead(fwd.status, fwd.headers);
        res.end(fwd.body);
        return;
      }

      // --- REST API for Desktop UI ---
      if (pathname === '/api/snapshot' && req.method === 'GET') {
        sendJson(res, 200, getSnapshot());
        return;
      }

      if (pathname === '/api/health' && req.method === 'GET') {
        sendJson(res, 200, await refreshHealth(true));
        return;
      }

      if (pathname === '/api/config' && req.method === 'PUT') {
        const patch = JSON.parse((await readBody(req)) || '{}') as Partial<StudioConfig>;
        const prevPath = configStore.get().ueProjectPath;
        // Do not overwrite existing saved API keys with empty masked inputs
        if (patch.nvidiaApiKey === '') delete patch.nvidiaApiKey;
        if (patch.openRouterApiKey === '') delete patch.openRouterApiKey;
        if (patch.elevenLabsApiKey === '') delete patch.elevenLabsApiKey;
        if (patch.freesoundApiKey === '') delete patch.freesoundApiKey;
        const updated = configStore.update(patch);
        if (patch.botModels) {
          for (const [id, model] of Object.entries(patch.botModels)) {
            bus.updateBot(id, { model });
          }
        }
        if (patch.ueProjectPath !== undefined && patch.ueProjectPath !== prevPath) {
          projectIndex = updated.ueProjectPath ? scanUeProject(updated.ueProjectPath) : null;
          bus.emitStudioEvent({ type: 'project:index', payload: projectIndex });
        }
        const masked = safeConfig();
        bus.emitStudioEvent({ type: 'config:update', payload: masked });
        await refreshHealth();
        sendJson(res, 200, masked);
        return;
      }

      if (pathname === '/api/project/scan' && req.method === 'POST') {
        const cfg = configStore.get();
        projectIndex = cfg.ueProjectPath ? scanUeProject(cfg.ueProjectPath) : null;
        bus.emitStudioEvent({ type: 'project:index', payload: projectIndex });
        sendJson(res, 200, projectIndex);
        return;
      }

      // --- UE 5.9 / Blender / Kimodo Quick Actions ---
      if (pathname === '/api/ue/projects' && req.method === 'GET') {
        const baseDir = path.join(os.homedir(), 'Documents', 'Unreal Projects');
        const projects: Array<{ name: string; dir: string; uproject: string; modifiedAt: number }> = [];
        if (fs.existsSync(baseDir)) {
          for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const dir = path.join(baseDir, entry.name);
            try {
              const file = fs.readdirSync(dir).find((f) => f.endsWith('.uproject'));
              if (file) {
                const full = path.join(dir, file);
                projects.push({
                  name: file.replace(/\.uproject$/i, ''),
                  dir,
                  uproject: full,
                  modifiedAt: fs.statSync(full).mtimeMs,
                });
              }
            } catch {
              // ignore unreadable folder
            }
          }
        }
        projects.sort((a, b) => b.modifiedAt - a.modifiedAt);
        sendJson(res, 200, { projects });
        return;
      }

      if (pathname === '/api/ue/launch' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { projectDir?: string };
        const dir = body.projectDir?.trim() || configStore.get().ueProjectPath;
        if (!dir || !fs.existsSync(dir)) {
          sendJson(res, 400, { error: 'Vyber nejdřív složku UE 5.9 projektu (např. vietcong nebo MyProject).' });
          return;
        }
        // Single-instance guard: refuse to open a second Unreal Editor window if MCP is already live.
        const probeNow = await ueProxy.probe();
        if (probeNow.reachable) {
          sendJson(res, 200, {
            ok: true,
            alreadyRunning: true,
            message: 'UE 5.9 Editor už běží (MCP :8000 je online) — nespouštím druhé okno.',
            projectDir: dir,
          });
          return;
        }
        const uproj = fs.readdirSync(dir).find((f) => f.endsWith('.uproject'));
        if (!uproj) {
          sendJson(res, 400, { error: `Ve složce nebyl nalezen .uproject soubor: ${dir}` });
          return;
        }
        const ueExe = 'C:\\Program Files\\Epic Games\\UE_5.9\\Engine\\Binaries\\Win64\\UnrealEditor.exe';
        if (!fs.existsSync(ueExe)) {
          sendJson(res, 404, { error: `Nenalezen UnrealEditor.exe v ${ueExe}` });
          return;
        }
        const fullProj = path.join(dir, uproj);
        configStore.update({ ueProjectPath: dir });
        projectIndex = scanUeProject(dir);
        bus.emitStudioEvent({ type: 'project:index', payload: projectIndex });
        bus.emitStudioEvent({ type: 'config:update', payload: safeConfig() });
        spawn(ueExe, [fullProj], { detached: true, stdio: 'ignore' }).unref();
        bus.postMessage({
          from: 'system',
          channel: 'system',
          mentions: [],
          content: `[UE 5.9] Spouštím editor s projektem ${uproj}. MCP server (:8000) naběhne automaticky.`,
        });
        sendJson(res, 200, { ok: true, message: `Spouštím UE 5.9: ${uproj}`, projectDir: dir });
        return;
      }

      if (pathname === '/api/ue/open-folder' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { projectDir?: string };
        const dir = body.projectDir?.trim() || configStore.get().ueProjectPath;
        if (!dir || !fs.existsSync(dir)) {
          sendJson(res, 400, { error: 'Složka projektu není nastavená.' });
          return;
        }
        spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
        sendJson(res, 200, { ok: true, dir });
        return;
      }

      if (pathname === '/api/apps/blender' && req.method === 'POST') {
        const blenderExe = 'C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe';
        if (!fs.existsSync(blenderExe)) {
          sendJson(res, 404, { error: `Nenalezen Blender 5.3: ${blenderExe}` });
          return;
        }
        spawn(blenderExe, [], { detached: true, stdio: 'ignore' }).unref();
        sendJson(res, 200, { ok: true, message: 'Spouštím Blender 5.3.' });
        return;
      }

      if (pathname === '/api/ue/restart' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { projectDir?: string };
        const dir = body.projectDir?.trim() || configStore.get().ueProjectPath;
        if (!dir || !fs.existsSync(dir)) {
          sendJson(res, 400, { error: 'Vyber nejdřív složku UE 5.9 projektu.' });
          return;
        }
        const uproj = fs.readdirSync(dir).find((f) => f.endsWith('.uproject'));
        if (!uproj) {
          sendJson(res, 400, { error: `Ve složce nebyl nalezen .uproject: ${dir}` });
          return;
        }
        const ueExe = 'C:\\Program Files\\Epic Games\\UE_5.9\\Engine\\Binaries\\Win64\\UnrealEditor.exe';
        const fullProj = path.join(dir, uproj);
        configStore.update({ ueProjectPath: dir });
        bus.postMessage({
          from: 'system',
          channel: 'system',
          mentions: [],
          content: `[UE 5.9] Restartuji Unreal Editor s projektem ${uproj}...`,
        });
        const killer = spawn('powershell.exe', ['-NoProfile', '-Command', 'Stop-Process -Name UnrealEditor -Force -ErrorAction SilentlyContinue'], {
          windowsHide: true,
        });
        await new Promise<void>((r) => killer.on('close', () => r()));
        setTimeout(() => {
          spawn(ueExe, [fullProj], { detached: true, stdio: 'ignore' }).unref();
        }, 1200);
        sendJson(res, 200, { ok: true, message: `Restartuji UE 5.9: ${uproj}` });
        return;
      }

      if (pathname === '/api/ue/build' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { projectDir?: string };
        const dir = body.projectDir?.trim() || configStore.get().ueProjectPath;
        if (!dir || !fs.existsSync(dir)) {
          sendJson(res, 400, { error: 'Vyber nejdřív složku UE 5.9 projektu.' });
          return;
        }
        const uproj = fs.readdirSync(dir).find((f) => f.endsWith('.uproject'));
        if (!uproj) {
          sendJson(res, 400, { error: `Ve složce nebyl nalezen .uproject: ${dir}` });
          return;
        }
        const gate = await lockGate.requestCompile({
          requestedBy: 'cpp-dev',
          reason: `UBT Build ${uproj}`,
          activeUeBots: bus.getActiveUeBots(),
          waitTimeoutMs: configStore.get().compileWaitTimeoutMs,
        });
        if (!gate.allowed) {
          sendJson(res, 409, { ok: false, error: gate.message });
          return;
        }
        const target = `${uproj.replace(/\.uproject$/i, '')}Editor`;
        const buildBat = 'C:\\Program Files\\Epic Games\\UE_5.9\\Engine\\Build\\BatchFiles\\Build.bat';
        const fullProj = path.join(dir, uproj);
        if (!fs.existsSync(buildBat)) {
          lockGate.finishCompile('cpp-dev', false, undefined, 'Build.bat nenalezen', true);
          sendJson(res, 404, { error: `Nenalezen Build.bat: ${buildBat}` });
          return;
        }
        const proc = spawn('cmd.exe', ['/c', buildBat, target, 'Win64', 'Development', fullProj, '-WaitMutex', '-FromMsBuild'], {
          cwd: dir,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let output = '';
        proc.stdout.on('data', (d: Buffer) => (output += d.toString('utf8')));
        proc.stderr.on('data', (d: Buffer) => (output += d.toString('utf8')));
        proc.on('close', (code) => {
          const ok = code === 0;
          const tail = output.trim().slice(-400);
          lockGate.finishCompile('cpp-dev', ok, ok ? `UBT ${target} OK` : undefined, ok ? undefined : tail, true);
        });
        sendJson(res, 202, { ok: true, message: `Spuštěn UBT build (${target}). Výsledek se objeví na Boardu a v Pre-Compile Gate.` });
        return;
      }

      if (pathname === '/api/ue/save-all' && req.method === 'POST') {
        const rpc = JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'call_tool',
            arguments: { tool_name: 'EditorToolset.SaveAll', arguments: {} },
          },
        });
        const fwd = await ueProxy.forward('director', 'POST', rpc, {});
        const ok = fwd.status >= 200 && fwd.status < 300 && !/"isError"\s*:\s*true/i.test(fwd.body);
        sendJson(res, ok ? 200 : 502, {
          ok,
          message: ok ? 'Save All odesláno do UE 5.9.' : 'UE 5.9 MCP je offline nebo nepodporuje SaveAll — ulož ručně v editoru (Ctrl+Shift+S).',
          raw: fwd.body.slice(0, 300),
        });
        return;
      }

      if (pathname === '/api/ue/pie' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { action?: 'start' | 'stop' | 'toggle' };
        const hasPie = lockGate.listLocks().some((l) => l.scope === 'pie');
        const desired = body.action === 'stop' ? 'stop' : body.action === 'start' ? 'start' : hasPie ? 'stop' : 'start';
        if (desired === 'start') {
          const check = lockGate.canMutateUe('qa-playtest', 'StartPIE');
          if (!check.allowed) {
            sendJson(res, 409, { ok: false, error: check.reason });
            return;
          }
          lockGate.acquire('qa-playtest', 'pie', 'ue:pie', 'Manual PIE toggle from UI');
          const rpc = JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'call_tool', arguments: { tool_name: 'EditorToolset.StartPIE', arguments: {} } },
          });
          const fwd = await ueProxy.forward('qa-playtest', 'POST', rpc, {});
          sendJson(res, 200, { ok: true, active: true, message: 'PIE spuštěno (zámek `pie` aktivní).', status: fwd.status });
        } else {
          lockGate.release('qa-playtest', 'pie', 'ue:pie', true);
          const rpc = JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'call_tool', arguments: { tool_name: 'EditorToolset.StopPIE', arguments: {} } },
          });
          const fwd = await ueProxy.forward('qa-playtest', 'POST', rpc, {});
          sendJson(res, 200, { ok: true, active: false, message: 'PIE zastaveno (zámek `pie` uvolněn).', status: fwd.status });
        }
        return;
      }

      if (pathname === '/api/ue/screenshot' && req.method === 'POST') {
        const rpc = JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'call_tool',
            arguments: { tool_name: 'SceneCaptureToolset.CaptureViewport', arguments: {} },
          },
        });
        const fwd = await ueProxy.forward('qa-playtest', 'POST', rpc, {});
        const ok = fwd.status >= 200 && fwd.status < 300;
        let preview: string | undefined;
        try {
          const parsed = JSON.parse(fwd.body) as {
            result?: { content?: Array<{ type?: string; data?: string; mimeType?: string }> };
          };
          const img = parsed.result?.content?.find((c) => c.type === 'image' && c.data);
          if (img?.data) {
            preview = `data:${img.mimeType || 'image/png'};base64,${img.data}`;
          }
        } catch {
          // ignore
        }
        sendJson(res, ok ? 200 : 502, {
          ok,
          message: preview
            ? 'Screenshot viewportu zachycen.'
            : ok
              ? 'Požadavek CaptureViewport odeslán do UE 5.9 MCP.'
              : 'UE 5.9 MCP je offline — otevři nejdřív editor.',
          preview,
          raw: fwd.body.slice(0, 300),
        });
        return;
      }

      // --- UE 5.9 C++ UnrealStudioBridge Heartbeat ---
      if (pathname === '/api/ue/heartbeat' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, editorHeartbeat });
        return;
      }

      if (pathname === '/api/ue/heartbeat' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as Partial<UeEditorHeartbeat>;
        editorHeartbeat = {
          projectName: String(body.projectName ?? ''),
          mapName: String(body.mapName ?? ''),
          dirtyPackageCount: Number(body.dirtyPackageCount ?? 0),
          pieActive: Boolean(body.pieActive),
          recordingAudio: Boolean(body.recordingAudio),
          selectedAssets: Array.isArray(body.selectedAssets) ? body.selectedAssets.slice(0, 30).map(String) : [],
          recentErrors: Array.isArray(body.recentErrors) ? body.recentErrors.slice(0, 20).map(String) : [],
          receivedAt: Date.now(),
        };
        // Auto-Lock guard: protect unsaved human edits in UE 5.9 from bot overwrites
        if (editorHeartbeat.dirtyPackageCount > 0) {
          lockGate.acquire(
            'human-editor',
            'global-editor',
            `ue:map:${editorHeartbeat.mapName || 'active'}`,
            `Human editor has ${editorHeartbeat.dirtyPackageCount} unsaved package(s)`,
            15000,
          );
        } else {
          lockGate.release('human-editor', 'global-editor', undefined, true);
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      // --- 1-Click Studio Doctor ---
      if (pathname === '/api/doctor' && req.method === 'GET') {
        const h = await refreshHealth(false);
        let ueProcCount = 0;
        try {
          const { execFileSync } = await import('node:child_process');
          const out = execFileSync(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Name UnrealEditor -ErrorAction SilentlyContinue).Count'],
            { encoding: 'utf8', timeout: 4000 },
          );
          ueProcCount = Number(out.trim()) || 0;
        } catch {
          ueProcCount = 0;
        }
        const memCount = memoryStore.list({ limit: 500 }).length;
        const activeLocks = lockGate.listLocks().length;
        const rl = h.codex.rateLimits;
        const checks = [
          {
            id: 'ue-single-instance',
            label: 'UE 5.9 počet oken',
            ok: ueProcCount <= 1,
            detail: ueProcCount === 0 ? 'Žádný editor neběží' : ueProcCount === 1 ? 'OK — běží přesně 1 okno' : `POZOR: běží ${ueProcCount} oken!`,
          },
          {
            id: 'ue-mcp',
            label: 'UE 5.9 MCP (:8000)',
            ok: h.ueMcp.reachable,
            detail: h.ueMcp.reachable ? `Online (${h.ueMcp.latencyMs ?? 0} ms)` : 'Offline — otevři projekt v UE 5.9',
          },
          {
            id: 'kimodo',
            label: 'Kimodo (:8094)',
            ok: h.kimodo.reachable,
            detail: h.kimodo.reachable ? `Online (${(h.kimodo.availableModels ?? []).join(', ')})` : 'Offline',
          },
          {
            id: 'nvidia',
            label: 'NVIDIA NIM API',
            ok: h.nvidia.configured,
            detail: h.nvidia.configured ? `Aktivní (${h.nvidia.source})` : 'Chybí klíč',
          },
          {
            id: 'openrouter',
            label: 'OpenRouter :free',
            ok: h.openRouter.configured,
            detail: h.openRouter.configured ? `Aktivní (${h.openRouter.freeCount} free)` : 'Chybí klíč',
          },
          {
            id: 'codex',
            label: 'OpenAI Codex',
            ok: h.codex.loggedIn,
            detail: h.codex.loggedIn
              ? `Přihlášen${rl?.primaryUsedPercent !== undefined ? ` · 5h limit: ${rl.primaryUsedPercent}%` : ''}`
              : 'Nepřihlášen',
          },
          {
            id: 'opencode',
            label: 'OpenCode v2',
            ok: h.opencode.installed && h.opencode.running,
            detail: h.opencode.installed ? (h.opencode.running ? `Běží (${h.opencode.version ?? 'v2'})` : 'Nainstalováno, neběží') : 'Nenalezeno',
          },
          {
            id: 'blender',
            label: 'Blender MCP',
            ok: h.blenderMcp.configured,
            detail: h.blenderMcp.configured ? `${h.blenderMcp.command} ${h.blenderMcp.args.join(' ')}` : 'Nenastaveno',
          },
          {
            id: 'memory',
            label: 'Studio Memory',
            ok: true,
            detail: `${memCount} uložených záznamů · ${activeLocks} aktivních zámků`,
          },
        ];
        sendJson(res, 200, { ok: true, checkedAt: Date.now(), checks });
        return;
      }

      // --- Persistent Studio Memory API ---
      if (pathname === '/api/memory' && req.method === 'GET') {
        const q = url.searchParams.get('q') ?? '';
        const scope = url.searchParams.get('scope') || undefined;
        const entries = q ? memoryStore.search(q, scope, 50) : memoryStore.list({ scope, limit: 80 });
        sendJson(res, 200, { entries, filePath: memoryStore.filePath });
        return;
      }

      if (pathname === '/api/memory' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as {
          title?: string;
          content?: string;
          scope?: string;
          category?: MemoryCategory;
          tags?: string[];
          pinned?: boolean;
        };
        if (!body.title?.trim() || !body.content?.trim()) {
          sendJson(res, 400, { error: 'title and content are required' });
          return;
        }
        const entry = memoryStore.upsert({
          scope: body.scope?.trim() || 'studio',
          category: body.category ?? 'decision',
          title: body.title,
          content: body.content,
          tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
          authorBotId: 'user',
          pinned: Boolean(body.pinned),
        });
        sendJson(res, 200, entry);
        return;
      }

      if (pathname.startsWith('/api/memory/') && req.method === 'DELETE') {
        const id = decodeURIComponent(pathname.slice('/api/memory/'.length));
        sendJson(res, 200, { ok: memoryStore.delete(id) });
        return;
      }

      // --- UnrealStudioBridge UE 5.9 Plugin Installer ---
      if (pathname === '/api/ue/install-plugin' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { projectDir?: string };
        const dir = body.projectDir?.trim() || configStore.get().ueProjectPath;
        if (!dir || !fs.existsSync(dir)) {
          sendJson(res, 400, { error: 'Vyber nejdřív složku UE 5.9 projektu.' });
          return;
        }
        const src = path.resolve(process.cwd(), 'ue-plugin', 'UnrealStudioBridge');
        if (!fs.existsSync(src)) {
          sendJson(res, 404, { error: `Zdroj pluginu nenalezen: ${src}` });
          return;
        }
        const dest = path.join(dir, 'Plugins', 'UnrealStudioBridge');
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.cpSync(src, dest, { recursive: true, force: true });
        bus.postMessage({
          from: 'system',
          channel: 'system',
          mentions: [],
          content: `[UE PLUGIN] Nainstalován UnrealStudioBridge do ${dest}. Restartuj UE Editor 5.9 pro aktivaci menu Tools -> Unreal Studio.`,
        });
        sendJson(res, 200, { ok: true, path: dest, message: `Plugin nainstalován do ${dest}` });
        return;
      }

      // --- 3D Asset Library Scanner & Safe Streamer ---
      if (pathname === '/api/assets/list' && req.method === 'GET') {
        const cfg = configStore.get();
        const roots: Array<{ label: string; dir: string }> = [];
        if (cfg.ueProjectPath && fs.existsSync(cfg.ueProjectPath)) {
          roots.push({ label: 'UE Project', dir: path.join(cfg.ueProjectPath, 'Content') });
        }
        roots.push({ label: 'Studio Data', dir: configStore.dataDir });
        const modelExts = new Set(['.glb', '.gltf', '.fbx', '.obj', '.blend']);
        const assetExts = new Set(['.uasset', '.umap']);
        const items: Array<{
          name: string;
          ext: string;
          fullPath: string;
          relPath: string;
          source: string;
          sizeBytes: number;
          previewable3d: boolean;
        }> = [];
        const walkAssets = (rootLabel: string, base: string, cur: string, depth: number) => {
          if (depth > 6 || items.length >= 250) return;
          let entries: fs.Dirent[];
          try {
            entries = fs.readdirSync(cur, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of entries) {
            if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'Intermediate') continue;
            const full = path.join(cur, e.name);
            if (e.isDirectory()) {
              walkAssets(rootLabel, base, full, depth + 1);
            } else if (e.isFile()) {
              const ext = path.extname(e.name).toLowerCase();
              if (!modelExts.has(ext) && !assetExts.has(ext)) continue;
              // Prioritize 3D models & Imports, cap raw uassets so list stays fast
              const isModel = modelExts.has(ext);
              if (!isModel && items.filter((i) => !i.previewable3d).length >= 120) continue;
              try {
                const st = fs.statSync(full);
                items.push({
                  name: e.name,
                  ext,
                  fullPath: full,
                  relPath: path.relative(base, full).replaceAll('\\', '/'),
                  source: rootLabel,
                  sizeBytes: st.size,
                  previewable3d: ext === '.glb' || ext === '.gltf',
                });
              } catch {
                // ignore
              }
            }
          }
        };
        for (const r of roots) {
          if (fs.existsSync(r.dir)) walkAssets(r.label, r.dir, r.dir, 0);
        }
        items.sort((a, b) => Number(b.previewable3d) - Number(a.previewable3d) || a.name.localeCompare(b.name));
        sendJson(res, 200, { assets: items });
        return;
      }

      if (pathname === '/api/assets/file' && req.method === 'GET') {
        const reqPath = url.searchParams.get('path') ?? '';
        if (!reqPath) {
          sendJson(res, 400, { error: 'path required' });
          return;
        }
        const resolved = path.resolve(reqPath);
        const allowedBases = [configStore.dataDir];
        const cfgProj = configStore.get().ueProjectPath;
        if (cfgProj) allowedBases.push(path.resolve(cfgProj));
        const isAllowed = allowedBases.some((b) => resolved.toLowerCase().startsWith(b.toLowerCase()));
        if (!isAllowed || !fs.existsSync(resolved)) {
          sendJson(res, 403, { error: 'Forbidden or missing asset' });
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        const mime =
          ext === '.glb'
            ? 'model/gltf-binary'
            : ext === '.gltf'
              ? 'model/gltf+json'
              : ext === '.mp3'
                ? 'audio/mpeg'
                : ext === '.wav'
                  ? 'audio/wav'
                  : ext === '.ogg'
                    ? 'audio/ogg'
                    : ext === '.flac'
                      ? 'audio/flac'
                      : 'application/octet-stream';
        const data = fs.readFileSync(resolved);
        res.writeHead(200, { 'content-type': mime, 'content-length': data.length, 'accept-ranges': 'bytes' });
        res.end(data);
        return;
      }

      // --- Project Audio / Sound Bank Scanner ---
      if (pathname === '/api/audio/list' && req.method === 'GET') {
        const cfg = configStore.get();
        const roots: Array<{ label: string; dir: string }> = [];
        if (cfg.ueProjectPath && fs.existsSync(cfg.ueProjectPath)) {
          roots.push({ label: 'UE Project', dir: path.join(cfg.ueProjectPath, 'Content') });
        }
        roots.push({ label: 'Studio Audio', dir: configStore.dataDir });
        const audioExts = new Set(['.wav', '.mp3', '.ogg', '.flac']);
        const items: Array<{
          name: string;
          ext: string;
          fullPath: string;
          relPath: string;
          source: string;
          category: 'voice' | 'sfx' | 'other';
          sizeBytes: number;
        }> = [];
        const walkAudio = (rootLabel: string, base: string, cur: string, depth: number) => {
          if (depth > 6 || items.length >= 250) return;
          let entries: fs.Dirent[];
          try {
            entries = fs.readdirSync(cur, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of entries) {
            if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'Intermediate') continue;
            const full = path.join(cur, e.name);
            if (e.isDirectory()) {
              walkAudio(rootLabel, base, full, depth + 1);
            } else if (e.isFile()) {
              const ext = path.extname(e.name).toLowerCase();
              if (!audioExts.has(ext)) continue;
              const rel = path.relative(base, full).replaceAll('\\', '/');
              const lower = rel.toLowerCase();
              const category: 'voice' | 'sfx' | 'other' =
                /voice|dialog|vo-|speech|npc/.test(lower)
                  ? 'voice'
                  : /sfx|sound|footstep|gun|door|fx|audio/.test(lower)
                    ? 'sfx'
                    : 'other';
              try {
                const st = fs.statSync(full);
                items.push({ name: e.name, ext, fullPath: full, relPath: rel, source: rootLabel, category, sizeBytes: st.size });
              } catch {
                // ignore
              }
            }
          }
        };
        for (const r of roots) {
          if (fs.existsSync(r.dir)) walkAudio(r.label, r.dir, r.dir, 0);
        }
        items.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
        sendJson(res, 200, { sounds: items });
        return;
      }

      if (pathname === '/api/audio/analyze' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as {
          filePath?: string;
          silenceThresholdDb?: number;
          minSilenceSec?: number;
        };
        const filePath = String(body.filePath ?? '').trim();
        if (!filePath) {
          sendJson(res, 400, { error: 'filePath je povinný.' });
          return;
        }
        try {
          const report = analyzeMissionWav(filePath, {
            silenceThresholdDb: typeof body.silenceThresholdDb === 'number' ? body.silenceThresholdDb : -45,
            minSilenceSec: typeof body.minSilenceSec === 'number' ? body.minSilenceSec : 2.0,
          });
          bus.postMessage({
            from: 'sound-designer',
            channel: 'studio',
            mentions: [],
            content: `[AUDIO ANALYSIS] ${path.basename(filePath)} — ${report.summaryCz}`,
          });
          sendJson(res, 200, report);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (pathname === '/api/models/test-free' && req.method === 'POST') {
        const cfg = configStore.get();
        const nvKey = nvidia.resolveApiKey().key;
        const nvBase = (cfg.nvidiaApiBaseUrl || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');
        const orKey = openRouter.resolveApiKey().key;
        const olUrl = (cfg.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');

        type ProbeTarget = { provider: 'nvidia' | 'openrouter' | 'ollama'; model: string; url: string; headers: Record<string, string>; body: string };
        const targets: ProbeTarget[] = [];

        if (nvKey) {
          for (const m of CURATED_NVIDIA_MODELS) {
            targets.push({
              provider: 'nvidia',
              model: m,
              url: `${nvBase}/chat/completions`,
              headers: { 'content-type': 'application/json', authorization: `Bearer ${nvKey}` },
              body: JSON.stringify({ model: m, messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 12 }),
            });
          }
        }
        if (orKey) {
          const orModels = await openRouter.listFreeModels();
          for (const m of orModels.slice(0, 12)) {
            const clean = m.id.replace(/^openrouter\//, '');
            targets.push({
              provider: 'openrouter',
              model: m.id,
              url: 'https://openrouter.ai/api/v1/chat/completions',
              headers: { 'content-type': 'application/json', authorization: `Bearer ${orKey}` },
              body: JSON.stringify({ model: clean, messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 12 }),
            });
          }
        }
        const olHealth = await ollama.probe();
        if (olHealth.reachable) {
          for (const m of olHealth.models.slice(0, 6)) {
            targets.push({
              provider: 'ollama',
              model: `ollama/${m}`,
              url: `${olUrl}/api/generate`,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ model: m, prompt: 'OK', stream: false, options: { num_predict: 4 } }),
            });
          }
        }

        const results: Array<{ provider: string; model: string; ok: boolean; latencyMs: number; status?: number; error?: string }> = [];
        const concurrency = 4;
        for (let i = 0; i < targets.length; i += concurrency) {
          const batch = targets.slice(i, i + concurrency);
          const batchRes = await Promise.all(
            batch.map(async (t) => {
              const start = Date.now();
              try {
                const resp = await fetch(t.url, {
                  method: 'POST',
                  headers: t.headers,
                  body: t.body,
                  signal: AbortSignal.timeout(10000),
                });
                const latencyMs = Date.now() - start;
                if (resp.ok) {
                  return { provider: t.provider, model: t.model, ok: true, latencyMs, status: resp.status };
                }
                const txt = await resp.text();
                return { provider: t.provider, model: t.model, ok: false, latencyMs, status: resp.status, error: txt.slice(0, 140) };
              } catch (e) {
                return {
                  provider: t.provider,
                  model: t.model,
                  ok: false,
                  latencyMs: Date.now() - start,
                  error: e instanceof Error ? e.message : String(e),
                };
              }
            }),
          );
          results.push(...batchRes);
        }

        results.sort((a, b) => Number(b.ok) - Number(a.ok) || a.latencyMs - b.latencyMs);
        sendJson(res, 200, {
          ok: true,
          testedAt: Date.now(),
          totalCount: results.length,
          workingCount: results.filter((r) => r.ok).length,
          results,
        });
        return;
      }

      if (pathname === '/api/opencode/models' && req.method === 'GET') {
        const [ocModels, nvModels, orModels, olModels] = await Promise.all([
          opencode.fetchModels(),
          nvidia.listModels(),
          openRouter.listFreeModels(),
          ollama.listModels(),
        ]);
        const codexModels = buildCodexModelInfos(subs.listCodexModels());
        const catalog = mergeModelCatalog(ocModels, nvModels, [...codexModels, ...olModels, ...orModels]);
        sendJson(res, 200, {
          models: catalog.map((m) => m.id),
          catalog,
        });
        return;
      }

      if (pathname === '/api/audio/freesound/search' && req.method === 'GET') {
        const q = url.searchParams.get('q') ?? '';
        const resFs = await freesound.searchSfx(q, 8);
        sendJson(res, resFs.ok ? 200 : 400, resFs);
        return;
      }

      if (pathname === '/api/audio/freesound/download' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { id: number; name: string; previewUrl: string };
        const outDir = configStore.get().ueProjectPath
          ? path.join(configStore.get().ueProjectPath, 'Content', 'Imports', 'Audio', 'SFX')
          : path.join(configStore.dataDir, 'audio-sfx');
        const dl = await freesound.downloadPreview(body, outDir);
        if (dl.ok && dl.path) {
          bus.postMessage({
            from: 'level-env',
            channel: 'studio',
            mentions: ['bp-tech'],
            content: `[FREESOUND SFX] Saved ${path.basename(dl.path)} -> ${dl.path}`,
          });
        }
        sendJson(res, dl.ok ? 200 : 502, dl);
        return;
      }

      if (pathname === '/api/opencode/sync-global' && req.method === 'POST') {
        const result = opencode.writeGlobalOpenCodeConfig();
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      // --- Free NVIDIA GenAI 2D (FLUX / SD3) & 3D (TRELLIS) + OpenArt MCP endpoints ---
      if (pathname === '/api/genai/endpoints' && req.method === 'GET') {
        sendJson(res, 200, {
          images: NVIDIA_IMAGE_ENDPOINTS,
          trellis: { id: 'microsoft/trellis', label: 'Microsoft TRELLIS (Text → 3D GLB)', url: NVIDIA_TRELLIS_URL },
          openart: { mcpUrl: 'https://mcp.openart.ai/mcp', auth: 'OAuth 2.0 (free trial credits + packs)' },
        });
        return;
      }

      if (pathname === '/api/genai/image' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as {
          prompt?: string;
          modelId?: string;
          width?: number;
          height?: number;
        };
        if (!body.prompt?.trim()) {
          sendJson(res, 400, { error: 'prompt is required' });
          return;
        }
        const outDir = configStore.get().ueProjectPath
          ? path.join(configStore.get().ueProjectPath, 'Content', 'Imports', 'GenAI')
          : path.join(configStore.dataDir, 'genai-assets');
        const resImg = await nvidia.generateImage({
          prompt: body.prompt.trim(),
          modelId: body.modelId,
          width: body.width,
          height: body.height,
          outputDir: outDir,
        });
        if (resImg.ok && resImg.path) {
          bus.postMessage({
            from: 'blender-artist',
            channel: 'studio',
            mentions: ['level-env'],
            content: `[NVIDIA GENAI PNG] ${path.basename(resImg.path)} saved to ${resImg.path}`,
          });
        }
        sendJson(res, resImg.ok ? 200 : 502, resImg);
        return;
      }

      if (pathname === '/api/genai/3d' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { prompt?: string; seed?: number };
        if (!body.prompt?.trim()) {
          sendJson(res, 400, { error: 'prompt is required' });
          return;
        }
        const outDir = configStore.get().ueProjectPath
          ? path.join(configStore.get().ueProjectPath, 'Content', 'Imports', 'Trellis')
          : path.join(configStore.dataDir, 'trellis-assets');
        const res3d = await nvidia.generate3dTrellis({
          prompt: body.prompt.trim(),
          seed: body.seed,
          outputDir: outDir,
        });
        if (res3d.ok && res3d.path) {
          bus.postMessage({
            from: 'blender-artist',
            channel: 'studio',
            mentions: ['level-env'],
            content: `[NVIDIA TRELLIS 3D GLB] ${path.basename(res3d.path)} saved to ${res3d.path}`,
          });
        }
        sendJson(res, res3d.ok ? 200 : 502, res3d);
        return;
      }

      // --- Subscription Login (Claude Code & Codex desktop OAuth) ---
      if (pathname === '/api/auth/claude/login' && req.method === 'POST') {
        sendJson(res, 200, await subs.openClaudeLogin());
        return;
      }

      if (pathname === '/api/auth/codex/login' && req.method === 'POST') {
        sendJson(res, 200, await subs.openCodexLogin());
        return;
      }

      // One-click OAuth for remote MCP servers (ElevenLabs, OpenArt, GitHub) via OpenCode CLI
      const mcpAuthMatch = pathname.match(/^\/api\/mcp\/auth\/(elevenlabs|openart|github)$/i);
      if (mcpAuthMatch && req.method === 'POST') {
        const name = mcpAuthMatch[1].toLowerCase() as 'elevenlabs' | 'openart' | 'github';
        sendJson(res, 200, await opencode.launchMcpOAuth(name));
        return;
      }

      // --- ElevenLabs Audio (SFX + Voiceover) ---
      if (pathname === '/api/audio/sfx' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { prompt?: string; durationSeconds?: number };
        if (!body.prompt?.trim()) {
          sendJson(res, 400, { error: 'prompt is required' });
          return;
        }
        const outDir = configStore.get().ueProjectPath
          ? path.join(configStore.get().ueProjectPath, 'Content', 'Imports', 'Audio', 'SFX')
          : path.join(configStore.dataDir, 'audio-sfx');
        const r = await elevenLabs.generateSfx({
          prompt: body.prompt.trim(),
          durationSeconds: body.durationSeconds,
          outputDir: outDir,
        });
        if (r.ok && r.path) {
          bus.postMessage({
            from: 'level-env',
            channel: 'studio',
            mentions: ['bp-tech'],
            content: `[ELEVENLABS SFX] Saved ${path.basename(r.path)} -> ${r.path}`,
          });
        }
        sendJson(res, r.ok ? 200 : 502, r);
        return;
      }

      if (pathname === '/api/audio/tts' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { text?: string; voiceId?: string };
        if (!body.text?.trim()) {
          sendJson(res, 400, { error: 'text is required' });
          return;
        }
        const outDir = configStore.get().ueProjectPath
          ? path.join(configStore.get().ueProjectPath, 'Content', 'Imports', 'Audio', 'Voice')
          : path.join(configStore.dataDir, 'audio-voice');
        const r = await elevenLabs.generateTts({
          text: body.text.trim(),
          voiceId: body.voiceId,
          outputDir: outDir,
        });
        if (r.ok && r.path) {
          bus.postMessage({
            from: 'bp-tech',
            channel: 'studio',
            mentions: [],
            content: `[ELEVENLABS VO] Saved ${path.basename(r.path)} -> ${r.path}`,
          });
        }
        sendJson(res, r.ok ? 200 : 502, r);
        return;
      }

      // --- Kimodo local motion server endpoints ---
      if (pathname === '/api/kimodo/models' && req.method === 'GET') {
        try {
          const [models, quantizations, animations] = await Promise.all([
            kimodo.listModels(),
            kimodo.listTextQuantizations(),
            kimodo.listAnimations(),
          ]);
          sendJson(res, 200, { models, quantizations, animations });
        } catch (err) {
          sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (pathname === '/api/kimodo/generate' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const lock = lockGate.acquire('motion-ai', 'kimodo-gpu', 'kimodo:vulkan', String(body.prompt ?? 'UI motion').slice(0, 60));
        if (!lock.ok) {
          sendJson(res, 409, { error: lock.conflict?.message ?? 'Kimodo GPU busy' });
          return;
        }
        try {
          const anim = await kimodo.generate(body);
          bus.recordMcpLog({
            botId: 'motion-ai',
            target: 'kimodo',
            method: 'POST',
            toolName: 'kimodo_generate_motion',
            status: 'ok',
            durationMs: 0,
            summary: `Queued ${anim.id} (${anim.model}, ${anim.frames}f)`,
          });
          bus.postMessage({
            from: 'motion-ai',
            channel: 'studio',
            mentions: ['blender-artist'],
            content: `[KIMODO] Queued motion ${anim.id} (${anim.model}, ${anim.frames}f): "${anim.prompt}"`,
          });
          sendJson(res, 202, anim);
        } catch (err) {
          sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
        } finally {
          lockGate.release('motion-ai', 'kimodo-gpu', 'kimodo:vulkan');
        }
        return;
      }

      const kimodoDlMatch = pathname.match(/^\/api\/kimodo\/download\/([a-zA-Z0-9_-]+)$/);
      if (kimodoDlMatch && req.method === 'POST') {
        const targetDir = configStore.get().ueProjectPath
          ? path.join(configStore.get().ueProjectPath, 'Content', 'Imports', 'Kimodo')
          : path.join(configStore.dataDir, 'kimodo-exports');
        try {
          const saved = await kimodo.downloadGlb(kimodoDlMatch[1], targetDir);
          bus.postMessage({
            from: 'motion-ai',
            channel: 'studio',
            mentions: ['blender-artist', 'bp-tech'],
            content: `[KIMODO GLB READY] Saved to ${saved.path} (${saved.bytes} bytes).`,
          });
          sendJson(res, 200, saved);
        } catch (err) {
          sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (pathname === '/api/opencode/start' && req.method === 'POST') {
        const resStart = await opencode.startServer();
        await refreshHealth();
        sendJson(res, resStart.ok ? 200 : 400, resStart);
        return;
      }

      if (pathname === '/api/opencode/config' && req.method === 'GET') {
        sendJson(res, 200, opencode.buildOpenCodeConfig());
        return;
      }

      if (pathname === '/api/opencode/export' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { targetDir?: string };
        const result = opencode.writeProjectOpenCodeConfig(body.targetDir);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      // Bot routes
      const botMatch = pathname.match(/^\/api\/bots\/([a-z0-9_-]+)(?:\/(chat|send|clear|abort))?$/i);
      if (botMatch) {
        const botId = botMatch[1] as BotId;
        const action = botMatch[2];
        if (action === 'abort' && req.method === 'POST') {
          const ctrl = activeAbortControllers.get(botId);
          if (ctrl) {
            ctrl.abort();
            activeAbortControllers.delete(botId);
          }
          bus.setBotState(botId, 'idle', 'Zrušeno uživatelem');
          sendJson(res, 200, { ok: true, aborted: Boolean(ctrl) });
          return;
        }
        const bot = bus.getBot(botId);
        if (!bot) {
          sendJson(res, 404, { error: `Unknown bot: ${botId}` });
          return;
        }
        if (!action && req.method === 'PATCH') {
          const patch = JSON.parse((await readBody(req)) || '{}');
          const updated = bus.updateBot(botId, patch);
          if (typeof patch.model === 'string') {
            configStore.update({ botModels: { [botId]: patch.model } });
          }
          sendJson(res, 200, updated);
          return;
        }
        if (action === 'chat' && req.method === 'GET') {
          sendJson(res, 200, { messages: bus.getChatMessages(botId, 200) });
          return;
        }
        if (action === 'clear' && req.method === 'POST') {
          bus.clearChatMessages(botId);
          bus.updateBot(botId, { sessionId: null });
          sendJson(res, 200, { ok: true });
          return;
        }
        if (action === 'send' && req.method === 'POST') {
          const body = JSON.parse((await readBody(req)) || '{}') as { text?: string };
          const text = String(body.text ?? '').trim();
          if (!text) {
            sendJson(res, 400, { error: 'text is required' });
            return;
          }
          const result = await dispatchPromptToBot(botId, text, { source: 'user', hop: 0 });
          sendJson(res, result.status, result.body);
          return;
        }
      }

      // Board messages
      if (pathname === '/api/board' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { content?: string; from?: string };
        const content = String(body.content ?? '').trim();
        if (!content) {
          sendJson(res, 400, { error: 'content is required' });
          return;
        }
        const msg = bus.postMessage({ from: body.from || 'user', content, channel: 'studio' });
        sendJson(res, 200, msg);
        return;
      }

      // Tasks
      if (pathname === '/api/tasks' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as Partial<StudioTask>;
        if (!body.title) {
          sendJson(res, 400, { error: 'title is required' });
          return;
        }
        const task = bus.createTask({
          title: body.title,
          description: body.description,
          assignee: body.assignee ?? null,
          createdBy: 'user',
          priority: body.priority,
          dependsOn: body.dependsOn,
          assetsTouched: body.assetsTouched,
        });
        sendJson(res, 200, task);
        return;
      }

      const taskMatch = pathname.match(/^\/api\/tasks\/([A-Z0-9-]+)$/i);
      if (taskMatch && req.method === 'PATCH') {
        const body = JSON.parse((await readBody(req)) || '{}') as Partial<StudioTask>;
        const updated = bus.updateTask(taskMatch[1], body, 'user');
        sendJson(res, updated ? 200 : 404, updated ?? { error: 'Task not found' });
        return;
      }

      // Locks
      if (pathname === '/api/locks' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as {
          ownerBotId?: string;
          scope?: LockScope;
          resource?: string;
          reason?: string;
        };
        const resLock = lockGate.acquire(
          body.ownerBotId || 'director',
          body.scope || 'asset',
          body.resource || '/Game/Temp',
          body.reason || 'Manual lock from UI',
        );
        sendJson(res, resLock.ok ? 200 : 409, resLock);
        return;
      }

      const lockMatch = pathname.match(/^\/api\/locks\/(.+)$/);
      if (lockMatch && req.method === 'DELETE') {
        const owner = decodeURIComponent(lockMatch[1]);
        const removed = lockGate.release(owner, undefined, undefined, true);
        sendJson(res, 200, { released: removed });
        return;
      }

      // Pre-Compile Gate manual controls (super handy for testing & emergency override!)
      if (pathname === '/api/compile/request' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { botId?: string; reason?: string };
        const result = await lockGate.requestCompile({
          requestedBy: body.botId || 'cpp-dev',
          reason: body.reason || 'Manual compile check',
          activeUeBots: bus.getActiveUeBots(),
          waitTimeoutMs: configStore.get().compileWaitTimeoutMs,
        });
        sendJson(res, result.allowed ? 200 : 409, result);
        return;
      }

      if (pathname === '/api/compile/finish' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as {
          botId?: string;
          success?: boolean;
          output?: string;
          error?: string;
        };
        const status = lockGate.finishCompile(
          body.botId || lockGate.getCompileStatus().requestedBy || 'cpp-dev',
          Boolean(body.success ?? true),
          body.output,
          body.error,
          true,
        );
        sendJson(res, 200, status);
        return;
      }

      if (pathname === '/api/compile/ready' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}') as { botId?: string };
        const botId = body.botId || 'bp-tech';
        lockGate.release(botId, 'asset');
        lockGate.release(botId, 'global-editor');
        lockGate.release(botId, 'pie');
        const status = lockGate.markBotReadyForCompile(botId);
        sendJson(res, 200, status);
        return;
      }

      sendJson(res, 404, { error: `Not found: ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  // WebSocket live event stream
  const wss = new WebSocketServer({ server, path: '/ws' });
  const broadcast = (event: StudioEvent) => {
    const raw = JSON.stringify(event);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
  };
  bus.on('studio-event', broadcast);

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'snapshot', payload: getSnapshot() } satisfies StudioEvent));
  });

  const targetPort = configStore.get().orchestratorPort;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(targetPort, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : targetPort;

  // Periodic background health & lock TTL sweep (30s to avoid spiking CPU when multiple bots run)
  let healthTick = 0;
  const healthTimer = setInterval(() => {
    lockGate.pruneExpired();
    healthTick += 1;
    if (healthTick % 3 === 0) {
      void refreshHealth(false);
    }
  }, 10000);
  healthTimer.unref?.();

  // Initial non-blocking health probe
  void refreshHealth();

  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    configStore,
    bus,
    lockGate,
    opencode,
    close: async () => {
      clearInterval(healthTimer);
      opencode.stopServer();
      bus.off('studio-event', broadcast);
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}

// Allow running standalone via `tsx server/index.ts` or `node dist-server/index.js`
const isDirect = process.argv[1] && path.resolve(process.argv[1]).endsWith(`server${path.sep}index.ts`) ||
  (process.argv[1] && path.resolve(process.argv[1]).endsWith(`dist-server${path.sep}index.js`));
if (isDirect) {
  startStudioServer()
    .then((handle) => {
      console.log(`[Unreal Studio] Orchestrator listening at ${handle.url}`);
      console.log(`[Unreal Studio] Guarded UE 5.9 MCP: ${handle.url}/mcp/ue/<botId>`);
      console.log(`[Unreal Studio] Studio Bus MCP:     ${handle.url}/mcp/studio/<botId>`);
      const shutdown = () => {
        void handle.close().then(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[Unreal Studio] Failed to start:', err);
      process.exit(1);
    });
}
