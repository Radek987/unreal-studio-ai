import type {
  ChatMessage,
  LockScope,
  ModelInfo,
  ProjectIndex,
  ServiceHealth,
  StudioConfig,
  StudioEvent,
  StudioSnapshot,
  StudioTask,
} from './types';

let cachedBase = 'http://127.0.0.1:43100';

export async function resolveServerUrl(): Promise<string> {
  if (window.studioDesktop?.getServerUrl) {
    cachedBase = await window.studioDesktop.getServerUrl();
  }
  return cachedBase;
}

export function getServerUrl(): string {
  return cachedBase;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${cachedBase}${path}`, {
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await resp.json()) as T & { error?: string };
  if (!resp.ok) {
    throw new Error(data?.error || `HTTP ${resp.status}`);
  }
  return data;
}

export const studioApi = {
  snapshot: () => req<StudioSnapshot>('/api/snapshot'),
  health: () => req<ServiceHealth>('/api/health'),
  updateConfig: (patch: Partial<StudioConfig>) =>
    req<StudioConfig>('/api/config', { method: 'PUT', body: JSON.stringify(patch) }),
  scanProject: () => req<ProjectIndex | null>('/api/project/scan', { method: 'POST' }),
  testFreeModels: () =>
    req<{
      ok: boolean;
      testedAt: number;
      totalCount: number;
      workingCount: number;
      results: Array<{ provider: string; model: string; ok: boolean; latencyMs: number; status?: number; error?: string }>;
    }>('/api/models/test-free', { method: 'POST' }),
  fetchModels: () => req<{ models: string[]; catalog: ModelInfo[] }>('/api/opencode/models'),
  startOpenCode: () => req<{ ok: boolean; message: string }>('/api/opencode/start', { method: 'POST' }),
  syncGlobalOpenCode: () =>
    req<{ ok: boolean; path?: string; error?: string }>('/api/opencode/sync-global', { method: 'POST' }),
  exportOpenCodeConfig: (targetDir?: string) =>
    req<{ ok: boolean; path?: string; error?: string }>('/api/opencode/export', {
      method: 'POST',
      body: JSON.stringify({ targetDir }),
    }),
  getOpenCodeConfig: () => req<Record<string, unknown>>('/api/opencode/config'),
  getChat: (botId: string) => req<{ messages: ChatMessage[] }>(`/api/bots/${botId}/chat`),
  sendChat: (botId: string, text: string) =>
    req<{ ok: boolean; reply?: string; offline?: boolean; aborted?: boolean; error?: string }>(`/api/bots/${botId}/send`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  abortChat: (botId: string) =>
    req<{ ok: boolean; aborted: boolean }>(`/api/bots/${botId}/abort`, { method: 'POST' }),
  clearChat: (botId: string) => req<{ ok: boolean }>(`/api/bots/${botId}/clear`, { method: 'POST' }),
  updateBot: (
    botId: string,
    patch: { model?: string; permissionMode?: 'full' | 'plan' | 'ask'; state?: string; currentIntent?: string },
  ) => req(`/api/bots/${botId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  memoryList: (q?: string) =>
    req<{
      entries: Array<{
        id: string;
        scope: string;
        category: string;
        title: string;
        content: string;
        tags: string[];
        authorBotId: string;
        pinned: boolean;
        updatedAt: number;
      }>;
      filePath: string;
    }>(`/api/memory${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  memorySave: (payload: {
    title: string;
    content: string;
    scope?: string;
    category?: string;
    tags?: string[];
    pinned?: boolean;
  }) => req('/api/memory', { method: 'POST', body: JSON.stringify(payload) }),
  memoryDelete: (id: string) => req<{ ok: boolean }>(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  postBoard: (content: string, from = 'user') =>
    req('/api/board', { method: 'POST', body: JSON.stringify({ content, from }) }),
  createTask: (task: Partial<StudioTask>) =>
    req<StudioTask>('/api/tasks', { method: 'POST', body: JSON.stringify(task) }),
  updateTask: (taskId: string, patch: Partial<StudioTask>) =>
    req<StudioTask>(`/api/tasks/${taskId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  acquireLock: (ownerBotId: string, scope: LockScope, resource: string, reason: string) =>
    req('/api/locks', { method: 'POST', body: JSON.stringify({ ownerBotId, scope, resource, reason }) }),
  releaseLocks: (ownerBotId: string) => req(`/api/locks/${encodeURIComponent(ownerBotId)}`, { method: 'DELETE' }),
  requestCompile: (botId: string, reason: string) =>
    req('/api/compile/request', { method: 'POST', body: JSON.stringify({ botId, reason }) }),
  finishCompile: (botId: string, success: boolean, output?: string) =>
    req('/api/compile/finish', { method: 'POST', body: JSON.stringify({ botId, success, output }) }),
  markReady: (botId: string) =>
    req('/api/compile/ready', { method: 'POST', body: JSON.stringify({ botId }) }),
  kimodoList: () =>
    req<{
      models: Array<{ id: string; label: string; skeleton: string; commercial: boolean; available: boolean }>;
      quantizations: Array<{ id: string; label: string; available: boolean }>;
      animations: Array<{ id: string; prompt: string; frames: number; status: string; model: string; error?: string }>;
    }>('/api/kimodo/models'),
  kimodoGenerate: (payload: { prompt: string; frames: number; steps: number; model: string; textQuantization: string }) =>
    req<{ id: string; status: string }>('/api/kimodo/generate', { method: 'POST', body: JSON.stringify(payload) }),
  kimodoDownload: (animationId: string) =>
    req<{ path: string; bytes: number }>(`/api/kimodo/download/${encodeURIComponent(animationId)}`, { method: 'POST' }),
  genaiImage: (payload: { prompt: string; modelId: string; width?: number; height?: number }) =>
    req<{ ok: boolean; path?: string; bytes?: number; base64Preview?: string; error?: string }>('/api/genai/image', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  genai3d: (payload: { prompt: string; seed?: number }) =>
    req<{ ok: boolean; path?: string; bytes?: number; error?: string }>('/api/genai/3d', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  claudeLogin: () => req<{ ok: boolean; message: string }>('/api/auth/claude/login', { method: 'POST' }),
  codexLogin: () => req<{ ok: boolean; message: string }>('/api/auth/codex/login', { method: 'POST' }),
  mcpOAuth: (server: 'elevenlabs' | 'openart' | 'github') =>
    req<{ ok: boolean; message: string }>(`/api/mcp/auth/${server}`, { method: 'POST' }),
  audioSfx: (payload: { prompt: string; durationSeconds?: number }) =>
    req<{ ok: boolean; path?: string; bytes?: number; error?: string }>('/api/audio/sfx', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  audioTts: (payload: { text: string; voiceId?: string }) =>
    req<{ ok: boolean; path?: string; bytes?: number; error?: string }>('/api/audio/tts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  freesoundSearch: (q: string) =>
    req<{
      ok: boolean;
      results: Array<{
        id: number;
        name: string;
        duration: number;
        license: string;
        username: string;
        previewUrl: string;
        pageUrl: string;
      }>;
      error?: string;
    }>(`/api/audio/freesound/search?q=${encodeURIComponent(q)}`),
  freesoundDownload: (payload: { id: number; name: string; previewUrl: string }) =>
    req<{ ok: boolean; path?: string; bytes?: number; error?: string }>('/api/audio/freesound/download', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  ueProjects: () =>
    req<{ projects: Array<{ name: string; dir: string; uproject: string; modifiedAt: number }> }>('/api/ue/projects'),
  ueLaunch: (projectDir?: string) =>
    req<{ ok: boolean; message: string; projectDir: string }>('/api/ue/launch', {
      method: 'POST',
      body: JSON.stringify({ projectDir }),
    }),
  ueOpenFolder: (projectDir?: string) =>
    req<{ ok: boolean; dir: string }>('/api/ue/open-folder', {
      method: 'POST',
      body: JSON.stringify({ projectDir }),
    }),
  launchBlender: () => req<{ ok: boolean; message: string }>('/api/apps/blender', { method: 'POST' }),
  ueRestart: (projectDir?: string) =>
    req<{ ok: boolean; message: string }>('/api/ue/restart', {
      method: 'POST',
      body: JSON.stringify({ projectDir }),
    }),
  ueBuild: (projectDir?: string) =>
    req<{ ok: boolean; message: string }>('/api/ue/build', {
      method: 'POST',
      body: JSON.stringify({ projectDir }),
    }),
  ueSaveAll: () => req<{ ok: boolean; message: string }>('/api/ue/save-all', { method: 'POST' }),
  uePieToggle: (action: 'toggle' | 'start' | 'stop' = 'toggle') =>
    req<{ ok: boolean; active: boolean; message: string }>('/api/ue/pie', {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  ueScreenshot: () =>
    req<{ ok: boolean; message: string; preview?: string }>('/api/ue/screenshot', { method: 'POST' }),
  ueInstallPlugin: (projectDir?: string) =>
    req<{ ok: boolean; path: string; message: string }>('/api/ue/install-plugin', {
      method: 'POST',
      body: JSON.stringify({ projectDir }),
    }),
  listAssets: () =>
    req<{
      assets: Array<{
        name: string;
        ext: string;
        fullPath: string;
        relPath: string;
        source: string;
        sizeBytes: number;
        previewable3d: boolean;
      }>;
    }>('/api/assets/list'),
  listAudio: () =>
    req<{
      sounds: Array<{
        name: string;
        ext: string;
        fullPath: string;
        relPath: string;
        source: string;
        category: 'voice' | 'sfx' | 'other';
        sizeBytes: number;
      }>;
    }>('/api/audio/list'),
  analyzeAudio: (payload: { filePath: string; silenceThresholdDb?: number; minSilenceSec?: number }) =>
    req<{
      filePath: string;
      durationSec: number;
      sampleRate: number;
      channels: number;
      bitDepth: number;
      overallRmsDb: number;
      peakDb: number;
      clippedSamples: number;
      silenceThresholdDb: number;
      minSilenceSec: number;
      silenceSegments: Array<{ startSec: number; endSec: number; durationSec: number }>;
      totalSilenceSec: number;
      silenceRatio: number;
      loudPeaks: Array<{ timeSec: number; db: number }>;
      timelineDb: number[];
      summaryCz: string;
      recommendations: string[];
    }>('/api/audio/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export function connectStudioWs(onEvent: (event: StudioEvent) => void, onStatus: (connected: boolean) => void): () => void {
  const wsUrl = cachedBase.replace(/^http/, 'ws') + '/ws';
  let socket: WebSocket | null = null;
  let closed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (closed) return;
    socket = new WebSocket(wsUrl);
    socket.onopen = () => onStatus(true);
    socket.onmessage = (evt) => {
      try {
        onEvent(JSON.parse(String(evt.data)) as StudioEvent);
      } catch {
        // ignore bad frame
      }
    };
    socket.onclose = () => {
      onStatus(false);
      if (!closed) {
        retryTimer = setTimeout(connect, 2000);
      }
    };
  };
  connect();

  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    socket?.close();
  };
}
