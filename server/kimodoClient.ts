import fs from 'node:fs';
import path from 'node:path';
import type { ServiceHealth } from './types.js';

export interface KimodoModelInfo {
  id: string;
  label: string;
  skeleton: string;
  skeleton_key: string;
  license: string;
  commercial: boolean;
  available: boolean;
  reason?: string;
}

export interface KimodoQuantInfo {
  id: string;
  label: string;
  description: string;
  available: boolean;
  reason?: string;
}

export interface KimodoSegment {
  prompt: string;
  frames: number;
}

export interface KimodoAnimation {
  id: string;
  prompt: string;
  frames: number;
  diffusion_steps: number;
  seed: number;
  created_at: string;
  status: 'queued' | 'running' | 'ready' | 'failed' | string;
  error?: string;
  model: string;
  text_quantization: string;
  transition_frames?: number;
  progress?: string;
}

export interface KimodoGenerateRequest {
  prompt?: string;
  segments?: KimodoSegment[];
  transitionFrames?: number;
  frames?: number;
  steps?: number;
  seed?: number;
  model?: string;
  textQuantization?: string;
}

/**
 * Exact HTTP client for local `kimodo.cpp` demo server (`http://localhost:8094/`).
 * Endpoints verified against `kimodo.cpp/demo/main.go`:
 *  - GET  /api/models
 *  - GET  /api/text-quantizations
 *  - GET  /api/animations
 *  - POST /api/generate
 *  - GET  /api/animations/<id>/animation.glb
 */
export class KimodoClient {
  private getUrl: () => string;

  constructor(getUrl: () => string) {
    this.getUrl = getUrl;
  }

  private base(): string {
    return this.getUrl().replace(/\/$/, '');
  }

  async probe(): Promise<ServiceHealth['kimodo']> {
    const url = this.base();
    const start = Date.now();
    try {
      const [modelsResp, quantsResp] = await Promise.all([
        fetch(`${url}/api/models`, { signal: AbortSignal.timeout(2500) }),
        fetch(`${url}/api/text-quantizations`, { signal: AbortSignal.timeout(2500) }),
      ]);
      const latencyMs = Date.now() - start;
      if (!modelsResp.ok) {
        return { reachable: false, url, latencyMs, error: `HTTP ${modelsResp.status}` };
      }
      const models = (await modelsResp.json()) as KimodoModelInfo[];
      const quants = quantsResp.ok ? ((await quantsResp.json()) as KimodoQuantInfo[]) : [];
      return {
        reachable: true,
        url,
        latencyMs,
        availableModels: models.filter((m) => m.available).map((m) => m.id),
        availableQuantizations: quants.filter((q) => q.available).map((q) => q.id),
      };
    } catch (err) {
      return {
        reachable: false,
        url,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listModels(): Promise<KimodoModelInfo[]> {
    const resp = await fetch(`${this.base()}/api/models`, { signal: AbortSignal.timeout(4000) });
    if (!resp.ok) throw new Error(`Kimodo /api/models HTTP ${resp.status}`);
    return (await resp.json()) as KimodoModelInfo[];
  }

  async listTextQuantizations(): Promise<KimodoQuantInfo[]> {
    const resp = await fetch(`${this.base()}/api/text-quantizations`, { signal: AbortSignal.timeout(4000) });
    if (!resp.ok) throw new Error(`Kimodo /api/text-quantizations HTTP ${resp.status}`);
    return (await resp.json()) as KimodoQuantInfo[];
  }

  async listAnimations(): Promise<KimodoAnimation[]> {
    const resp = await fetch(`${this.base()}/api/animations`, { signal: AbortSignal.timeout(4000) });
    if (!resp.ok) throw new Error(`Kimodo /api/animations HTTP ${resp.status}`);
    return (await resp.json()) as KimodoAnimation[];
  }

  async generate(req: KimodoGenerateRequest): Promise<KimodoAnimation> {
    const frames = Math.min(Math.max(Number(req.frames ?? 120), 60), 150);
    const steps = Math.min(Math.max(Number(req.steps ?? 100), 1), 1000);
    const transitionFrames = Math.min(Math.max(Number(req.transitionFrames ?? 5), 1), 60);

    const payload = {
      prompt: req.prompt?.trim() ?? '',
      segments: req.segments?.map((s) => ({
        prompt: s.prompt.trim(),
        frames: Math.min(Math.max(Number(s.frames || frames), 60), 150),
      })),
      transition_frames: transitionFrames,
      frames,
      steps,
      seed: Number(req.seed ?? 0),
      model: req.model || 'soma-rp-v1.1',
      text_quantization: req.textQuantization || 'q8_0',
    };

    const resp = await fetch(`${this.base()}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });

    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(`Kimodo generate failed (HTTP ${resp.status}): ${txt.slice(0, 260)}`);
    }
    return (await resp.json()) as KimodoAnimation;
  }

  async downloadGlb(animationId: string, outputDir: string): Promise<{ path: string; bytes: number }> {
    const cleanId = animationId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!cleanId) throw new Error('Invalid animation id');
    const resp = await fetch(`${this.base()}/api/animations/${encodeURIComponent(cleanId)}/animation.glb`, {
      signal: AbortSignal.timeout(30000),
    });
    if (!resp.ok) {
      throw new Error(`Kimodo GLB download failed (HTTP ${resp.status}) — is animation status 'ready'?`);
    }
    fs.mkdirSync(outputDir, { recursive: true });
    const outPath = path.join(outputDir, `kimodo-${cleanId}.glb`);
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.writeFileSync(outPath, buf);
    return { path: outPath, bytes: buf.length };
  }
}
