import { useEffect, useState } from 'react';
import { connectStudioWs, getServerUrl, resolveServerUrl, studioApi } from './api';
import { BotRoster } from './components/BotRoster';
import { ChatPane, type ChatAttachment } from './components/ChatPane';
import { CommandPalette } from './components/CommandPalette';
import { SettingsModal } from './components/SettingsModal';
import { StudioBoard } from './components/StudioBoard';
import { TitleBar } from './components/TitleBar';
import type { ChatMessage, ModelInfo, ProviderMode, StudioEvent, StudioSnapshot, StudioTask } from './types';

export function App() {
  const [snapshot, setSnapshot] = useState<StudioSnapshot | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [selectedBotId, setSelectedBotId] = useState('director');
  const [chatByBot, setChatByBot] = useState<Record<string, ChatMessage[]>>({});
  const [catalog, setCatalog] = useState<ModelInfo[]>([]);
  const [sendingByBot, setSendingByBot] = useState<Record<string, boolean>>({});
  const [queuedByBot, setQueuedByBot] = useState<Record<string, string[]>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    let cleanup = () => {};
    void (async () => {
      try {
        await resolveServerUrl();
        const initial = await studioApi.snapshot();
        setSnapshot(initial);
        const mod = await studioApi.fetchModels();
        setCatalog(mod.catalog ?? []);

        cleanup = connectStudioWs((event: StudioEvent) => {
          setSnapshot((prev) => {
            if (event.type === 'snapshot') return event.payload;
            if (!prev) return prev;
            switch (event.type) {
              case 'bot:update':
                return {
                  ...prev,
                  bots: prev.bots.map((b) => (b.id === event.payload.id ? event.payload : b)),
                };
              case 'board:message':
                return { ...prev, studioMessages: [...prev.studioMessages.slice(-199), event.payload] };
              case 'lock:update':
                return { ...prev, locks: event.payload };
              case 'compile:update':
                return { ...prev, compileGate: event.payload };
              case 'task:update':
                return { ...prev, tasks: event.payload };
              case 'mcp:log':
                return { ...prev, mcpLogs: [event.payload, ...prev.mcpLogs].slice(0, 150) };
              case 'health:update':
                return { ...prev, health: event.payload };
              case 'project:index':
                return { ...prev, projectIndex: event.payload };
              case 'config:update':
                return { ...prev, config: event.payload };
              default:
                return prev;
            }
          });
          if (event.type === 'chat:message') {
            setChatByBot((prev) => {
              const existing = prev[event.payload.botId] ?? [];
              if (existing.some((m) => m.id === event.payload.id)) return prev;
              return { ...prev, [event.payload.botId]: [...existing.slice(-159), event.payload] };
            });
            if (event.payload.usage) {
              const u = event.payload.usage;
              setSnapshot((prev) =>
                prev
                  ? {
                      ...prev,
                      usage: {
                        ...prev.usage,
                        totalCostUsd: prev.usage.totalCostUsd + u.costUsd,
                        totalInputTokens: prev.usage.totalInputTokens + u.inputTokens,
                        totalOutputTokens: prev.usage.totalOutputTokens + u.outputTokens,
                      },
                    }
                  : prev,
              );
            }
          }
        }, setWsConnected);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => cleanup();
  }, []);

  useEffect(() => {
    if (!snapshot) return;
    void studioApi.getChat(selectedBotId).then(({ messages }) => {
      setChatByBot((prev) => ({ ...prev, [selectedBotId]: messages }));
    });
  }, [selectedBotId, Boolean(snapshot)]);

  if (error) {
    return (
      <div style={{ padding: 28, fontFamily: 'var(--font-mono)', color: '#fda4af' }}>
        <h2>Failed to connect to Unreal Studio Orchestrator</h2>
        <p>{error}</p>
        <p className="muted">Expected server at {getServerUrl()}</p>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100vh', color: 'var(--text-1)' }}>
        Startuji Unreal Studio Orchestrator…
      </div>
    );
  }

  const selectedBot = snapshot.bots.find((b) => b.id === selectedBotId) ?? snapshot.bots[0];
  const projectName = snapshot.projectIndex?.uprojectFile?.split(/[\\/]/).pop()?.replace(/\.uproject$/i, '') ?? null;

  const changeProvider = (mode: ProviderMode) => {
    void studioApi.updateConfig({ activeProvider: mode });
  };

  const runBotMessage = (botId: string, fullText: string) => {
    setSendingByBot((prev) => ({ ...prev, [botId]: true }));
    void studioApi
      .sendChat(botId, fullText)
      .catch(() => {})
      .finally(() => {
        setSendingByBot((prev) => ({ ...prev, [botId]: false }));
        setQueuedByBot((prev) => {
          const queue = prev[botId] ?? [];
          if (queue.length === 0) return prev;
          const [next, ...rest] = queue;
          window.setTimeout(() => runBotMessage(botId, next), 60);
          return { ...prev, [botId]: rest };
        });
      });
  };

  return (
    <div className="studio-shell">
      <TitleBar
        wsConnected={wsConnected}
        health={snapshot.health}
        compileGate={snapshot.compileGate}
        projectName={projectName}
        activeProvider={snapshot.config.activeProvider}
        usage={snapshot.usage}
        onChangeProvider={changeProvider}
        onRefreshHealth={() => void studioApi.health()}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="workspace">
        <BotRoster
          bots={snapshot.bots}
          locks={snapshot.locks}
          selectedBotId={selectedBotId}
          onSelect={setSelectedBotId}
        />

        <ChatPane
          bot={selectedBot}
          messages={chatByBot[selectedBotId] ?? []}
          catalog={catalog}
          activeProvider={snapshot.config.activeProvider}
          onlyFree={snapshot.config.onlyFreeModels}
          reasoningEffort={snapshot.config.modelReasoningEffort ?? 'medium'}
          sending={Boolean(sendingByBot[selectedBotId])}
          queue={queuedByBot[selectedBotId] ?? []}
          onRemoveQueued={(idx) =>
            setQueuedByBot((prev) => ({
              ...prev,
              [selectedBotId]: (prev[selectedBotId] ?? []).filter((_, i) => i !== idx),
            }))
          }
          onClearQueue={() => setQueuedByBot((prev) => ({ ...prev, [selectedBotId]: [] }))}
          onAbort={() => {
            void studioApi.abortChat(selectedBotId).finally(() => {
              setSendingByBot((prev) => ({ ...prev, [selectedBotId]: false }));
            });
          }}
          attachments={attachments}
          onRemoveAttachment={(id) => setAttachments((prev) => prev.filter((a) => a.id !== id))}
          onCaptureScreenshot={() => {
            void studioApi.ueScreenshot().then((r) => {
              if (r.ok) {
                setAttachments((prev) => [
                  ...prev,
                  {
                    id: `shot-${Date.now()}`,
                    kind: 'screenshot',
                    label: 'UE 5.9 Screenshot',
                    value: r.message || 'UE 5.9 viewport screenshot',
                    preview: r.preview,
                  },
                ]);
              }
            }).catch(() => {});
          }}
          onSend={(text) => {
            const ctxBlock =
              attachments.length > 0
                ? `\n\n[ATTACHED CONTEXT]\n${attachments
                    .map((a) => (a.kind === 'asset' ? `- 3D Asset: ${a.value}` : `- Viewport Screenshot: ${a.label}`))
                    .join('\n')}`
                : '';
            setAttachments([]);
            const fullText = `${text}${ctxBlock}`;
            if (sendingByBot[selectedBotId] || selectedBot?.state === 'working') {
              setQueuedByBot((prev) => ({
                ...prev,
                [selectedBotId]: [...(prev[selectedBotId] ?? []), fullText],
              }));
              return;
            }
            runBotMessage(selectedBotId, fullText);
          }}
          onClear={() => {
            void studioApi.clearChat(selectedBotId).then(() => {
              setChatByBot((prev) => ({ ...prev, [selectedBotId]: [] }));
            });
          }}
          onChangeModel={(model) => void studioApi.updateBot(selectedBotId, { model })}
          onChangeMode={(mode) => void studioApi.updateBot(selectedBotId, { permissionMode: mode })}
          onToggleOnlyFree={(val) => void studioApi.updateConfig({ onlyFreeModels: val })}
          onChangeReasoningEffort={(effort) => void studioApi.updateConfig({ modelReasoningEffort: effort })}
          onChangeProvider={changeProvider}
        />

        <StudioBoard
          bots={snapshot.bots}
          boardMessages={snapshot.studioMessages}
          locks={snapshot.locks}
          compileGate={snapshot.compileGate}
          tasks={snapshot.tasks}
          mcpLogs={snapshot.mcpLogs}
          projectIndex={snapshot.projectIndex}
          onPostBoard={(content) => void studioApi.postBoard(content, 'user')}
          onCreateTask={(title, assignee) => void studioApi.createTask({ title, assignee })}
          onUpdateTaskStatus={(taskId, status: StudioTask['status']) => void studioApi.updateTask(taskId, { status })}
          onReleaseLocks={(owner) => void studioApi.releaseLocks(owner)}
          onRequestCompile={(botId, reason) => void studioApi.requestCompile(botId, reason).catch(() => {})}
          onFinishCompile={(success) => void studioApi.finishCompile(snapshot.compileGate.requestedBy || 'cpp-dev', success)}
          onMarkReady={(botId) => void studioApi.markReady(botId)}
          onScanProject={() => void studioApi.scanProject()}
          onAttachAssetToChat={(label, fullPath) =>
            setAttachments((prev) =>
              prev.some((a) => a.value === fullPath)
                ? prev
                : [...prev, { id: `asset-${Date.now()}`, kind: 'asset', label, value: fullPath }],
            )
          }
          onAttachScreenshotToChat={(label, value, preview) =>
            setAttachments((prev) => [...prev, { id: `shot-${Date.now()}`, kind: 'screenshot', label, value, preview }])
          }
          onDispatchTerrainToLevelBot={(prompt) => {
            const targetBot = prompt.startsWith('[SOUND_DESIGNER_REPORT]') ? 'sound-designer' : 'level-env';
            const cleanPrompt = prompt.replace(/^\[SOUND_DESIGNER_REPORT\]\n/, '');
            setSelectedBotId(targetBot);
            if (sendingByBot[targetBot]) {
              setQueuedByBot((prev) => ({ ...prev, [targetBot]: [...(prev[targetBot] ?? []), cleanPrompt] }));
            } else {
              runBotMessage(targetBot, cleanPrompt);
            }
          }}
        />
      </div>

      {paletteOpen && (
        <CommandPalette
          bots={snapshot.bots}
          onlyFree={snapshot.config.onlyFreeModels}
          onSelectBot={setSelectedBotId}
          onChangeProvider={changeProvider}
          onToggleOnlyFree={(val) => void studioApi.updateConfig({ onlyFreeModels: val })}
          onOpenSettings={() => setSettingsOpen(true)}
          onSyncGlobal={() => void studioApi.syncGlobalOpenCode()}
          onScanProject={() => void studioApi.scanProject()}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          config={snapshot.config}
          health={snapshot.health}
          orchestratorUrl={getServerUrl()}
          onSave={async (patch) => {
            await studioApi.updateConfig(patch);
            const mod = await studioApi.fetchModels();
            setCatalog(mod.catalog ?? []);
          }}
          onStartOpenCode={async () => {
            try {
              const res = await studioApi.startOpenCode();
              const mod = await studioApi.fetchModels();
              setCatalog(mod.catalog ?? []);
              return res.message;
            } catch (e) {
              return e instanceof Error ? e.message : String(e);
            }
          }}
          onSyncGlobalOpenCode={async () => {
            try {
              const res = await studioApi.syncGlobalOpenCode();
              return res.ok ? `Syncnuto do: ${res.path}` : `Chyba: ${res.error}`;
            } catch (e) {
              return e instanceof Error ? e.message : String(e);
            }
          }}
          onExportOpenCode={async (targetDir) => {
            try {
              const res = await studioApi.exportOpenCodeConfig(targetDir);
              return res.ok ? `Exportováno do: ${res.path}` : `Chyba: ${res.error}`;
            } catch (e) {
              return e instanceof Error ? e.message : String(e);
            }
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
