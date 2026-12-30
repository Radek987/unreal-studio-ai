import fs from 'node:fs';
import path from 'node:path';
import type { ServiceHealth, StudioConfig } from './types.js';

export interface FreesoundHit {
  id: number;
  name: string;
  duration: number;
  license: string;
  username: string;
  previewUrl: string;
  pageUrl: string;
}

/**
 * Freesound.org CC0 / free SFX fallback when ElevenLabs credits are exhausted.
 */
export class FreesoundClient {
  private getConfig: () => StudioConfig;

  constructor(getConfig: () => StudioConfig) {
    this.getConfig = getConfig;
  }

  resolveApiKey(): { key: string; source: 'config' | 'env' | 'none' } {
    const cfg = this.getConfig();
    if (cfg.freesoundApiKey?.trim()) return { key: cfg.freesoundApiKey.trim(), source: 'config' };
    if (process.env.FREESOUND_API_KEY?.trim()) return { key: process.env.FREESOUND_API_KEY.trim(), source: 'env' };
    return { key: '', source: 'none' };
  }

  getHealth(): ServiceHealth['freesound'] {
    const { key, source } = this.resolveApiKey();
    return { configured: Boolean(key), source };
  }

  async searchSfx(query: string, limit = 6): Promise<{ ok: boolean; results: FreesoundHit[]; error?: string }> {
    const { key } = this.resolveApiKey();
    if (!key) {
      return {
        ok: false,
        results: [],
        error: 'Chybí FREESOUND_API_KEY (zdarma na freesound.org/apiv2/apply). Přidej jej v Settings → Integrace & MCP.',
      };
    }

    try {
      const url = new URL('https://freesound.org/apiv2/search/text/');
      url.searchParams.set('query', query);
      url.searchParams.set('page_size', String(Math.min(Math.max(limit, 1), 15)));
      url.searchParams.set('fields', 'id,name,duration,license,username,previews,url');
      url.searchParams.set('filter', 'duration:[0.1 TO 30]');

      const resp = await fetch(url.toString(), {
        headers: { authorization: `Token ${key}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) {
        const txt = await resp.text();
        return { ok: false, results: [], error: `Freesound HTTP ${resp.status}: ${txt.slice(0, 200)}` };
      }
      const data = (await resp.json()) as {
        results?: Array<{
          id: number;
          name: string;
          duration: number;
          license: string;
          username: string;
          url: string;
          previews?: { 'preview-hq-mp3'?: string; 'preview-lq-mp3'?: string };
        }>;
      };
      const results = (data.results ?? [])
        .map<FreesoundHit>((r) => ({
          id: r.id,
          name: r.name,
          duration: Number(r.duration ?? 0),
          license: r.license,
          username: r.username,
          previewUrl: r.previews?.['preview-hq-mp3'] || r.previews?.['preview-lq-mp3'] || '',
          pageUrl: r.url,
        }))
        .filter((r) => Boolean(r.previewUrl));
      return { ok: true, results };
    } catch (err) {
      return { ok: false, results: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  async downloadPreview(hit: { id: number; name: string; previewUrl: string }, outputDir: string): Promise<{ ok: boolean; path?: string; bytes?: number; error?: string }> {
    try {
      const resp = await fetch(hit.previewUrl, { signal: AbortSignal.timeout(25000) });
      if (!resp.ok) return { ok: false, error: `Download HTTP ${resp.status}` };
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.mkdirSync(outputDir, { recursive: true });
      const slug = hit.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32).replace(/^-|-$/g, '') || 'sound';
      const outPath = path.join(outputDir, `fs-${hit.id}-${slug}.mp3`);
      fs.writeFileSync(outPath, buf);
      return { ok: true, path: outPath, bytes: buf.length };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
