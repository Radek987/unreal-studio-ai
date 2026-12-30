export type BotId =
  | 'director'
  | 'cpp-dev'
  | 'bp-tech'
  | 'blender-artist'
  | 'motion-ai'
  | 'sound-designer'
  | 'level-env'
  | 'qa-playtest'
  | string;

export type BotState = 'idle' | 'working' | 'waiting' | 'paused' | 'offline' | 'error';

export type LockScope = 'global-editor' | 'compile' | 'pie' | 'asset' | 'file' | 'blender-scene' | 'kimodo-gpu';

export interface BotProfile {
  id: BotId;
  name: string;
  role: string;
  specialty: string;
  color: string;
  avatarEmoji: string;
  /** OpenCode model ID, e.g. "anthropic/claude-sonnet-4-5" or "openai/gpt-5" or "google/gemini-2.5-pro" */
  model: string;
  /** OpenCode agent mode / permission profile */
  permissionMode: 'full' | 'plan' | 'ask';
  /** Which MCP servers / toolsets this bot primarily uses */
  toolsets: string[];
  /** Can this bot trigger LiveCoding/UBT compile directly? */
  canCompile: boolean;
  /** Can this bot mutate UE editor assets/levels? */
  canMutateUe: boolean;
  /** Can this bot mutate Blender scene? */
  canMutateBlender: boolean;
  /** System instructions injected into OpenCode agent config */
  systemPrompt: string;
  /** Dynamic runtime state */
  state: BotState;
  currentIntent: string;
  activeTaskId?: string | null;
  lastHeartbeat: number;
  sessionId?: string | null;
}

export interface StudioMessage {
  id: string;
  channel: 'studio' | 'dm' | 'compile' | 'system';
  from: BotId | 'user' | 'system';
  to?: BotId | 'all';
  mentions: BotId[];
  content: string;
  metadata?: Record<string, unknown>;
  createdAt: number;
}

export type ProviderMode = 'auto' | 'opencode' | 'nvidia' | 'openrouter' | 'ollama' | 'claude-code' | 'codex';

export type ModelProviderId = 'opencode' | 'nvidia' | 'openrouter' | 'ollama' | 'claude-code' | 'codex' | 'other';

export interface ModelInfo {
  id: string;
  provider: ModelProviderId;
  label: string;
  tier: 'free' | 'dev-free' | 'local' | 'subscription' | 'paid';
  inputPricePerM: number;
  outputPricePerM: number;
  pricingLabel: string;
  capabilities: Array<'coding' | 'vision' | 'reasoning' | 'fast' | 'tools'>;
  note?: string;
}

export interface ChatUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  costUsd: number;
  provider: ModelProviderId;
}

export interface ChatMessage {
  id: string;
  botId: BotId;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  model?: string;
  provider?: ModelProviderId;
  usage?: ChatUsage;
  toolName?: string;
  toolStatus?: 'running' | 'ok' | 'blocked' | 'error';
  toolArgs?: unknown;
  toolResult?: unknown;
  createdAt: number;
}

export interface ResourceLock {
  id: string;
  scope: LockScope;
  resource: string;
  ownerBotId: BotId;
  reason: string;
  acquiredAt: number;
  expiresAt: number;
}

export type CompilePhase =
  | 'idle'
  | 'checking'
  | 'waiting-bots'
  | 'compiling'
  | 'succeeded'
  | 'failed';

export interface CompileGateStatus {
  phase: CompilePhase;
  requestedBy: BotId | null;
  reason: string;
  startedAt: number | null;
  finishedAt: number | null;
  waitingForBots: BotId[];
  readyBots: BotId[];
  lastError: string | null;
  lastOutput: string | null;
}

export type TaskStatus = 'backlog' | 'in_progress' | 'blocked' | 'review' | 'done';

export interface StudioTask {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  assignee: BotId | null;
  createdBy: BotId | 'user';
  priority: 'low' | 'normal' | 'high' | 'critical';
  dependsOn: string[];
  assetsTouched: string[];
  createdAt: number;
  updatedAt: number;
}

export interface McpCallLog {
  id: string;
  botId: BotId;
  target: 'ue' | 'studio' | 'blender' | 'kimodo';
  method: string;
  toolName: string;
  status: 'ok' | 'blocked' | 'error';
  durationMs: number;
  summary: string;
  error?: string;
  createdAt: number;
}

export interface ProjectIndex {
  projectPath: string;
  uprojectFile: string | null;
  engineAssociation: string | null;
  plugins: Array<{ name: string; enabled: boolean }>;
  cppModules: Array<{ name: string; files: number; classes: string[] }>;
  contentFolders: Array<{ path: string; assetCount: number }>;
  totalAssets: number;
  totalCppFiles: number;
  hasNativeMcpPluginHint: boolean;
  scannedAt: number;
}

export interface StudioConfig {
  orchestratorPort: number;
  ueProjectPath: string;
  ueMcpUrl: string;
  ueToolSearchEnabled: boolean;
  blenderMcpCommand: string;
  blenderMcpArgs: string[];
  blenderSkillsPath: string;
  kimodoUrl: string;
  opencodeServerUrl: string;
  opencodeBinary: string;
  opencodeAutoSpawn: boolean;
  activeProvider: ProviderMode;
  onlyFreeModels: boolean;
  nvidiaApiBaseUrl: string;
  nvidiaApiKey: string;
  modelTemperature: number;
  modelMaxTokens: number;
  modelMaxToolSteps: number;
  modelReasoningEffort: 'low' | 'medium' | 'high' | 'ultra';
  openRouterApiKey: string;
  ollamaUrl: string;
  elevenLabsApiKey: string;
  elevenLabsDefaultVoiceId: string;
  freesoundApiKey: string;
  enableContext7Mcp: boolean;
  enableGithubMcp: boolean;
  autoHandoffEnabled: boolean;
  autoHandoffMaxHops: number;
  defaultModel: string;
  lockDefaultTtlMs: number;
  compileWaitTimeoutMs: number;
  botModels: Record<string, string>;
}

export interface ServiceHealth {
  ueMcp: { reachable: boolean; url: string; toolCount?: number; latencyMs?: number; error?: string };
  opencode: {
    installed: boolean;
    running: boolean;
    url: string;
    binary?: string;
    version?: string;
    freeModelCount?: number;
    error?: string;
  };
  nvidia: {
    configured: boolean;
    source: 'config' | 'env' | 'none';
    baseUrl: string;
  };
  openRouter: {
    configured: boolean;
    source: 'config' | 'env' | 'none';
    freeCount: number;
  };
  ollama: {
    reachable: boolean;
    url: string;
    models: string[];
    error?: string;
  };
  freesound: {
    configured: boolean;
    source: 'config' | 'env' | 'none';
  };
  claudeCode: {
    installed: boolean;
    loggedIn: boolean;
    version?: string;
    binary?: string;
  };
  codex: {
    installed: boolean;
    loggedIn: boolean;
    version?: string;
    binary?: string;
    rateLimits?: {
      planType?: string;
      primaryUsedPercent?: number;
      primaryWindowMinutes?: number;
      primaryResetsAt?: number;
      secondaryUsedPercent?: number;
      secondaryWindowMinutes?: number;
      secondaryResetsAt?: number;
      updatedAt: number;
    } | null;
  };
  elevenLabs: {
    configured: boolean;
    source: 'config' | 'env' | 'none';
    mcpUrl: string;
  };
  kimodo: {
    reachable: boolean;
    url: string;
    latencyMs?: number;
    availableModels?: string[];
    availableQuantizations?: string[];
    error?: string;
  };
  blenderMcp: { configured: boolean; command: string; args: string[]; skillsFound: boolean };
}

export interface UsageTotals {
  totalCostUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  byProvider: Record<string, { costUsd: number; inputTokens: number; outputTokens: number; calls: number }>;
}

export interface UeEditorHeartbeat {
  projectName: string;
  mapName: string;
  dirtyPackageCount: number;
  pieActive: boolean;
  recordingAudio: boolean;
  selectedAssets: string[];
  recentErrors: string[];
  receivedAt: number;
}

export interface StudioSnapshot {
  config: StudioConfig;
  health: ServiceHealth;
  bots: BotProfile[];
  locks: ResourceLock[];
  compileGate: CompileGateStatus;
  tasks: StudioTask[];
  studioMessages: StudioMessage[];
  mcpLogs: McpCallLog[];
  projectIndex: ProjectIndex | null;
  usage: UsageTotals;
  editorHeartbeat?: UeEditorHeartbeat | null;
}

export type StudioEvent =
  | { type: 'snapshot'; payload: StudioSnapshot }
  | { type: 'bot:update'; payload: BotProfile }
  | { type: 'board:message'; payload: StudioMessage }
  | { type: 'chat:message'; payload: ChatMessage }
  | {
      type: 'chat:stream';
      payload: { botId: BotId; delta?: string; thinkingDelta?: string; done?: boolean; model?: string };
    }
  | { type: 'lock:update'; payload: ResourceLock[] }
  | { type: 'compile:update'; payload: CompileGateStatus }
  | { type: 'task:update'; payload: StudioTask[] }
  | { type: 'mcp:log'; payload: McpCallLog }
  | { type: 'health:update'; payload: ServiceHealth }
  | { type: 'project:index'; payload: ProjectIndex | null }
  | { type: 'config:update'; payload: StudioConfig };
