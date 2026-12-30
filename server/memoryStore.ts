import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BotId } from './types.js';

export type MemoryCategory =
  | 'architecture'
  | 'convention'
  | 'decision'
  | 'bugfix'
  | 'asset'
  | 'preference'
  | 'lesson';

export interface MemoryEntry {
  id: string;
  scope: 'studio' | BotId;
  category: MemoryCategory;
  title: string;
  content: string;
  tags: string[];
  authorBotId: BotId | 'user' | 'system';
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

/**
 * Persistent Shared + Per-Bot Memory Store (`studio-memory.json`).
 * Survives chat clears, restarts, and model/provider switches (Codex, Claude, NVIDIA, OpenRouter, Ollama).
 */
export class MemoryStore {
  readonly filePath: string;
  private entries: MemoryEntry[] = [];

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'studio-memory.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) {
      this.entries = [];
      return;
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw) as unknown;
      this.entries = Array.isArray(parsed) ? (parsed as MemoryEntry[]) : [];
    } catch {
      this.entries = [];
    }
  }

  private save(): void {
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.entries, null, 2), 'utf8');
    } catch {
      // keep in-memory state
    }
  }

  list(opts: { scope?: 'studio' | BotId; category?: MemoryCategory; limit?: number } = {}): MemoryEntry[] {
    let out = [...this.entries];
    if (opts.scope) {
      out = out.filter((e) => e.scope === 'studio' || e.scope === opts.scope);
    }
    if (opts.category) {
      out = out.filter((e) => e.category === opts.category);
    }
    out.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    return out.slice(0, opts.limit ?? 80);
  }

  search(query: string, scope?: 'studio' | BotId, limit = 20): MemoryEntry[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.list({ scope, limit });
    const terms = q.split(/\s+/).filter(Boolean);
    const scored = this.entries
      .filter((e) => !scope || e.scope === 'studio' || e.scope === scope)
      .map((e) => {
        const hay = `${e.title} ${e.content} ${e.category} ${e.tags.join(' ')}`.toLowerCase();
        let score = e.pinned ? 2 : 0;
        for (const t of terms) {
          if (e.title.toLowerCase().includes(t)) score += 3;
          else if (hay.includes(t)) score += 1;
        }
        return { entry: e, score };
      })
      .filter((x) => x.score > (x.entry.pinned ? 2 : 0))
      .sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt);
    return scored.slice(0, limit).map((x) => x.entry);
  }

  upsert(opts: {
    scope?: 'studio' | BotId;
    category?: MemoryCategory;
    title: string;
    content: string;
    tags?: string[];
    authorBotId: BotId | 'user' | 'system';
    pinned?: boolean;
  }): MemoryEntry {
    const now = Date.now();
    const title = opts.title.trim();
    const scope = opts.scope ?? 'studio';
    const existing = this.entries.find(
      (e) => e.scope === scope && e.title.toLowerCase() === title.toLowerCase(),
    );
    if (existing) {
      existing.category = opts.category ?? existing.category;
      existing.content = opts.content.trim();
      existing.tags = opts.tags ? [...new Set(opts.tags.map((t) => t.trim()).filter(Boolean))] : existing.tags;
      existing.authorBotId = opts.authorBotId;
      if (opts.pinned !== undefined) existing.pinned = opts.pinned;
      existing.updatedAt = now;
      this.save();
      return { ...existing };
    }
    const entry: MemoryEntry = {
      id: `M-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      scope,
      category: opts.category ?? 'lesson',
      title,
      content: opts.content.trim(),
      tags: [...new Set((opts.tags ?? []).map((t) => t.trim()).filter(Boolean))],
      authorBotId: opts.authorBotId,
      pinned: Boolean(opts.pinned),
      createdAt: now,
      updatedAt: now,
    };
    this.entries.unshift(entry);
    if (this.entries.length > 400) {
      this.entries = [
        ...this.entries.filter((e) => e.pinned),
        ...this.entries.filter((e) => !e.pinned).slice(0, 320),
      ];
    }
    this.save();
    return { ...entry };
  }

  delete(idOrTitle: string): boolean {
    const needle = idOrTitle.trim().toLowerCase();
    const before = this.entries.length;
    this.entries = this.entries.filter(
      (e) => e.id.toLowerCase() !== needle && e.title.toLowerCase() !== needle,
    );
    const removed = this.entries.length < before;
    if (removed) this.save();
    return removed;
  }

  /** Builds a compact, high-signal memory block injected automatically into every bot call. */
  buildPromptContext(botId: BotId, maxChars = 3200): string {
    const items = this.list({ scope: botId, limit: 30 });
    if (items.length === 0) return '';
    const lines: string[] = ['PERSISTENT STUDIO MEMORY (survives restarts, clears & model switches):'];
    let used = lines[0].length;
    for (const m of items) {
      const tagStr = m.tags.length ? ` [${m.tags.join(', ')}]` : '';
      const scopeStr = m.scope === 'studio' ? 'STUDIO' : `@${m.scope}`;
      const line = `- [${m.id} · ${scopeStr} · ${m.category}${m.pinned ? ' · PINNED' : ''}] ${m.title}: ${m.content}${tagStr}`;
      if (used + line.length > maxChars) break;
      lines.push(line);
      used += line.length + 1;
    }
    return lines.join('\n');
  }
}
