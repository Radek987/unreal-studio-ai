import fs from 'node:fs';
import path from 'node:path';
import type { ServiceHealth, StudioConfig } from './types.js';

export const ELEVENLABS_MCP_URL = 'https://api.elevenlabs.io/v1/mcp';

export interface ElevenLabsGenResult {
  ok: boolean;
  path?: string;
  bytes?: number;
  error?: string;
}

/**
 * ElevenLabs client for Game Dev Audio:
 *  - Official remote OAuth MCP server (`https://api.elevenlabs.io/v1/mcp`)
 *  - Direct REST API for Sound Effects (SFX) and NPC Voiceovers (TTS) -> saves MP3 straight into UE 5.9 Content/Imports/Audio/
 */
export class ElevenLabsClient {
  private getConfig: () => StudioConfig;

  constructor(getConfig: () => StudioConfig) {
    this.getConfig = getConfig;
  }

  resolveApiKey(): { key: string; source: 'config' | 'env' | 'none' } {
    const cfg = this.getConfig();
    if (cfg.elevenLabsApiKey?.trim()) return { key: cfg.elevenLabsApiKey.trim(), source: 'config' };
    if (process.env.ELEVENLABS_API_KEY?.trim()) return { key: process.env.ELEVENLABS_API_KEY.trim(), source: 'env' };
    return { key: '', source: 'none' };
  }

  getHealth(): ServiceHealth['elevenLabs'] {
    const { key, source } = this.resolveApiKey();
    return {
      configured: Boolean(key),
      source,
      mcpUrl: ELEVENLABS_MCP_URL,
    };
  }

  async generateSfx(opts: {
    prompt: string;
    durationSeconds?: number;
    outputDir: string;
  }): Promise<ElevenLabsGenResult> {
    const { key } = this.resolveApiKey();
    if (!key) {
      return {
        ok: false,
        error: 'Chybí ELEVENLABS_API_KEY (vlož v Settings), nebo použij oficiální OAuth MCP: `opencode mcp auth elevenlabs`.',
      };
    }

    try {
      const resp = await fetch('https://api.elevenlabs.io/v1/sound-generation', {
        method: 'POST',
        headers: {
          'xi-api-key': key,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          text: opts.prompt,
          duration_seconds: Math.min(Math.max(Number(opts.durationSeconds ?? 2.5), 0.5), 22),
          prompt_influence: 0.45,
        }),
        signal: AbortSignal.timeout(45000),
      });
      if (!resp.ok) {
        const txt = await resp.text();
        return { ok: false, error: `ElevenLabs SFX HTTP ${resp.status}: ${txt.slice(0, 240)}` };
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.mkdirSync(opts.outputDir, { recursive: true });
      const slug = opts.prompt.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32).replace(/^-|-$/g, '') || 'sfx';
      const outPath = path.join(opts.outputDir, `sfx-${slug}-${Date.now().toString(36)}.mp3`);
      fs.writeFileSync(outPath, buf);
      return { ok: true, path: outPath, bytes: buf.length };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async generateTts(opts: {
    text: string;
    voiceId?: string;
    outputDir: string;
  }): Promise<ElevenLabsGenResult> {
    const { key } = this.resolveApiKey();
    if (!key) {
      return {
        ok: false,
        error: 'Chybí ELEVENLABS_API_KEY (vlož v Settings), nebo použij oficiální OAuth MCP: `opencode mcp auth elevenlabs`.',
      };
    }

    const voiceId = opts.voiceId?.trim() || this.getConfig().elevenLabsDefaultVoiceId || 'JBFqnCBsd6RMkjVDRZzb';
    try {
      const resp = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
        method: 'POST',
        headers: {
          'xi-api-key': key,
          'content-type': 'application/json',
          accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text: opts.text,
          model_id: 'eleven_multilingual_v2',
        }),
        signal: AbortSignal.timeout(45000),
      });
      if (!resp.ok) {
        const txt = await resp.text();
        return { ok: false, error: `ElevenLabs TTS HTTP ${resp.status}: ${txt.slice(0, 240)}` };
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.mkdirSync(opts.outputDir, { recursive: true });
      const slug = opts.text.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28).replace(/^-|-$/g, '') || 'voice';
      const outPath = path.join(opts.outputDir, `vo-${slug}-${Date.now().toString(36)}.mp3`);
      fs.writeFileSync(outPath, buf);
      return { ok: true, path: outPath, bytes: buf.length };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
