import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { BotProfile, ChatUsage, ServiceHealth } from './types.js';

const execFileAsync = promisify(execFile);

export interface SubscriptionRunResult {
  ok: boolean;
  text: string;
  model: string;
  sessionId?: string;
  usage?: ChatUsage;
  error?: string;
}

/**
 * Integrates the user's EXISTING desktop/CLI subscriptions cleanly — just like Aura:
 *  - Claude Code (`claude.exe` v2.x) -> uses official Claude Pro/Max OAuth login
 *  - OpenAI Codex (`codex.exe` inside Microsoft Store package or PATH) -> uses official ChatGPT Plus/Pro login
 * Never reads, copies, or transmits `auth.json` or any OAuth secret token.
 */
export class SubscriptionBridge {
  private claudeBinary: string | null = null;
  private claudeVersion: string | undefined;
  private codexBinary: string | null = null;
  private codexVersion: string | undefined;
  private getOrchestratorUrl: () => string;
  private getProjectDir: () => string;
  private dataDir: string;

  constructor(opts: { dataDir: string; getOrchestratorUrl: () => string; getProjectDir: () => string }) {
    this.dataDir = opts.dataDir;
    this.getOrchestratorUrl = opts.getOrchestratorUrl;
    this.getProjectDir = opts.getProjectDir;
  }

  async resolveClaude(): Promise<{ installed: boolean; binary?: string; version?: string }> {
    if (this.claudeBinary && fs.existsSync(this.claudeBinary)) {
      return { installed: true, binary: this.claudeBinary, version: this.claudeVersion };
    }
    const candidates = [
      path.join(os.homedir(), '.local', 'bin', 'claude.exe'),
      'claude.exe',
      'claude',
    ];
    for (const c of candidates) {
      if (path.isAbsolute(c) && !fs.existsSync(c)) continue;
      try {
        const { stdout } = await execFileAsync(c, ['--version'], { timeout: 4000, windowsHide: true });
        this.claudeBinary = c;
        this.claudeVersion = stdout.trim().split(/\r?\n/)[0];
        return { installed: true, binary: c, version: this.claudeVersion };
      } catch {
        // try next
      }
    }
    return { installed: false };
  }

  async probeClaude(): Promise<ServiceHealth['claudeCode']> {
    const bin = await this.resolveClaude();
    if (!bin.installed || !bin.binary) {
      return { installed: false, loggedIn: false };
    }
    try {
      const { stdout } = await execFileAsync(bin.binary, ['auth', 'status'], {
        timeout: 4000,
        windowsHide: true,
      });
      const parsed = JSON.parse(stdout) as { loggedIn?: boolean };
      return {
        installed: true,
        loggedIn: Boolean(parsed.loggedIn),
        version: bin.version,
        binary: bin.binary,
      };
    } catch {
      return { installed: true, loggedIn: false, version: bin.version, binary: bin.binary };
    }
  }

  async resolveCodex(): Promise<{ installed: boolean; binary?: string; version?: string }> {
    if (this.codexBinary && fs.existsSync(this.codexBinary)) {
      return { installed: true, binary: this.codexBinary, version: this.codexVersion };
    }

    const candidates: string[] = ['codex.exe', 'codex'];
    // Check installed OpenAI.Codex WindowsApps package dynamically
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          '(Get-AppxPackage -Name "*OpenAI.Codex*" | Select-Object -First 1).InstallLocation',
        ],
        { timeout: 5000, windowsHide: true },
      );
      const loc = stdout.trim();
      if (loc) {
        candidates.unshift(path.join(loc, 'app', 'resources', 'codex.exe'));
      }
    } catch {
      // ignore
    }

    for (const c of candidates) {
      if (path.isAbsolute(c) && !fs.existsSync(c)) continue;
      try {
        const { stdout } = await execFileAsync(c, ['--version'], { timeout: 4000, windowsHide: true });
        this.codexBinary = c;
        this.codexVersion = stdout.trim().split(/\r?\n/)[0];
        return { installed: true, binary: c, version: this.codexVersion };
      } catch {
        // try next
      }
    }
    return { installed: false };
  }

  async probeCodex(): Promise<ServiceHealth['codex']> {
    const bin = await this.resolveCodex();
    // Existence check only — never read auth.json contents!
    const hasAuthFile = fs.existsSync(path.join(os.homedir(), '.codex', 'auth.json'));
    return {
      installed: bin.installed,
      loggedIn: bin.installed && hasAuthFile,
      version: bin.version,
      binary: bin.binary,
    };
  }

  /**
   * Reads available Codex model slugs from `~/.codex/models_cache.json` (never reads `auth.json`).
   */
  listCodexModels(): string[] {
    const fallback = [
      'gpt-6.3-astra',
      'gpt-6.2-astra',
      'gpt-6.2-sol',
      'gpt-6.1-terra',
      'gpt-6.1-sol',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-5.6-luna',
    ];
    try {
      const cachePath = path.join(os.homedir(), '.codex', 'models_cache.json');
      if (!fs.existsSync(cachePath)) return fallback;
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as {
        models?: Array<{ slug?: string }>;
      };
      const slugs = (parsed.models ?? [])
        .map((m) => String(m.slug ?? '').trim())
        .filter((s) => s.length > 0 && s !== 'codex-auto-review');
      return slugs.length > 0 ? [...new Set(slugs)] : fallback;
    } catch {
      return fallback;
    }
  }

  /** Reads ONLY the non-secret `rate_limits` object from the newest local Codex session JSONL. Never reads auth.json. */
  readCodexRateLimits(): {
    planType?: string;
    primaryUsedPercent?: number;
    primaryWindowMinutes?: number;
    primaryResetsAt?: number;
    secondaryUsedPercent?: number;
    secondaryWindowMinutes?: number;
    secondaryResetsAt?: number;
    updatedAt: number;
  } | null {
    const root = path.join(os.homedir(), '.codex', 'sessions');
    if (!fs.existsSync(root)) return null;
    const files: Array<{ p: string; m: number }> = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 4) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (e.name.endsWith('.jsonl')) {
          try {
            files.push({ p: full, m: fs.statSync(full).mtimeMs });
          } catch {
            // ignore
          }
        }
      }
    };
    walk(root, 0);
    files.sort((a, b) => b.m - a.m);

    for (const f of files.slice(0, 6)) {
      let text: string;
      try {
        text = fs.readFileSync(f.p, 'utf8');
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/).reverse();
      for (const line of lines) {
        if (!line.includes('"rate_limits"')) continue;
        try {
          const obj = JSON.parse(line) as {
            payload?: {
              rate_limits?: {
                plan_type?: string;
                primary?: { used_percent?: number; window_minutes?: number; resets_at?: number };
                secondary?: { used_percent?: number; window_minutes?: number; resets_at?: number };
              };
            };
          };
          const rl = obj?.payload?.rate_limits;
          if (rl && (rl.primary || rl.secondary)) {
            return {
              planType: rl.plan_type,
              primaryUsedPercent: typeof rl.primary?.used_percent === 'number' ? rl.primary.used_percent : undefined,
              primaryWindowMinutes: typeof rl.primary?.window_minutes === 'number' ? rl.primary.window_minutes : undefined,
              primaryResetsAt: typeof rl.primary?.resets_at === 'number' ? rl.primary.resets_at : undefined,
              secondaryUsedPercent: typeof rl.secondary?.used_percent === 'number' ? rl.secondary.used_percent : undefined,
              secondaryWindowMinutes: typeof rl.secondary?.window_minutes === 'number' ? rl.secondary.window_minutes : undefined,
              secondaryResetsAt: typeof rl.secondary?.resets_at === 'number' ? rl.secondary.resets_at : undefined,
              updatedAt: f.m,
            };
          }
        } catch {
          // ignore malformed line
        }
      }
    }
    return null;
  }

  /** Opens an interactive Windows terminal so the user signs in via official Anthropic OAuth. */
  async openClaudeLogin(): Promise<{ ok: boolean; message: string }> {
    const bin = await this.resolveClaude();
    if (!bin.installed || !bin.binary) {
      return { ok: false, message: 'Claude Code CLI nenalezen. Nainstaluj jej z https://claude.ai/code' };
    }
    spawn('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/k', `"${bin.binary}" auth login`], {
      detached: true,
      stdio: 'ignore',
    }).unref();
    return { ok: true, message: 'Otevřel jsem okno pro oficiální přihlášení Claude Code (OAuth). Po přihlášení klikni Refresh.' };
  }

  /** Opens an interactive Windows terminal so the user signs in via official OpenAI Codex OAuth. */
  async openCodexLogin(): Promise<{ ok: boolean; message: string }> {
    const bin = await this.resolveCodex();
    if (!bin.installed || !bin.binary) {
      return { ok: false, message: 'Codex CLI nenalezen. Nainstaluj OpenAI Codex nebo `npm install -g @openai/codex`.' };
    }
    spawn('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/k', `"${bin.binary}" login`], {
      detached: true,
      stdio: 'ignore',
    }).unref();
    return { ok: true, message: 'Otevřel jsem okno pro oficiální přihlášení OpenAI Codex (ChatGPT). Po přihlášení klikni Refresh.' };
  }

  private writeBotMcpConfig(botId: string): string {
    const dir = path.join(this.dataDir, 'mcp-configs');
    fs.mkdirSync(dir, { recursive: true });
    const base = this.getOrchestratorUrl();
    const file = path.join(dir, `${botId}.json`);
    const cfg = {
      mcpServers: {
        'studio-bus': { type: 'http', url: `${base}/mcp/studio/${botId}` },
        'ue-guard': { type: 'http', url: `${base}/mcp/ue/${botId}` },
      },
    };
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
    return file;
  }

  async runClaude(bot: BotProfile, userText: string): Promise<SubscriptionRunResult> {
    const health = await this.probeClaude();
    if (!health.installed || !health.binary) {
      return { ok: false, text: '', model: bot.model, error: 'Claude Code CLI není nainstalovaný.' };
    }
    if (!health.loggedIn) {
      return {
        ok: false,
        text: '',
        model: bot.model,
        error: 'Claude Code není přihlášen. Otevři Settings → klikni **Přihlásit Claude** (použije tvoje předplatné Claude Pro/Max).',
      };
    }

    const isPlan = bot.permissionMode === 'plan';
    const modelAlias = bot.model.split('/').pop() || 'sonnet';
    const mcpPath = this.writeBotMcpConfig(bot.id);
    const args = ['-p', '--output-format', 'json', '--model', modelAlias, '--mcp-config', mcpPath];
    if (isPlan) {
      args.push('--permission-mode', 'plan');
    }
    if (bot.sessionId && !bot.sessionId.startsWith('ses_')) {
      args.push('--resume', bot.sessionId);
    }
    const modePrefix = isPlan
      ? '\n[MODE: PLAN ONLY — DO NOT edit files, assets, or run mutating tools. Analyze and propose a concrete plan.]\n'
      : '\n[MODE: AGENT — Full execution allowed (always acquire locks before mutating UE/Blender).]\n';
    const prompt =
      bot.sessionId && !bot.sessionId.startsWith('ses_')
        ? `${modePrefix}${userText}`
        : `[ROLE: ${bot.name} (@${bot.id})]\n${bot.systemPrompt}${modePrefix}\nUSER:\n${userText}`;
    args.push(prompt);

    const cwd = this.getProjectDir() && fs.existsSync(this.getProjectDir()) ? this.getProjectDir() : process.cwd();

    return await new Promise<SubscriptionRunResult>((resolve) => {
      const child = spawn(health.binary!, args, {
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        child.kill();
        resolve({ ok: false, text: '', model: bot.model, error: 'Claude Code timeout (120s).' });
      }, 120000);
      child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
      child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0 && !out.trim()) {
          resolve({ ok: false, text: '', model: bot.model, error: err.trim().slice(0, 300) || `Claude exit ${code}` });
          return;
        }
        try {
          const parsed = JSON.parse(out) as {
            result?: string;
            session_id?: string;
            usage?: { input_tokens?: number; output_tokens?: number };
          };
          resolve({
            ok: true,
            text: parsed.result?.trim() || out.trim(),
            model: bot.model,
            sessionId: parsed.session_id,
            usage: {
              inputTokens: Number(parsed.usage?.input_tokens ?? 0),
              outputTokens: Number(parsed.usage?.output_tokens ?? 0),
              costUsd: 0, // Covered by Claude Pro/Max subscription!
              provider: 'claude-code',
            },
          });
        } catch {
          resolve({
            ok: true,
            text: out.trim() || '(No output)',
            model: bot.model,
            usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, provider: 'claude-code' },
          });
        }
      });
    });
  }

  async runCodex(
    bot: BotProfile,
    userText: string,
    opts?: {
      reasoningEffort?: 'low' | 'medium' | 'high' | 'ultra';
      onProgress?: (label: string) => void;
      onThinking?: (thought: string) => void;
      onToolEvent?: (evt: { name: string; status: 'ok' | 'error'; summary: string }) => void;
    },
  ): Promise<SubscriptionRunResult> {
    const health = await this.probeCodex();
    if (!health.installed || !health.binary) {
      return { ok: false, text: '', model: bot.model, error: 'Codex CLI není nainstalovaný.' };
    }
    if (!health.loggedIn) {
      return {
        ok: false,
        text: '',
        model: bot.model,
        error: 'Codex není přihlášen. Otevři Settings → klikni **Přihlásit Codex** (použije tvoje předplatné ChatGPT).',
      };
    }

    const isPlan = bot.permissionMode === 'plan';
    const cwd = this.getProjectDir() && fs.existsSync(this.getProjectDir()) ? this.getProjectDir() : process.cwd();
    const base = this.getOrchestratorUrl();
    const modePrefix = isPlan
      ? '\n[MODE: PLAN ONLY — READ-ONLY. Do NOT modify files or execute mutating commands. Present a clear step-by-step plan.]\n'
      : '\n[MODE: AGENT — Execution allowed.]\n';
    const prompt = `[ROLE: ${bot.name} (@${bot.id})]\n${bot.systemPrompt}${modePrefix}\nUSER:\n${userText}`;
    const args = [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-s',
      isPlan ? 'read-only' : 'workspace-write',
      '-c',
      `mcp_servers.studio-bus.url="${base}/mcp/studio/${bot.id}"`,
      '-c',
      `mcp_servers.ue-guard.url="${base}/mcp/ue/${bot.id}"`,
    ];
    if (opts?.reasoningEffort) {
      const codexEffort = opts.reasoningEffort === 'ultra' ? 'xhigh' : opts.reasoningEffort;
      args.push('-c', `model_reasoning_effort="${codexEffort}"`);
    }
    const rawSlug = bot.model.startsWith('codex/') ? bot.model.slice('codex/'.length) : '';
    if (rawSlug && rawSlug !== 'default') {
      args.push('-m', rawSlug);
    }
    args.push(prompt);

    return await new Promise<SubscriptionRunResult>((resolve) => {
      const child = spawn(health.binary!, args, {
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let lineBuf = '';
      let err = '';
      let text = '';
      let inTok = 0;
      let outTok = 0;
      const timer = setTimeout(() => {
        child.kill();
        resolve({ ok: false, text: '', model: bot.model, error: 'Codex timeout (120s).' });
      }, 120000);
      const processLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        try {
          const ev = JSON.parse(trimmed) as {
            type?: string;
            item?: { type?: string; text?: string; tool?: string; server?: string; command?: string; status?: string; error?: { message?: string } };
            usage?: { input_tokens?: number; output_tokens?: number };
          };
          if (ev.item?.type === 'agent_message' && ev.item.text) {
            text = ev.item.text;
          } else if (ev.item?.type === 'reasoning' && ev.item.text && ev.type === 'item.completed') {
            opts?.onThinking?.(ev.item.text.slice(0, 8000));
          } else if (ev.item?.type === 'mcp_tool_call') {
            const label = `${ev.item.server || 'mcp'}.${ev.item.tool || 'tool'}`;
            if (ev.type === 'item.started') {
              opts?.onProgress?.(`Codex volá MCP: ${label}…`);
            } else if (ev.type === 'item.completed') {
              opts?.onToolEvent?.({
                name: label,
                status: ev.item.error ? 'error' : 'ok',
                summary: ev.item.error?.message || ev.item.status || 'completed',
              });
            }
          } else if (ev.item?.type === 'command_execution' && ev.type === 'item.started') {
            opts?.onProgress?.(`Codex spouští: ${(ev.item.command || '').slice(0, 64)}…`);
          }
          if (ev.usage) {
            inTok += Number(ev.usage.input_tokens ?? 0);
            outTok += Number(ev.usage.output_tokens ?? 0);
          }
        } catch {
          // ignore
        }
      };
      child.stdout.on('data', (d: Buffer) => {
        const chunk = d.toString('utf8');
        out += chunk;
        lineBuf += chunk;
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? '';
        for (const l of lines) processLine(l);
      });
      child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
      child.on('close', (code) => {
        clearTimeout(timer);
        if (lineBuf.trim()) processLine(lineBuf);
        if (code !== 0 && !text) {
          resolve({ ok: false, text: '', model: bot.model, error: err.trim().slice(0, 300) || `Codex exit ${code}` });
          return;
        }
        resolve({
          ok: true,
          text: text || out.trim() || '(No output from Codex)',
          model: bot.model,
          usage: {
            inputTokens: inTok,
            outputTokens: outTok,
            costUsd: 0, // Covered by ChatGPT subscription!
            provider: 'codex',
          },
        });
      });
    });
  }
}
