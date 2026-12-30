import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CURATED_NVIDIA_MODELS } from './nvidiaClient.js';
import type { BotProfile, ChatUsage, ServiceHealth, StudioConfig } from './types.js';

const execFileAsync = promisify(execFile);

export interface OpenCodeToolEvent {
  name: string;
  status: 'ok' | 'error';
  summary: string;
}

export interface OpenCodePromptResult {
  ok: boolean;
  sessionId?: string;
  text: string;
  model?: string;
  usage?: ChatUsage;
  toolEvents?: OpenCodeToolEvent[];
  error?: string;
}

const OPENCODE_FREE_FALLBACK = [
  'opencode/deepseek-v4.1-flash-free',
  'opencode/nemotron-3.5-super-vl-free',
  'opencode/nemotron-3.5-lightning-free',
  'opencode/big-pickle',
  'opencode/mimo-v2.6-flash-free',
  'opencode/muse-ember-1.1-free',
  'opencode/flint-v1.1-free',
  'opencode/hy4-flash-free',
  'opencode/iceman-free',
];

/**
 * Native OpenCode v2.x CLI & background service integration.
 * Resolves the real Windows `opencode.exe` inside `@opencode/cli` so Node 22+
 * never hits EINVAL on `.ps1`/`.cmd` shims.
 */
export class OpenCodeBridge {
  private getConfig: () => StudioConfig;
  private getBots: () => BotProfile[];
  private cachedBinary: string | null = null;
  private cachedVersion: string | undefined;
  private cachedModels: string[] = [];
  private cachedModelsAt = 0;

  constructor(getConfig: () => StudioConfig, getBots: () => BotProfile[]) {
    this.getConfig = getConfig;
    this.getBots = getBots;
  }

  private getCandidateBinaries(): string[] {
    const cfg = this.getConfig();
    const list: string[] = [];
    if (cfg.opencodeBinary && cfg.opencodeBinary !== 'opencode') {
      list.push(cfg.opencodeBinary);
    }

    // Direct npm global `@opencode/cli/bin/opencode.exe` next to running Node
    const nodeDir = path.dirname(process.execPath);
    list.push(path.join(nodeDir, 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'));

    // Common Windows install locations
    const localPrograms = path.join(os.homedir(), 'AppData', 'Local', 'Programs');
    if (fs.existsSync(localPrograms)) {
      try {
        for (const entry of fs.readdirSync(localPrograms)) {
          if (entry.toLowerCase().startsWith('node')) {
            list.push(path.join(localPrograms, entry, 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'));
          }
        }
      } catch {
        // ignore
      }
    }

    const appData = process.env.APPDATA;
    if (appData) {
      list.push(path.join(appData, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'));
    }
    list.push(path.join(os.homedir(), '.opencode', 'bin', 'opencode.exe'));
    list.push(path.join(os.homedir(), '.opencode', 'bin', 'opencode'));
    list.push('opencode.exe');
    list.push('opencode');

    return [...new Set(list)];
  }

  async resolveBinary(): Promise<{ installed: boolean; binary?: string; version?: string }> {
    if (this.cachedBinary && (this.cachedBinary === 'opencode' || fs.existsSync(this.cachedBinary))) {
      return { installed: true, binary: this.cachedBinary, version: this.cachedVersion };
    }

    for (const candidate of this.getCandidateBinaries()) {
      const isAbsolute = path.isAbsolute(candidate);
      if (isAbsolute && !fs.existsSync(candidate)) continue;
      try {
        const { stdout } = await execFileAsync(candidate, ['--version'], {
          timeout: 5000,
          windowsHide: true,
        });
        const version = stdout.trim().split(/\r?\n/)[0];
        this.cachedBinary = candidate;
        this.cachedVersion = version;
        return { installed: true, binary: candidate, version };
      } catch {
        // try next
      }
    }
    return { installed: false };
  }

  async getServiceUrl(binary: string): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync(binary, ['service', 'status'], {
        timeout: 4000,
        windowsHide: true,
      });
      const match = stdout.match(/https?:\/\/[^\s]+/i);
      return match ? match[0].trim() : null;
    } catch {
      return null;
    }
  }

  async probeServer(): Promise<ServiceHealth['opencode']> {
    const cfg = this.getConfig();
    const cli = await this.resolveBinary();
    if (!cli.installed || !cli.binary) {
      return {
        installed: false,
        running: false,
        url: cfg.opencodeServerUrl,
        error: 'OpenCode CLI not found',
      };
    }

    const serviceUrl = await this.getServiceUrl(cli.binary);
    const models = await this.fetchModels().catch(() => []);
    const freeCount = models.filter((m) => m.startsWith('opencode/')).length;

    if (serviceUrl) {
      return {
        installed: true,
        running: true,
        url: serviceUrl,
        binary: cli.binary,
        version: cli.version,
        freeModelCount: freeCount,
      };
    }

    return {
      installed: true,
      running: false,
      url: cfg.opencodeServerUrl,
      binary: cli.binary,
      version: cli.version,
      freeModelCount: freeCount,
      error: 'Background service stopped',
    };
  }

  async startServer(): Promise<{ ok: boolean; message: string; url?: string }> {
    const cli = await this.resolveBinary();
    if (!cli.installed || !cli.binary) {
      return {
        ok: false,
        message: 'OpenCode CLI nenalezen. Nainstaluj: npm install -g @opencode/cli@latest',
      };
    }

    const existing = await this.getServiceUrl(cli.binary);
    if (existing) {
      return { ok: true, message: `OpenCode v2 služba už běží na ${existing}`, url: existing };
    }

    try {
      await execFileAsync(cli.binary, ['service', 'start'], {
        timeout: 12000,
        windowsHide: true,
      });
      for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, 350));
        const url = await this.getServiceUrl(cli.binary);
        if (url) {
          return { ok: true, message: `Spuštěna OpenCode služba na ${url}`, url };
        }
      }
      return { ok: true, message: 'Příkaz `opencode service start` doběhl, služba se inicializuje.' };
    } catch (err) {
      return {
        ok: false,
        message: `Nepodařilo se spustit OpenCode service: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  stopServer(): void {
    // OpenCode v2 background service is shared with the user's terminal/desktop; leave it running.
  }

  /**
   * Builds a valid OpenCode v2 `opencode.json` using `mcp.servers` and `provider.nvidia`.
   * Never writes raw secret API keys to disk — always references `{env:NVIDIA_API_KEY}`.
   */
  buildOpenCodeConfig(): Record<string, unknown> {
    const cfg = this.getConfig();
    const base = `http://127.0.0.1:${cfg.orchestratorPort}`;
    const bots = this.getBots();

    const servers: Record<string, unknown> = {
      'unreal-studio-bus': {
        type: 'remote',
        url: `${base}/mcp/studio/director`,
        enabled: true,
      },
      'unreal-studio-ue': {
        type: 'remote',
        url: `${base}/mcp/ue/director`,
        enabled: true,
      },
      blender: {
        type: 'local',
        command: [cfg.blenderMcpCommand, ...cfg.blenderMcpArgs],
        enabled: true,
      },
      openart: {
        type: 'remote',
        url: 'https://mcp.openart.ai/mcp',
        enabled: false,
      },
      elevenlabs: {
        type: 'remote',
        url: 'https://api.elevenlabs.io/v1/mcp',
        enabled: false,
      },
      context7: {
        type: 'remote',
        url: 'https://mcp.context7.com/mcp',
        enabled: cfg.enableContext7Mcp !== false,
      },
      github: {
        type: 'remote',
        url: 'https://api.githubcopilot.com/mcp/',
        enabled: Boolean(cfg.enableGithubMcp),
      },
    };

    const agent: Record<string, unknown> = {};
    for (const bot of bots) {
      agent[bot.id] = {
        description: `${bot.role} — ${bot.specialty}`,
        model: bot.model,
        mode: bot.id === 'director' ? 'primary' : 'all',
        prompt: bot.systemPrompt,
      };
      servers[`bus-${bot.id}`] = {
        type: 'remote',
        url: `${base}/mcp/studio/${bot.id}`,
        enabled: true,
      };
      // Expose guarded UE 5.9 MCP proxy to every bot (read/discovery always allowed; mutations guarded by LockGate)
      servers[`ue-${bot.id}`] = {
        type: 'remote',
        url: `${base}/mcp/ue/${bot.id}`,
        enabled: true,
      };
    }

    const nvidiaModels: Record<string, { name: string }> = {};
    for (const id of CURATED_NVIDIA_MODELS) {
      const short = id.split('/').pop() ?? id;
      nvidiaModels[id] = { name: short };
    }

    return {
      $schema: 'https://opencode.ai/config.json',
      model: cfg.defaultModel.startsWith('opencode/') ? cfg.defaultModel : 'opencode/deepseek-v4.1-flash-free',
      provider: {
        nvidia: {
          npm: '@ai-sdk/openai-compatible',
          name: 'NVIDIA Build (NIM)',
          options: {
            baseURL: cfg.nvidiaApiBaseUrl || 'https://integrate.api.nvidia.com/v1',
            apiKey: '{env:NVIDIA_API_KEY}',
          },
          models: nvidiaModels,
        },
      },
      mcp: {
        servers,
      },
      agent,
    };
  }

  async launchMcpOAuth(serverName: 'elevenlabs' | 'openart' | 'github'): Promise<{ ok: boolean; message: string }> {
    const cli = await this.resolveBinary();
    if (!cli.installed || !cli.binary) {
      return {
        ok: false,
        message: 'OpenCode CLI nenalezeno. Nainstaluj jej přes `npm install -g @opencode/cli@latest`.',
      };
    }

    // Ensure the remote MCP server is present AND enabled in global opencode.json before launching OAuth
    const synced = this.writeGlobalOpenCodeConfig();
    if (synced.ok && synced.path && fs.existsSync(synced.path)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(synced.path, 'utf8')) as {
          mcp?: { servers?: Record<string, { enabled?: boolean; [k: string]: unknown }> };
        };
        if (cfg.mcp?.servers?.[serverName]) {
          cfg.mcp.servers[serverName].enabled = true;
          fs.writeFileSync(synced.path, JSON.stringify(cfg, null, 2), 'utf8');
        }
      } catch {
        // ignore JSON update failure and still launch auth
      }
    }

    spawn('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/k', `"${cli.binary}" mcp auth ${serverName}`], {
      detached: true,
      stdio: 'ignore',
    }).unref();

    return {
      ok: true,
      message: `Otevírám OAuth přihlášení pro ${serverName} v prohlížeči přes OpenCode MCP.`,
    };
  }

  writeProjectOpenCodeConfig(targetDir?: string): { ok: boolean; path?: string; error?: string } {
    const cfg = this.getConfig();
    const dir = targetDir || cfg.ueProjectPath;
    if (!dir || !fs.existsSync(dir)) {
      return { ok: false, error: 'Nejdřív vyber platnou složku UE 5.9 projektu.' };
    }
    const outPath = path.join(dir, 'opencode.json');
    fs.writeFileSync(outPath, JSON.stringify(this.buildOpenCodeConfig(), null, 2), 'utf8');
    return { ok: true, path: outPath };
  }

  writeGlobalOpenCodeConfig(): { ok: boolean; path?: string; error?: string } {
    try {
      const configDir = path.join(os.homedir(), '.config', 'opencode');
      fs.mkdirSync(configDir, { recursive: true });
      const outPath = path.join(configDir, 'opencode.json');
      const existing = fs.existsSync(outPath)
        ? (JSON.parse(fs.readFileSync(outPath, 'utf8')) as Record<string, unknown>)
        : {};
      const studioCfg = this.buildOpenCodeConfig();
      const merged = {
        ...existing,
        $schema: studioCfg.$schema,
        provider: {
          ...((existing.provider as Record<string, unknown>) ?? {}),
          ...(studioCfg.provider as Record<string, unknown>),
        },
        mcp: {
          ...((existing.mcp as Record<string, unknown>) ?? {}),
          servers: {
            ...(((existing.mcp as { servers?: Record<string, unknown> })?.servers) ?? {}),
            ...((studioCfg.mcp as { servers: Record<string, unknown> }).servers),
          },
        },
      };
      fs.writeFileSync(outPath, JSON.stringify(merged, null, 2), 'utf8');
      return { ok: true, path: outPath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async fetchModels(): Promise<string[]> {
    if (this.cachedModels.length > 0 && Date.now() - this.cachedModelsAt < 30000) {
      return this.cachedModels;
    }
    const cli = await this.resolveBinary();
    if (!cli.installed || !cli.binary) {
      return OPENCODE_FREE_FALLBACK;
    }
    try {
      const { stdout } = await execFileAsync(cli.binary, ['models'], {
        timeout: 6000,
        windowsHide: true,
      });
      const parsed = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.includes('/') && !l.startsWith('ERROR'));
      if (parsed.length > 0) {
        this.cachedModels = [...new Set(parsed)];
        this.cachedModelsAt = Date.now();
        return this.cachedModels;
      }
    } catch {
      // fall through
    }
    return OPENCODE_FREE_FALLBACK;
  }

  /**
   * Executes a single turn against OpenCode v2 using `opencode.exe run --format json --auto`.
   * Streams JSONL events, tracks sessionID for multi-turn memory, extracts tool calls,
   * token counts, and exact `cost` ($0 on free tier!).
   */
  async sendPromptToBot(
    bot: BotProfile,
    userText: string,
    opts?: { nvidiaApiKey?: string; modelOverride?: string; onToolEvent?: (evt: OpenCodeToolEvent) => void },
  ): Promise<OpenCodePromptResult> {
    const cli = await this.resolveBinary();
    if (!cli.installed || !cli.binary) {
      return { ok: false, text: '', error: 'OpenCode CLI není nainstalovaný.' };
    }

    const isPlan = bot.permissionMode === 'plan';
    const cfg = this.getConfig();
    const modelId = opts?.modelOverride || bot.model;
    const args = ['run', '--format', 'json', '--model', modelId, '--archived'];
    if (isPlan) {
      args.push('--agent', 'plan');
    } else {
      args.push('--auto');
    }
    if (bot.sessionId && bot.sessionId.startsWith('ses_')) {
      args.push('--session', bot.sessionId);
    } else {
      args.push('--title', `[Studio] ${bot.name} (${bot.id})`);
    }

    const modeHint = isPlan
      ? '\n[MODE: PLAN ONLY — Do NOT modify files, assets, or run mutating tools. Analyze and propose a step-by-step plan.]\n'
      : '\n[MODE: AGENT — Full execution allowed with Studio locks.]\n';
    // Keep system protocol injected on fresh session turns
    const fullPrompt =
      bot.sessionId && bot.sessionId.startsWith('ses_')
        ? `${modeHint}${userText}`
        : `[ROLE: ${bot.name} (@${bot.id}) — ${bot.role}]\n${bot.systemPrompt}${modeHint}\nUSER MESSAGE:\n${userText}`;
    args.push(fullPrompt);

    const cwd = cfg.ueProjectPath && fs.existsSync(cfg.ueProjectPath) ? cfg.ueProjectPath : process.cwd();
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (opts?.nvidiaApiKey) {
      env.NVIDIA_API_KEY = opts.nvidiaApiKey;
    }

    return await new Promise<OpenCodePromptResult>((resolve) => {
      const child = spawn(cli.binary!, args, {
        cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdoutBuf = '';
      let stderrBuf = '';
      let sessionId = bot.sessionId ?? undefined;
      const textParts: string[] = [];
      const toolEvents: OpenCodeToolEvent[] = [];
      let totalIn = 0;
      let totalOut = 0;
      let totalReasoning = 0;
      let totalCacheRead = 0;
      let totalCost = 0;
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          child.kill();
          resolve({
            ok: false,
            sessionId,
            text: '',
            model: modelId,
            error: 'OpenCode časový limit vypršel (120s).',
          });
        }
      }, 120000);

      const handleLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line || !line.startsWith('{')) return;
        try {
          const ev = JSON.parse(line) as {
            type?: string;
            sessionID?: string;
            error?: { message?: string } | string;
            part?: {
              type?: string;
              text?: string;
              tool?: string;
              name?: string;
              state?: { status?: string; title?: string; error?: string };
              cost?: number;
              tokens?: {
                input?: number;
                output?: number;
                reasoning?: number;
                cache?: { read?: number; write?: number };
              };
            };
          };
          if (ev.sessionID) sessionId = ev.sessionID;
          if (ev.type === 'text' && typeof ev.part?.text === 'string') {
            textParts.push(ev.part.text);
          } else if (ev.type === 'tool_use' || ev.part?.type === 'tool') {
            const name = ev.part?.tool || ev.part?.name || 'tool';
            const status = ev.part?.state?.status === 'error' ? 'error' : 'ok';
            const summary = ev.part?.state?.error || ev.part?.state?.title || `${name} (${ev.part?.state?.status ?? 'done'})`;
            const te: OpenCodeToolEvent = { name, status, summary };
            toolEvents.push(te);
            opts?.onToolEvent?.(te);
          } else if (ev.type === 'step_finish' && ev.part) {
            if (typeof ev.part.cost === 'number') totalCost += ev.part.cost;
            if (ev.part.tokens) {
              totalIn += Number(ev.part.tokens.input ?? 0);
              totalOut += Number(ev.part.tokens.output ?? 0);
              totalReasoning += Number(ev.part.tokens.reasoning ?? 0);
              totalCacheRead += Number(ev.part.tokens.cache?.read ?? 0);
            }
          } else if (ev.type === 'error' && ev.error) {
            stderrBuf += `\n${typeof ev.error === 'string' ? ev.error : ev.error.message ?? JSON.stringify(ev.error)}`;
          }
        } catch {
          // ignore non-JSON line
        }
      };

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? '';
        for (const l of lines) handleLine(l);
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, sessionId, text: '', model: modelId, error: err.message });
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (stdoutBuf.trim()) handleLine(stdoutBuf);

        const text = textParts.join('').trim();
        if (code !== 0 && !text) {
          resolve({
            ok: false,
            sessionId,
            text: '',
            model: modelId,
            error: stderrBuf.trim().slice(0, 320) || `OpenCode ukončil s kódem ${code}`,
          });
          return;
        }

        resolve({
          ok: true,
          sessionId,
          text: text || '(OpenCode dokončil bez textového výstupu)',
          model: modelId,
          toolEvents,
          usage: {
            inputTokens: totalIn,
            outputTokens: totalOut,
            reasoningTokens: totalReasoning,
            cacheReadTokens: totalCacheRead,
            costUsd: totalCost,
            provider: 'opencode',
          },
        });
      });
    });
  }
}
