import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  BotId,
  BotProfile,
  BotState,
  ChatMessage,
  McpCallLog,
  StudioEvent,
  StudioMessage,
  StudioTask,
  TaskStatus,
} from './types.js';
import { StudioDatabase } from './db.js';
import { createDefaultBots } from './bots.js';

const MENTION_RE = /@([a-z][a-z0-9_-]*)/gi;

export class StudioBus extends EventEmitter {
  private db: StudioDatabase;
  private bots = new Map<BotId, BotProfile>();
  private tasks = new Map<string, StudioTask>();

  constructor(db: StudioDatabase, defaultModel: string, botModels: Record<string, string> = {}) {
    super();
    this.db = db;
    const savedBots = db.loadBots();
    const defaults = createDefaultBots(defaultModel);
    if (savedBots.length > 0) {
      const defaultMap = new Map(defaults.map((d) => [d.id, d]));
      for (const b of savedBots) {
        if (botModels[b.id]) b.model = botModels[b.id];
        const def = defaultMap.get(b.id);
        // Merge newly added UE 5.9 Toolsets into existing saved bot profiles
        const mergedToolsets = def ? [...new Set([...b.toolsets, ...def.toolsets])] : b.toolsets;
        this.bots.set(b.id, {
          ...b,
          toolsets: mergedToolsets,
          systemPrompt: def ? def.systemPrompt : b.systemPrompt,
          state: b.state === 'working' ? 'idle' : b.state,
        });
      }
      // Ensure newly added default studio bots (e.g. motion-ai) appear for existing DBs
      for (const d of defaults) {
        if (!this.bots.has(d.id)) {
          if (botModels[d.id]) d.model = botModels[d.id];
          this.bots.set(d.id, d);
          this.db.saveBot(d);
        }
      }
    } else {
      for (const b of defaults) {
        if (botModels[b.id]) b.model = botModels[b.id];
        this.bots.set(b.id, b);
        this.db.saveBot(b);
      }
    }
    for (const t of db.loadTasks()) {
      this.tasks.set(t.id, t);
    }
  }

  emitStudioEvent(event: StudioEvent): void {
    this.emit('studio-event', event);
  }

  listBots(): BotProfile[] {
    return [...this.bots.values()].map((b) => structuredClone(b));
  }

  getBot(botId: BotId): BotProfile | undefined {
    const b = this.bots.get(botId);
    return b ? structuredClone(b) : undefined;
  }

  getActiveUeBots(): BotId[] {
    return [...this.bots.values()]
      .filter((b) => b.state === 'working' && (b.canMutateUe || b.canCompile))
      .map((b) => b.id);
  }

  updateBot(botId: BotId, patch: Partial<BotProfile>): BotProfile | undefined {
    const existing = this.bots.get(botId);
    if (!existing) return undefined;
    const updated: BotProfile = {
      ...existing,
      ...patch,
      id: existing.id,
      lastHeartbeat: Date.now(),
    };
    this.bots.set(botId, updated);
    const onlyTransientProgress =
      existing.state === 'working' &&
      updated.state === 'working' &&
      patch.model === undefined &&
      patch.permissionMode === undefined &&
      patch.sessionId === undefined &&
      patch.systemPrompt === undefined &&
      patch.activeTaskId === undefined;
    if (!onlyTransientProgress) {
      this.db.saveBot(updated);
    }
    this.emitStudioEvent({ type: 'bot:update', payload: structuredClone(updated) });
    return structuredClone(updated);
  }

  setBotState(botId: BotId, state: BotState, currentIntent?: string, activeTaskId?: string | null): BotProfile | undefined {
    const patch: Partial<BotProfile> = { state };
    if (currentIntent !== undefined) patch.currentIntent = currentIntent;
    if (activeTaskId !== undefined) patch.activeTaskId = activeTaskId;
    return this.updateBot(botId, patch);
  }

  extractMentions(content: string): BotId[] {
    const found = new Set<BotId>();
    for (const m of content.matchAll(MENTION_RE)) {
      const id = m[1].toLowerCase();
      if (this.bots.has(id) || id === 'all') {
        found.add(id);
      }
    }
    return [...found];
  }

  postMessage(opts: {
    from: BotId | 'user' | 'system';
    content: string;
    channel?: StudioMessage['channel'];
    to?: BotId | 'all';
    mentions?: BotId[];
    metadata?: Record<string, unknown>;
  }): StudioMessage {
    const detected = this.extractMentions(opts.content);
    const mentions = [...new Set([...(opts.mentions ?? []), ...detected])];
    const msg: StudioMessage = {
      id: crypto.randomUUID(),
      channel: opts.channel ?? 'studio',
      from: opts.from,
      to: opts.to ?? (mentions.length === 1 ? mentions[0] : 'all'),
      mentions,
      content: opts.content,
      metadata: opts.metadata,
      createdAt: Date.now(),
    };
    this.db.addBoardMessage(msg);
    this.emitStudioEvent({ type: 'board:message', payload: msg });
    return msg;
  }

  readMessages(opts: { limit?: number; mentionFor?: BotId; channel?: StudioMessage['channel'] } = {}): StudioMessage[] {
    const msgs = this.db.getBoardMessages(opts.limit ?? 100);
    return msgs.filter((m) => {
      if (opts.channel && m.channel !== opts.channel) return false;
      if (opts.mentionFor) {
        return (
          m.to === opts.mentionFor ||
          m.mentions.includes(opts.mentionFor) ||
          m.mentions.includes('all') ||
          m.channel === 'compile'
        );
      }
      return true;
    });
  }

  addChatMessage(msg: Omit<ChatMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: number }): ChatMessage {
    const full: ChatMessage = {
      id: msg.id ?? crypto.randomUUID(),
      createdAt: msg.createdAt ?? Date.now(),
      ...msg,
    };
    this.db.addChatMessage(full);
    this.emitStudioEvent({ type: 'chat:message', payload: full });
    return full;
  }

  getChatMessages(botId: BotId, limit = 200): ChatMessage[] {
    return this.db.getChatMessages(botId, limit);
  }

  clearChatMessages(botId: BotId): void {
    this.db.clearChatMessages(botId);
  }

  listTasks(): StudioTask[] {
    return [...this.tasks.values()].sort((a, b) => b.updatedAt - a.updatedAt).map((t) => structuredClone(t));
  }

  createTask(opts: {
    title: string;
    description?: string;
    assignee?: BotId | null;
    createdBy: BotId | 'user';
    priority?: StudioTask['priority'];
    dependsOn?: string[];
    assetsTouched?: string[];
  }): StudioTask {
    const now = Date.now();
    const task: StudioTask = {
      id: `T-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
      title: opts.title.trim(),
      description: opts.description?.trim() ?? '',
      status: opts.assignee ? 'in_progress' : 'backlog',
      assignee: opts.assignee ?? null,
      createdBy: opts.createdBy,
      priority: opts.priority ?? 'normal',
      dependsOn: opts.dependsOn ?? [],
      assetsTouched: opts.assetsTouched ?? [],
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(task.id, task);
    this.db.saveTask(task);
    this.emitStudioEvent({ type: 'task:update', payload: this.listTasks() });
    this.postMessage({
      from: opts.createdBy,
      channel: 'studio',
      mentions: task.assignee ? [task.assignee] : [],
      content: `Created task ${task.id}: "${task.title}"${task.assignee ? ` -> assigned to @${task.assignee}` : ''}`,
      metadata: { taskId: task.id },
    });
    return structuredClone(task);
  }

  updateTask(
    taskId: string,
    patch: Partial<Pick<StudioTask, 'title' | 'description' | 'status' | 'assignee' | 'priority' | 'assetsTouched' | 'dependsOn'>>,
    updatedBy: BotId | 'user' = 'user',
  ): StudioTask | undefined {
    const existing = this.tasks.get(taskId);
    if (!existing) return undefined;
    const updated: StudioTask = {
      ...existing,
      ...patch,
      updatedAt: Date.now(),
    };
    this.tasks.set(taskId, updated);
    this.db.saveTask(updated);
    this.emitStudioEvent({ type: 'task:update', payload: this.listTasks() });
    if (patch.status && patch.status !== existing.status) {
      this.postMessage({
        from: updatedBy,
        channel: 'studio',
        mentions: updated.assignee ? [updated.assignee] : [],
        content: `Task ${taskId} ("${updated.title}") moved: ${existing.status} -> ${patch.status as TaskStatus}`,
        metadata: { taskId },
      });
    }
    return structuredClone(updated);
  }

  recordMcpLog(log: Omit<McpCallLog, 'id' | 'createdAt'>): McpCallLog {
    const full: McpCallLog = {
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      ...log,
    };
    this.db.addMcpLog(full);
    this.emitStudioEvent({ type: 'mcp:log', payload: full });
    return full;
  }

  getMcpLogs(limit = 150): McpCallLog[] {
    return this.db.getMcpLogs(limit);
  }
}
