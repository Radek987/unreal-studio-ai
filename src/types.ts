import type {
  BotId,
  BotProfile,
  ChatMessage,
  ChatUsage,
  CompileGateStatus,
  LockScope,
  McpCallLog,
  ModelInfo,
  ModelProviderId,
  ProjectIndex,
  ProviderMode,
  ResourceLock,
  ServiceHealth,
  StudioConfig,
  StudioEvent,
  StudioMessage,
  StudioSnapshot,
  StudioTask,
  UsageTotals,
} from '../server/types';

export type {
  BotId,
  BotProfile,
  ChatMessage,
  ChatUsage,
  CompileGateStatus,
  LockScope,
  McpCallLog,
  ModelInfo,
  ModelProviderId,
  ProjectIndex,
  ProviderMode,
  ResourceLock,
  ServiceHealth,
  StudioConfig,
  StudioEvent,
  StudioMessage,
  StudioSnapshot,
  StudioTask,
  UsageTotals,
};

declare global {
  interface Window {
    studioDesktop?: {
      isElectron: boolean;
      getServerUrl: () => Promise<string>;
      pickFolder: (title?: string) => Promise<string | null>;
      openExternal: (url: string) => Promise<void>;
    };
  }
}
