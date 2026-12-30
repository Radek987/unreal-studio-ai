import fs from 'node:fs';
import path from 'node:path';
import type { BotProfile, ChatMessage, McpCallLog, StudioMessage, StudioTask } from './types.js';

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): Record<string, unknown>[];
  get(...params: unknown[]): Record<string, unknown> | undefined;
}

interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

/**
 * Persistence layer powered by Node 22+ built-in `node:sqlite` (zero native rebuilds on Windows).
 * Falls back cleanly to an in-memory/JSON snapshot if `node:sqlite` is unavailable in the host runtime.
 */
export class StudioDatabase {
  private db: SqliteDb | null = null;
  private jsonPath: string | null = null;
  private mem = {
    bots: new Map<string, BotProfile>(),
    board: [] as StudioMessage[],
    chats: [] as ChatMessage[],
    tasks: new Map<string, StudioTask>(),
    logs: [] as McpCallLog[],
  };

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'studio.db');
    try {
      // Dynamic import via createRequire so CJS/ESM both work cleanly
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const sqlite = require('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDb };
      this.db = new sqlite.DatabaseSync(dbPath);
      this.initSchema();
    } catch {
      this.jsonPath = path.join(dataDir, 'studio-store.json');
      this.loadJsonFallback();
    }
  }

  private initSchema(): void {
    this.db!.exec(`
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS board_messages (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_board_created ON board_messages(created_at DESC);
      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chat_bot_created ON chat_messages(bot_id, created_at ASC);
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        updated_at INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mcp_logs (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_logs_created ON mcp_logs(created_at DESC);
    `);
  }

  private loadJsonFallback(): void {
    if (!this.jsonPath || !fs.existsSync(this.jsonPath)) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.jsonPath, 'utf8'));
      for (const b of data.bots ?? []) this.mem.bots.set(b.id, b);
      this.mem.board = data.board ?? [];
      this.mem.chats = data.chats ?? [];
      for (const t of data.tasks ?? []) this.mem.tasks.set(t.id, t);
      this.mem.logs = data.logs ?? [];
    } catch {
      // start fresh
    }
  }

  private flushJsonFallback(): void {
    if (!this.jsonPath) return;
    const payload = {
      bots: [...this.mem.bots.values()],
      board: this.mem.board.slice(-300),
      chats: this.mem.chats.slice(-500),
      tasks: [...this.mem.tasks.values()],
      logs: this.mem.logs.slice(-300),
    };
    fs.writeFileSync(this.jsonPath, JSON.stringify(payload, null, 2), 'utf8');
  }

  saveBot(bot: BotProfile): void {
    if (this.db) {
      this.db
        .prepare('INSERT INTO bots (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json')
        .run(bot.id, JSON.stringify(bot));
    } else {
      this.mem.bots.set(bot.id, structuredClone(bot));
      this.flushJsonFallback();
    }
  }

  loadBots(): BotProfile[] {
    if (this.db) {
      return this.db
        .prepare('SELECT json FROM bots')
        .all()
        .map((r) => JSON.parse(String(r.json)) as BotProfile);
    }
    return [...this.mem.bots.values()].map((b) => structuredClone(b));
  }

  addBoardMessage(msg: StudioMessage): void {
    if (this.db) {
      this.db
        .prepare('INSERT OR REPLACE INTO board_messages (id, channel, created_at, json) VALUES (?, ?, ?, ?)')
        .run(msg.id, msg.channel, msg.createdAt, JSON.stringify(msg));
    } else {
      this.mem.board.push(structuredClone(msg));
      if (this.mem.board.length > 400) this.mem.board.splice(0, this.mem.board.length - 400);
      this.flushJsonFallback();
    }
  }

  getBoardMessages(limit = 150): StudioMessage[] {
    if (this.db) {
      return this.db
        .prepare('SELECT json FROM board_messages ORDER BY created_at DESC LIMIT ?')
        .all(limit)
        .reverse()
        .map((r) => JSON.parse(String(r.json)) as StudioMessage);
    }
    return this.mem.board.slice(-limit).map((m) => structuredClone(m));
  }

  addChatMessage(msg: ChatMessage): void {
    if (this.db) {
      this.db
        .prepare('INSERT OR REPLACE INTO chat_messages (id, bot_id, created_at, json) VALUES (?, ?, ?, ?)')
        .run(msg.id, msg.botId, msg.createdAt, JSON.stringify(msg));
    } else {
      this.mem.chats.push(structuredClone(msg));
      if (this.mem.chats.length > 800) this.mem.chats.splice(0, this.mem.chats.length - 800);
      this.flushJsonFallback();
    }
  }

  getChatMessages(botId: string, limit = 200): ChatMessage[] {
    if (this.db) {
      return this.db
        .prepare('SELECT json FROM chat_messages WHERE bot_id = ? ORDER BY created_at ASC LIMIT ?')
        .all(botId, limit)
        .map((r) => JSON.parse(String(r.json)) as ChatMessage);
    }
    return this.mem.chats
      .filter((m) => m.botId === botId)
      .slice(-limit)
      .map((m) => structuredClone(m));
  }

  clearChatMessages(botId: string): void {
    if (this.db) {
      this.db.prepare('DELETE FROM chat_messages WHERE bot_id = ?').run(botId);
    } else {
      this.mem.chats = this.mem.chats.filter((m) => m.botId !== botId);
      this.flushJsonFallback();
    }
  }

  saveTask(task: StudioTask): void {
    if (this.db) {
      this.db
        .prepare('INSERT INTO tasks (id, updated_at, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, json = excluded.json')
        .run(task.id, task.updatedAt, JSON.stringify(task));
    } else {
      this.mem.tasks.set(task.id, structuredClone(task));
      this.flushJsonFallback();
    }
  }

  loadTasks(): StudioTask[] {
    if (this.db) {
      return this.db
        .prepare('SELECT json FROM tasks ORDER BY updated_at DESC')
        .all()
        .map((r) => JSON.parse(String(r.json)) as StudioTask);
    }
    return [...this.mem.tasks.values()].sort((a, b) => b.updatedAt - a.updatedAt).map((t) => structuredClone(t));
  }

  addMcpLog(log: McpCallLog): void {
    if (this.db) {
      this.db
        .prepare('INSERT OR REPLACE INTO mcp_logs (id, created_at, json) VALUES (?, ?, ?)')
        .run(log.id, log.createdAt, JSON.stringify(log));
      // Keep recent 500 logs
      this.db.exec('DELETE FROM mcp_logs WHERE id NOT IN (SELECT id FROM mcp_logs ORDER BY created_at DESC LIMIT 500)');
    } else {
      this.mem.logs.push(structuredClone(log));
      if (this.mem.logs.length > 300) this.mem.logs.splice(0, this.mem.logs.length - 300);
      this.flushJsonFallback();
    }
  }

  getMcpLogs(limit = 150): McpCallLog[] {
    if (this.db) {
      return this.db
        .prepare('SELECT json FROM mcp_logs ORDER BY created_at DESC LIMIT ?')
        .all(limit)
        .map((r) => JSON.parse(String(r.json)) as McpCallLog);
    }
    return this.mem.logs.slice(-limit).reverse().map((l) => structuredClone(l));
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}
