import { generateUeErrorHint } from './errorHints.js';
import type { LockGate } from './lockGate.js';
import type { StudioBus } from './studioBus.js';
import type { BotId } from './types.js';

const READ_TOOL_VERBS = [
  'list',
  'describe',
  'get',
  'find',
  'search',
  'query',
  'read',
  'inspect',
  'check',
  'is',
  'view',
  'show',
  'dump',
  'fetch',
  'stat',
  'ping',
  'help',
];
const MUTATING_READ_SUFFIX_RE =
  /^(?:and|or)(?:create|add|set|save|delete|remove|update|mutate|spawn|execute|run|start|stop|open|close|ensure|load|import|export|apply|reset)/i;
const COMPILE_TOOL_RE = /(compilelivecoding|livecoding.*compile|buildproject|hotreload|compile_blueprint)/i;
const PIE_TOOL_RE = /(startpie|playineditor|beginplay|launchpie|start_pie|run_pie)/i;

export function isReadOnlyUeToolName(toolName: string): boolean {
  const bare = toolName.split(/[.:/]/).pop() ?? toolName;
  for (const verb of READ_TOOL_VERBS) {
    if (bare.length < verb.length || bare.slice(0, verb.length).toLowerCase() !== verb) continue;
    if (bare.length === verb.length) return true;
    const boundary = bare[verb.length];
    const suffix = bare.slice(verb.length);
    if (
      (boundary === '_' || (boundary >= 'A' && boundary <= 'Z')) &&
      !MUTATING_READ_SUFFIX_RE.test(suffix)
    ) return true;
  }
  return false;
}

interface JsonRpcCall {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: {
    name?: string;
    arguments?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

/**
 * Guarded Streamable-HTTP MCP proxy sitting in front of UE 5.9 native MCP (`http://127.0.0.1:8000/mcp`).
 * - Read / discovery calls pass straight through concurrently.
 * - Mutating / PIE / Compile calls are checked against LockGate so bots can never crash the editor together.
 * - Errors returned by UE are enriched with Aura-style HU03 hints.
 */
export class UeMcpGuardProxy {
  private bus: StudioBus;
  private lockGate: LockGate;
  private getUeUrl: () => string;
  private ueSessionIds = new Map<BotId, string>();

  constructor(bus: StudioBus, lockGate: LockGate, getUeUrl: () => string) {
    this.bus = bus;
    this.lockGate = lockGate;
    this.getUeUrl = getUeUrl;
  }

  private resolveEffectiveToolName(req: JsonRpcCall): string {
    const outer = String(req.params?.name ?? '');
    if (outer === 'call_tool' && req.params?.arguments) {
      const toolsetName = req.params.arguments.toolset_name;
      if (typeof toolsetName === 'string' && toolsetName.length > 0) {
        const inner = req.params.arguments.tool_name ?? req.params.arguments.toolName ?? req.params.arguments.name;
        if (typeof inner === 'string' && inner.length > 0) return `${toolsetName}.${inner}`;
      }
      const inner = req.params.arguments.tool_name ?? req.params.arguments.toolName ?? req.params.arguments.name;
      if (typeof inner === 'string' && inner.length > 0) return inner;
    }
    return outer;
  }

  private isReadOnlyCall(req: JsonRpcCall, effectiveTool: string): boolean {
    if (req.method !== 'tools/call') return true;
    const outer = String(req.params?.name ?? '');
    if (outer === 'list_toolsets' || outer === 'describe_toolsets' || outer === 'describe_tools') {
      return true;
    }
    return isReadOnlyUeToolName(effectiveTool);
  }

  async forward(
    botId: BotId,
    method: string,
    bodyText: string,
    incomingHeaders: Record<string, string | string[] | undefined>,
  ): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const ueUrl = this.getUeUrl();
    const start = Date.now();
    let parsed: JsonRpcCall | null = null;

    if (method === 'POST' && bodyText.trim()) {
      try {
        parsed = JSON.parse(bodyText) as JsonRpcCall;
      } catch {
        parsed = null;
      }
    }

    const effectiveTool = parsed ? this.resolveEffectiveToolName(parsed) : method;

    // Guard mutating calls via LockGate
    if (parsed && parsed.method === 'tools/call' && !this.isReadOnlyCall(parsed, effectiveTool)) {
      if (COMPILE_TOOL_RE.test(effectiveTool)) {
        const compile = this.lockGate.getCompileStatus();
        const locks = this.lockGate.listLocks();
        const holdsCompile = locks.some((l) => l.scope === 'compile' && l.ownerBotId === botId);
        if (!holdsCompile) {
          const msg = `Blocked '${effectiveTool}': call 'studio_request_compile' first so active bots can save/pause before Live Coding compiles (current phase: ${compile.phase}).`;
          this.bus.recordMcpLog({
            botId,
            target: 'ue',
            method: parsed.method,
            toolName: effectiveTool,
            status: 'blocked',
            durationMs: Date.now() - start,
            summary: msg,
          });
          return this.jsonRpcError(parsed.id ?? null, msg);
        }
      } else if (PIE_TOOL_RE.test(effectiveTool)) {
        const check = this.lockGate.canMutateUe(botId, effectiveTool);
        if (!check.allowed) {
          this.bus.recordMcpLog({
            botId,
            target: 'ue',
            method: parsed.method,
            toolName: effectiveTool,
            status: 'blocked',
            durationMs: Date.now() - start,
            summary: check.reason ?? 'PIE blocked by active lock',
          });
          return this.jsonRpcError(parsed.id ?? null, check.reason ?? 'PIE blocked by active lock');
        }
        // Automatically ensure PIE lock is held while playtesting
        this.lockGate.acquire(botId, 'pie', 'ue:pie', `Auto-acquired by ${effectiveTool}`);
      } else {
        const check = this.lockGate.canMutateUe(botId, effectiveTool);
        if (!check.allowed) {
          this.bus.recordMcpLog({
            botId,
            target: 'ue',
            method: parsed.method,
            toolName: effectiveTool,
            status: 'blocked',
            durationMs: Date.now() - start,
            summary: check.reason ?? 'Blocked by LockGate',
          });
          return this.jsonRpcError(parsed.id ?? null, check.reason ?? 'Blocked by LockGate');
        }
      }
    }

    // Build forwarded headers
    const forwardHeaders: Record<string, string> = {
      'content-type': 'application/json',
      accept: String(incomingHeaders['accept'] ?? 'application/json, text/event-stream'),
    };
    const sessionId = this.getHeader(incomingHeaders, 'mcp-session-id');
    if (typeof sessionId === 'string') {
      forwardHeaders['mcp-session-id'] = sessionId;
      this.ueSessionIds.set(botId, sessionId);
    } else {
      const retainedSessionId = this.ueSessionIds.get(botId);
      if (retainedSessionId) forwardHeaders['mcp-session-id'] = retainedSessionId;
    }

    if (method === 'POST' && parsed?.method !== 'initialize') {
      const initialized = await this.ensureSession(botId, incomingHeaders);
      if (!initialized.ok) {
        return initialized.response;
      }
      const activeSessionId = this.ueSessionIds.get(botId);
      if (activeSessionId) forwardHeaders['mcp-session-id'] = activeSessionId;
    }

    try {
      let resp = await this.fetchUe(ueUrl, method, forwardHeaders, bodyText);
      let text = await resp.text();
      const outHeaders: Record<string, string> = {
        'content-type': resp.headers.get('content-type') ?? 'application/json',
      };
      const outSession = resp.headers.get('mcp-session-id');
      if (outSession) {
        outHeaders['mcp-session-id'] = outSession;
        this.ueSessionIds.set(botId, outSession);
      }

      if (method === 'POST' && this.isStaleSessionResponse(resp.status, text) && this.ueSessionIds.has(botId)) {
        this.ueSessionIds.delete(botId);
        const initialized = await this.ensureSession(botId, {});
        if (!initialized.ok) return initialized.response;

        const retrySessionId = this.ueSessionIds.get(botId);
        if (retrySessionId) forwardHeaders['mcp-session-id'] = retrySessionId;
        else delete forwardHeaders['mcp-session-id'];

        resp = await this.fetchUe(ueUrl, method, forwardHeaders, bodyText);
        text = await resp.text();
        outHeaders['content-type'] = resp.headers.get('content-type') ?? 'application/json';
        const retrySession = resp.headers.get('mcp-session-id');
        if (retrySession) {
          outHeaders['mcp-session-id'] = retrySession;
          this.ueSessionIds.set(botId, retrySession);
        } else {
          delete outHeaders['mcp-session-id'];
        }
      }

      const isErr = !resp.ok || /"isError"\s*:\s*true/i.test(text);
      if (isErr) {
        const hint = generateUeErrorHint(text);
        if (hint && outHeaders['content-type'].includes('application/json')) {
          try {
            const payload = JSON.parse(text) as {
              result?: { content?: Array<{ type: string; text?: string }> };
            };
            if (payload.result && Array.isArray(payload.result.content)) {
              payload.result.content.push({ type: 'text', text: `\nStudio Hint: ${hint}` });
              text = JSON.stringify(payload);
            }
          } catch {
            // keep original body
          }
        }
      }

      if (parsed?.method === 'tools/call') {
        this.bus.recordMcpLog({
          botId,
          target: 'ue',
          method: parsed.method,
          toolName: effectiveTool,
          status: isErr ? 'error' : 'ok',
          durationMs: Date.now() - start,
          summary: isErr ? `UE returned HTTP ${resp.status} / error` : `OK (${resp.status})`,
          error: isErr ? text.slice(0, 260) : undefined,
        });
      }

      return { status: resp.status, headers: outHeaders, body: text };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const hint = generateUeErrorHint(`${ueUrl} ${raw}`);
      const msg = hint ? `${raw} — ${hint}` : raw;
      this.bus.recordMcpLog({
        botId,
        target: 'ue',
        method: parsed?.method ?? method,
        toolName: effectiveTool,
        status: 'error',
        durationMs: Date.now() - start,
        summary: `UE MCP unreachable: ${raw}`,
        error: msg,
      });
      return {
        status: 502,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: parsed?.id ?? null,
          error: { code: -32000, message: msg },
        }),
      };
    }
  }

  private jsonRpcError(id: string | number | null, message: string) {
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: message }],
        },
      }),
    };
  }

  private getHeader(
    headers: Record<string, string | string[] | undefined>,
    name: string,
  ): string | undefined {
    const direct = headers[name];
    if (typeof direct === 'string') return direct;
    if (Array.isArray(direct)) return direct[0];
    const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
    if (!entry) return undefined;
    return typeof entry[1] === 'string' ? entry[1] : entry[1]?.[0];
  }

  private async fetchUe(
    ueUrl: string,
    method: string,
    headers: Record<string, string>,
    bodyText: string,
  ): Promise<Response> {
    return fetch(ueUrl, {
      method,
      headers,
      body: method === 'GET' || method === 'DELETE' ? undefined : bodyText,
      signal: AbortSignal.timeout(45000),
    });
  }

  private isStaleSessionResponse(status: number, bodyText: string): boolean {
    if (status === 404 || status === 410) {
      return /(?:mcp[_ -]?session|session id|session).{0,80}(?:not found|expired|invalid|unknown|stale)|(not found|expired|invalid|unknown|stale).{0,80}(?:mcp[_ -]?session|session id|session)/i.test(bodyText);
    }
    return /(?:invalid|expired|unknown|missing|not found|stale).{0,40}(?:mcp[_ -]?session|session id)|(?:mcp[_ -]?session|session id).{0,40}(?:invalid|expired|unknown|missing|not found|stale)/i.test(bodyText);
  }

  private async ensureSession(
    botId: BotId,
    incomingHeaders: Record<string, string | string[] | undefined>,
  ): Promise<{ ok: true } | { ok: false; response: { status: number; headers: Record<string, string>; body: string } }> {
    const incomingSessionId = this.getHeader(incomingHeaders, 'mcp-session-id');
    if (incomingSessionId) {
      this.ueSessionIds.set(botId, incomingSessionId);
      return { ok: true };
    }
    if (this.ueSessionIds.has(botId)) return { ok: true };

    const ueUrl = this.getUeUrl();
    try {
      const initBody = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'unreal-studio-internal', version: '1.0.0' },
        },
      });
      const resp = await this.fetchUe(
        ueUrl,
        'POST',
        {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        initBody,
      );
      const initText = await resp.text();
      if (!resp.ok) {
        const hint = generateUeErrorHint(initText);
        const message = hint ? `UE MCP session initialization failed (HTTP ${resp.status}) — ${hint}` : `UE MCP session initialization failed (HTTP ${resp.status})`;
        return {
          ok: false,
          response: {
            status: resp.status >= 500 ? 502 : resp.status,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }),
          },
        };
      }
      const sessionId = resp.headers.get('mcp-session-id');
      if (sessionId) this.ueSessionIds.set(botId, sessionId);
      return { ok: true };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const hint = generateUeErrorHint(`${ueUrl} ${raw}`);
      const message = hint ? `${raw} — ${hint}` : raw;
      return {
        ok: false,
        response: {
          status: 502,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }),
        },
      };
    }
  }

  async probe(): Promise<{ reachable: boolean; url: string; toolCount?: number; latencyMs?: number; error?: string }> {
    const url = this.getUeUrl();
    const start = Date.now();
    try {
      const init = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'unreal-studio-health', version: '1.0.0' },
          },
        }),
        signal: AbortSignal.timeout(2500),
      });
      const latencyMs = Date.now() - start;
      if (!init.ok) {
        return { reachable: false, url, latencyMs, error: `HTTP ${init.status}` };
      }
      return { reachable: true, url, latencyMs };
    } catch (err) {
      return {
        reachable: false,
        url,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
