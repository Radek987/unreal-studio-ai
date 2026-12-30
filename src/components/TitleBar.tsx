import { Command, RefreshCw, Settings, ShieldAlert } from 'lucide-react';
import type { CompileGateStatus, ProviderMode, ServiceHealth, UsageTotals } from '../types';

interface TitleBarProps {
  wsConnected: boolean;
  health: ServiceHealth;
  compileGate: CompileGateStatus;
  projectName: string | null;
  activeProvider: ProviderMode;
  usage: UsageTotals;
  onChangeProvider: (mode: ProviderMode) => void;
  onRefreshHealth: () => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
}

export function TitleBar({
  wsConnected,
  health,
  compileGate,
  projectName,
  activeProvider,
  usage,
  onChangeProvider,
  onRefreshHealth,
  onOpenPalette,
  onOpenSettings,
}: TitleBarProps) {
  return (
    <header className="title-bar">
      <div className="row" style={{ gap: 10 }}>
        <div className="brand">
          <div className="brand-mark">US</div>
          <span>Unreal Studio</span>
        </div>
        {projectName && (
          <span className="pill mono" title="Aktivní UE 5.9 projekt">
            {projectName}
          </span>
        )}
        <div className="segmented" title="Přepínač zdroje modelů">
          <button className={activeProvider === 'auto' ? 'active' : ''} onClick={() => onChangeProvider('auto')}>
            Auto
          </button>
          <button
            className={activeProvider === 'opencode' ? 'active free' : ''}
            onClick={() => onChangeProvider('opencode')}
          >
            OC
          </button>
          <button className={activeProvider === 'nvidia' ? 'active' : ''} onClick={() => onChangeProvider('nvidia')}>
            NVIDIA
          </button>
          <button
            className={activeProvider === 'claude-code' ? 'active' : ''}
            onClick={() => onChangeProvider('claude-code')}
          >
            Claude
          </button>
          <button className={activeProvider === 'codex' ? 'active' : ''} onClick={() => onChangeProvider('codex')}>
            Codex
          </button>
        </div>
        {(compileGate.phase === 'waiting-bots' || compileGate.phase === 'compiling') && (
          <div className={`compile-banner ${compileGate.phase === 'compiling' ? 'compiling' : ''}`}>
            <ShieldAlert size={13} />
            {compileGate.phase === 'compiling'
              ? `COMPILING (@${compileGate.requestedBy})`
              : `Gate: ${compileGate.waitingForBots.map((b) => `@${b}`).join(', ')}`}
          </div>
        )}
      </div>

      <div className="status-pills">
        <span
          className="pill mono"
          title={`Celkem tokenů: ${usage.totalInputTokens.toLocaleString()} in / ${usage.totalOutputTokens.toLocaleString()} out`}
        >
          <span className="pill-dot ok" />
          ${usage.totalCostUsd.toFixed(4)}
        </span>
        <span className="pill" title={health.ueMcp.error || health.ueMcp.url}>
          <span className={`pill-dot ${health.ueMcp.reachable ? 'ok' : 'err'}`} />
          UE 5.9
        </span>
        <span className="pill" title={health.kimodo.error || `${health.kimodo.url} (${(health.kimodo.availableModels ?? []).join(', ')})`}>
          <span className={`pill-dot ${health.kimodo.reachable ? 'ok' : 'err'}`} />
          Kimodo
        </span>
        <span className="pill" title={`${health.nvidia.baseUrl} (${health.nvidia.source})`}>
          <span className={`pill-dot ${health.nvidia.configured ? 'ok' : 'warn'}`} />
          NVIDIA
        </span>
        <span className="pill" title={`${health.opencode.version ?? ''} ${health.opencode.url}`}>
          <span className={`pill-dot ${health.opencode.installed ? (health.opencode.running ? 'ok' : 'warn') : 'err'}`} />
          OC
        </span>
        <span className="pill" title={`Claude Code ${health.claudeCode.version ?? ''}`}>
          <span className={`pill-dot ${health.claudeCode.loggedIn ? 'ok' : health.claudeCode.installed ? 'warn' : 'err'}`} />
          Claude
        </span>
        <span
          className="pill"
          title={
            health.codex.rateLimits
              ? `Codex ${health.codex.version ?? ''} (${health.codex.rateLimits.planType ?? 'sub'})\n` +
                `5h okno: ${health.codex.rateLimits.primaryUsedPercent ?? 0}%${
                  health.codex.rateLimits.primaryResetsAt
                    ? ` (reset ${new Date(health.codex.rateLimits.primaryResetsAt * 1000).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' })})`
                    : ''
                }\n` +
                `Týdenní (7d): ${health.codex.rateLimits.secondaryUsedPercent ?? 0}%${
                  health.codex.rateLimits.secondaryResetsAt
                    ? ` (reset ${new Date(health.codex.rateLimits.secondaryResetsAt * 1000).toLocaleDateString('cs-CZ')})`
                    : ''
                }`
              : `Codex ${health.codex.version ?? ''}`
          }
        >
          <span
            className={`pill-dot ${
              !health.codex.loggedIn
                ? health.codex.installed
                  ? 'warn'
                  : 'err'
                : (health.codex.rateLimits?.primaryUsedPercent ?? 0) >= 85
                  ? 'err'
                  : (health.codex.rateLimits?.primaryUsedPercent ?? 0) >= 60
                    ? 'warn'
                    : 'ok'
            }`}
          />
          Codex
          {typeof health.codex.rateLimits?.primaryUsedPercent === 'number' && (
            <span className="mono" style={{ fontSize: 10.5, opacity: 0.9 }}>
              5h:{health.codex.rateLimits.primaryUsedPercent}%
            </span>
          )}
        </span>
        <span className="pill" title="Live WebSocket Bus">
          <span className={`pill-dot ${wsConnected ? 'ok' : 'warn'}`} />
        </span>
        <button onClick={onOpenPalette} className="row" title="Rychlé příkazy (Ctrl+K)">
          <Command size={12} />
          <span style={{ fontSize: 11 }}>Ctrl+K</span>
        </button>
        <button onClick={onRefreshHealth} title="Znovu zkontrolovat služby">
          <RefreshCw size={13} />
        </button>
        <button onClick={onOpenSettings} className="row" title="Nastavení studia & OpenCode">
          <Settings size={13} />
          <span>Settings</span>
        </button>
      </div>
    </header>
  );
}
