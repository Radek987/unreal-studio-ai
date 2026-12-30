import crypto from 'node:crypto';
import type { BotId, CompileGateStatus, LockScope, ResourceLock } from './types.js';

export interface LockAcquireResult {
  ok: boolean;
  lock?: ResourceLock;
  conflict?: {
    heldBy: BotId;
    scope: LockScope;
    resource: string;
    reason: string;
    message: string;
  };
}

export interface CompileCheckResult {
  allowed: boolean;
  phase: CompileGateStatus['phase'];
  message: string;
  blockers: Array<{ botId: BotId; reason: string }>;
  compileLock?: ResourceLock;
}

/**
 * Prevents multiple bots from corrupting or crashing UE 5.9 / Blender:
 * - Exclusive `compile` lock blocks ALL editor mutations & PIE runs.
 * - Exclusive `pie` lock blocks `compile` and `global-editor` mutations.
 * - Exclusive `global-editor` lock blocks other `global-editor`, `compile`, and `pie` locks.
 * - Per-asset / per-file / `blender-scene` locks conflict on identical normalized resource names.
 * - Pre-Compile Gate notifies active bots, waits for explicit `ready` ACKs (or timeout with safe check),
 *   and refuses to compile while another bot holds an active UE mutation lock.
 */
export class LockGate {
  private locks = new Map<string, ResourceLock>();
  private compileState: CompileGateStatus = {
    phase: 'idle',
    requestedBy: null,
    reason: '',
    startedAt: null,
    finishedAt: null,
    waitingForBots: [],
    readyBots: [],
    lastError: null,
    lastOutput: null,
  };
  private onLocksChanged?: (locks: ResourceLock[]) => void;
  private onCompileChanged?: (status: CompileGateStatus) => void;
  private onBroadcast?: (text: string, mentions: BotId[], channel: 'compile' | 'system') => void;
  private defaultTtlMs: number;
  private readyResolvers: Array<() => void> = [];

  constructor(opts: {
    defaultTtlMs?: number;
    onLocksChanged?: (locks: ResourceLock[]) => void;
    onCompileChanged?: (status: CompileGateStatus) => void;
    onBroadcast?: (text: string, mentions: BotId[], channel: 'compile' | 'system') => void;
  } = {}) {
    this.defaultTtlMs = opts.defaultTtlMs ?? 5 * 60 * 1000;
    this.onLocksChanged = opts.onLocksChanged;
    this.onCompileChanged = opts.onCompileChanged;
    this.onBroadcast = opts.onBroadcast;
  }

  private normalizeResource(scope: LockScope, resource: string): string {
    if (scope === 'global-editor') return 'ue:editor';
    if (scope === 'compile') return 'ue:compile';
    if (scope === 'pie') return 'ue:pie';
    if (scope === 'kimodo-gpu') return 'kimodo:vulkan';
    if (scope === 'blender-scene') return resource.trim() || 'blender:scene';
    return resource.trim().toLowerCase().replaceAll('\\', '/');
  }

  pruneExpired(): boolean {
    const now = Date.now();
    let changed = false;
    for (const [key, lock] of this.locks) {
      if (lock.expiresAt <= now) {
        this.locks.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this.onLocksChanged?.(this.listLocks());
    }
    return changed;
  }

  listLocks(): ResourceLock[] {
    this.pruneExpired();
    return [...this.locks.values()].sort((a, b) => a.acquiredAt - b.acquiredAt);
  }

  getCompileStatus(): CompileGateStatus {
    return structuredClone(this.compileState);
  }

  private setCompileState(patch: Partial<CompileGateStatus>): void {
    this.compileState = { ...this.compileState, ...patch };
    this.onCompileChanged?.(this.getCompileStatus());
  }

  private findConflict(ownerBotId: BotId, scope: LockScope, normalizedResource: string): ResourceLock | null {
    const domain = (s: LockScope) => (s === 'blender-scene' ? 'blender' : s === 'kimodo-gpu' ? 'kimodo' : 'ue');
    const myDomain = domain(scope);

    for (const lock of this.locks.values()) {
      if (lock.ownerBotId === ownerBotId) continue;
      if (domain(lock.scope) !== myDomain) continue;

      if (scope === 'compile' || lock.scope === 'compile') {
        return lock;
      }

      if (scope === 'kimodo-gpu' && lock.scope === 'kimodo-gpu') {
        return lock;
      }

      if (scope === 'pie' && (lock.scope === 'global-editor' || lock.scope === 'pie')) return lock;
      if (scope === 'global-editor' && (lock.scope === 'global-editor' || lock.scope === 'pie')) return lock;

      if (lock.scope === scope && lock.resource === normalizedResource) {
        return lock;
      }
    }
    return null;
  }

  acquire(
    ownerBotId: BotId,
    scope: LockScope,
    resource: string,
    reason: string,
    ttlMs = this.defaultTtlMs,
  ): LockAcquireResult {
    this.pruneExpired();
    const norm = this.normalizeResource(scope, resource);
    const conflict = this.findConflict(ownerBotId, scope, norm);
    if (conflict) {
      return {
        ok: false,
        conflict: {
          heldBy: conflict.ownerBotId,
          scope: conflict.scope,
          resource: conflict.resource,
          reason: conflict.reason,
          message: `Blocked: '${conflict.ownerBotId}' holds ${conflict.scope} lock on '${conflict.resource}' (${conflict.reason}). Coordinate via @${conflict.ownerBotId} or wait for release.`,
        },
      };
    }

    const key = `${scope}:${norm}`;
    const existing = this.locks.get(key);
    const now = Date.now();
    const lock: ResourceLock = existing && existing.ownerBotId === ownerBotId
      ? { ...existing, reason, expiresAt: now + ttlMs }
      : {
          id: existing?.id ?? crypto.randomUUID(),
          scope,
          resource: norm,
          ownerBotId,
          reason: reason || `${scope} by ${ownerBotId}`,
          acquiredAt: now,
          expiresAt: now + ttlMs,
        };

    this.locks.set(key, lock);
    this.onLocksChanged?.(this.listLocks());
    return { ok: true, lock };
  }

  release(ownerBotId: BotId, scope?: LockScope, resource?: string, force = false): number {
    let removed = 0;
    const norm = scope && resource ? this.normalizeResource(scope, resource) : null;
    for (const [key, lock] of this.locks) {
      if (!force && lock.ownerBotId !== ownerBotId) continue;
      if (scope && lock.scope !== scope) continue;
      if (norm && lock.resource !== norm) continue;
      this.locks.delete(key);
      removed++;
    }
    if (removed > 0) {
      this.onLocksChanged?.(this.listLocks());
    }
    return removed;
  }

  releaseAllForBot(ownerBotId: BotId): number {
    return this.release(ownerBotId, undefined, undefined, false);
  }

  /**
   * Called by a teammate bot responding to a Pre-Compile Gate request.
   */
  markBotReadyForCompile(botId: BotId): CompileGateStatus {
    if (this.compileState.phase === 'waiting-bots') {
      const waiting = this.compileState.waitingForBots.filter((b) => b !== botId);
      const ready = this.compileState.readyBots.includes(botId)
        ? this.compileState.readyBots
        : [...this.compileState.readyBots, botId];
      this.setCompileState({ waitingForBots: waiting, readyBots: ready });
      if (waiting.length === 0) {
        const resolvers = this.readyResolvers.splice(0);
        resolvers.forEach((fn) => fn());
      }
    }
    return this.getCompileStatus();
  }

  /**
   * Checks whether an editor write call from `botId` is allowed right now.
   * Read calls bypass this completely so bots can inspect concurrently.
   */
  canMutateUe(botId: BotId, toolName: string): { allowed: boolean; reason?: string } {
    this.pruneExpired();
    for (const lock of this.locks.values()) {
      if (lock.ownerBotId === botId) continue;
      if (lock.scope === 'compile') {
        return {
          allowed: false,
          reason: `UE Editor is COMPILING (started by @${lock.ownerBotId}: ${lock.reason}). Blocked '${toolName}' to prevent editor crash.`,
        };
      }
      if (lock.scope === 'pie') {
        return {
          allowed: false,
          reason: `PIE playtest is active (held by @${lock.ownerBotId}). Wait until @${lock.ownerBotId} finishes before running '${toolName}'.`,
        };
      }
      if (lock.scope === 'global-editor') {
        return {
          allowed: false,
          reason: `Global editor lock is held by @${lock.ownerBotId} (${lock.reason}). Coordinate via studio_post_message before running '${toolName}'.`,
        };
      }
    }
    return { allowed: true };
  }

  /**
   * Pre-Compile Gate handshake:
   * 1. Inspect all active UE locks & bots reported as `working`.
   * 2. Broadcast a compile warning on the studio board.
   * 3. If other bots hold UE locks or are actively mutating UE, wait up to `waitTimeoutMs` for them to release / mark ready.
   * 4. Re-check locks. If clean, acquire exclusive `compile` lock and move phase to `compiling`.
   */
  async requestCompile(opts: {
    requestedBy: BotId;
    reason: string;
    activeUeBots: BotId[];
    waitTimeoutMs?: number;
  }): Promise<CompileCheckResult> {
    this.pruneExpired();
    const { requestedBy, reason, activeUeBots, waitTimeoutMs = 10000 } = opts;

    const otherLockHolders = new Map<BotId, string>();
    for (const lock of this.locks.values()) {
      if (lock.ownerBotId === requestedBy) continue;
      if (lock.scope === 'blender-scene' || lock.scope === 'kimodo-gpu') continue;
      otherLockHolders.set(lock.ownerBotId, `${lock.scope}:${lock.resource} (${lock.reason})`);
    }
    for (const botId of activeUeBots) {
      if (botId !== requestedBy && !otherLockHolders.has(botId)) {
        otherLockHolders.set(botId, 'currently working in UE');
      }
    }

    const waiters = [...otherLockHolders.keys()];
    this.setCompileState({
      phase: waiters.length > 0 ? 'waiting-bots' : 'checking',
      requestedBy,
      reason,
      startedAt: Date.now(),
      finishedAt: null,
      waitingForBots: waiters,
      readyBots: [],
      lastError: null,
    });

    if (waiters.length > 0) {
      const mentionsText = waiters.map((b) => `@${b}`).join(' ');
      this.onBroadcast?.(
        `[PRE-COMPILE GATE] @${requestedBy} wants to compile ("${reason}"). Waiting for ${mentionsText} to save/release UE locks or call ready.`,
        waiters,
        'compile',
      );

      // Poll/wait until either all locks release & bots mark ready, or timeout expires
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          cleanup();
          resolve();
        }, waitTimeoutMs);
        const onReady = () => {
          cleanup();
          resolve();
        };
        const cleanup = () => {
          clearTimeout(timer);
          this.readyResolvers = this.readyResolvers.filter((r) => r !== onReady);
        };
        this.readyResolvers.push(onReady);
      });
    }

    // Final hard lock check — never compile if another bot STILL holds a UE mutation lock
    this.pruneExpired();
    const hardBlockers: Array<{ botId: BotId; reason: string }> = [];
    for (const lock of this.locks.values()) {
      if (lock.ownerBotId === requestedBy) continue;
      if (lock.scope === 'blender-scene' || lock.scope === 'kimodo-gpu') continue;
      hardBlockers.push({ botId: lock.ownerBotId, reason: `${lock.scope}:${lock.resource} (${lock.reason})` });
    }

    if (hardBlockers.length > 0) {
      const summary = hardBlockers.map((b) => `@${b.botId} [${b.reason}]`).join(', ');
      this.setCompileState({
        phase: 'failed',
        finishedAt: Date.now(),
        lastError: `Compile postponed — active UE locks held by: ${summary}`,
      });
      this.onBroadcast?.(
        `[PRE-COMPILE GATE] Compile by @${requestedBy} HELD because locks remain on: ${summary}.`,
        hardBlockers.map((b) => b.botId),
        'compile',
      );
      return {
        allowed: false,
        phase: 'failed',
        message: `Compile blocked to protect the editor. Active UE locks held by: ${summary}. Ask them to finish/release first.`,
        blockers: hardBlockers,
      };
    }

    const acquired = this.acquire(requestedBy, 'compile', 'ue:compile', reason, 10 * 60 * 1000);
    if (!acquired.ok || !acquired.lock) {
      this.setCompileState({
        phase: 'failed',
        finishedAt: Date.now(),
        lastError: acquired.conflict?.message ?? 'Could not acquire compile lock.',
      });
      return {
        allowed: false,
        phase: 'failed',
        message: acquired.conflict?.message ?? 'Could not acquire compile lock.',
        blockers: acquired.conflict
          ? [{ botId: acquired.conflict.heldBy, reason: acquired.conflict.reason }]
          : [],
      };
    }

    this.setCompileState({
      phase: 'compiling',
      waitingForBots: [],
      lastError: null,
    });
    this.onBroadcast?.(
      `[COMPILE STARTED] @${requestedBy} locked UE editor for compile: "${reason}". All UE write tools paused until finished.`,
      waiters,
      'compile',
    );
    return {
      allowed: true,
      phase: 'compiling',
      message: 'Pre-Compile Gate passed. Exclusive compile lock acquired. Proceed with compile and call finish when done.',
      blockers: [],
      compileLock: acquired.lock,
    };
  }

  finishCompile(requestedBy: BotId, success: boolean, output?: string, error?: string, force = false): CompileGateStatus {
    this.release(requestedBy, 'compile', 'ue:compile', force);
    this.setCompileState({
      phase: success ? 'succeeded' : 'failed',
      finishedAt: Date.now(),
      waitingForBots: [],
      lastOutput: output ?? null,
      lastError: error ?? null,
    });
    this.onBroadcast?.(
      success
        ? `[COMPILE OK] @${requestedBy} finished compiling. UE editor write locks are open again.${output ? ` (${output.slice(0, 180)})` : ''}`
        : `[COMPILE FAILED] @${requestedBy} compile failed${error ? `: ${error.slice(0, 240)}` : ''}. UE editor write locks released.`,
      [],
      'compile',
    );
    return this.getCompileStatus();
  }
}
