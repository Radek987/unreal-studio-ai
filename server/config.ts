import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StudioConfig } from './types.js';

export const DEFAULT_DATA_DIR = path.join(os.homedir(), '.unreal-studio');

export function createDefaultConfig(): StudioConfig {
  return {
    orchestratorPort: 43100,
    ueProjectPath: '',
    ueMcpUrl: 'http://127.0.0.1:8000/mcp',
    ueToolSearchEnabled: true,
    blenderMcpCommand: 'uvx',
    blenderMcpArgs: ['mcp-for-blender'],
    blenderSkillsPath: '',
    kimodoUrl: 'http://localhost:8094',
    opencodeServerUrl: 'http://127.0.0.1:28894',
    opencodeBinary: 'opencode',
    opencodeAutoSpawn: false,
    activeProvider: 'auto',
    onlyFreeModels: true,
    nvidiaApiBaseUrl: 'https://integrate.api.nvidia.com/v1',
    nvidiaApiKey: '',
    modelTemperature: 0.4,
    modelMaxTokens: 8192,
    modelMaxToolSteps: 100,
    modelReasoningEffort: 'medium',
    openRouterApiKey: '',
    ollamaUrl: 'http://127.0.0.1:11434',
    elevenLabsApiKey: '',
    elevenLabsDefaultVoiceId: 'JBFqnCBsd6RMkjVDRZzb',
    freesoundApiKey: '',
    enableContext7Mcp: true,
    enableGithubMcp: false,
    autoHandoffEnabled: true,
    autoHandoffMaxHops: 2,
    defaultModel: 'opencode/deepseek-v4.1-flash-free',
    lockDefaultTtlMs: 5 * 60 * 1000,
    compileWaitTimeoutMs: 12000,
    botModels: {},
  };
}

export class ConfigStore {
  readonly dataDir: string;
  readonly configPath: string;
  private current: StudioConfig;

  constructor(dataDir = DEFAULT_DATA_DIR) {
    this.dataDir = dataDir;
    this.configPath = path.join(dataDir, 'studio-config.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.current = this.load();
  }

  private load(): StudioConfig {
    const defaults = createDefaultConfig();
    if (!fs.existsSync(this.configPath)) {
      return defaults;
    }
    try {
      const rawText = fs.readFileSync(this.configPath, 'utf8').replace(/^\uFEFF/, '');
      const raw = JSON.parse(rawText) as Partial<StudioConfig>;
      return {
        ...defaults,
        ...raw,
        blenderMcpArgs: Array.isArray(raw.blenderMcpArgs) ? raw.blenderMcpArgs : defaults.blenderMcpArgs,
        botModels: raw.botModels && typeof raw.botModels === 'object' ? raw.botModels : {},
      };
    } catch {
      return defaults;
    }
  }

  get(): StudioConfig {
    return structuredClone(this.current);
  }

  update(patch: Partial<StudioConfig>): StudioConfig {
    this.current = {
      ...this.current,
      ...patch,
      botModels: patch.botModels ? { ...this.current.botModels, ...patch.botModels } : this.current.botModels,
    };
    const tmp = `${this.configPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.current, null, 2), 'utf8');
    fs.renameSync(tmp, this.configPath);
    return this.get();
  }
}
