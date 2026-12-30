import { useEffect, useState } from 'react';
import { Box, Brain, Camera, CheckCircle2, Download, ExternalLink, FolderOpen, FolderSearch, Hammer, Lock, MessageSquare, Mountain, PersonStanding, Pin, Play, Plus, RefreshCw, RotateCcw, Save, ShieldCheck, Square, Sparkles, Terminal, Trash2, Unlock } from 'lucide-react';
import { getServerUrl, studioApi } from '../api';
import { ModelViewer3D } from './ModelViewer3D';
import type {
  BotProfile,
  CompileGateStatus,
  McpCallLog,
  ProjectIndex,
  ResourceLock,
  StudioMessage,
  StudioTask,
} from '../types';

type Tab = 'board' | 'locks' | 'tasks' | 'memory' | 'assets' | 'kimodo' | 'genai' | 'mcp' | 'project';

interface StudioBoardProps {
  bots: BotProfile[];
  boardMessages: StudioMessage[];
  locks: ResourceLock[];
  compileGate: CompileGateStatus;
  tasks: StudioTask[];
  mcpLogs: McpCallLog[];
  projectIndex: ProjectIndex | null;
  onPostBoard: (content: string) => void;
  onCreateTask: (title: string, assignee: string | null) => void;
  onUpdateTaskStatus: (taskId: string, status: StudioTask['status']) => void;
  onReleaseLocks: (ownerBotId: string) => void;
  onRequestCompile: (botId: string, reason: string) => void;
  onFinishCompile: (success: boolean) => void;
  onMarkReady: (botId: string) => void;
  onScanProject: () => void;
  onAttachAssetToChat: (label: string, fullPath: string) => void;
  onAttachScreenshotToChat: (label: string, value: string, preview?: string) => void;
  onDispatchTerrainToLevelBot: (prompt: string) => void;
}

export function StudioBoard({
  bots,
  boardMessages,
  locks,
  compileGate,
  tasks,
  mcpLogs,
  projectIndex,
  onPostBoard,
  onCreateTask,
  onUpdateTaskStatus,
  onReleaseLocks,
  onRequestCompile,
  onFinishCompile,
  onMarkReady,
  onScanProject,
  onAttachAssetToChat,
  onAttachScreenshotToChat,
  onDispatchTerrainToLevelBot,
}: StudioBoardProps) {
  const [tab, setTab] = useState<Tab>('board');
  const [boardDraft, setBoardDraft] = useState('');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskAssignee, setTaskAssignee] = useState('cpp-dev');
  const [memories, setMemories] = useState<Array<{ id: string; scope: string; category: string; title: string; content: string; tags: string[]; authorBotId: string; pinned: boolean; updatedAt: number }>>([]);
  const [memQuery, setMemQuery] = useState('');
  const [memTitle, setMemTitle] = useState('');
  const [memContent, setMemContent] = useState('');
  const [memCategory, setMemCategory] = useState('decision');
  const [memPinned, setMemPinned] = useState(true);
  const [compileReason, setCompileReason] = useState('LiveCoding compile');

  const refreshMemories = (q?: string) => {
    void studioApi.memoryList(q).then((r) => setMemories(r.entries ?? [])).catch(() => {});
  };

  useEffect(() => {
    if (tab === 'memory') refreshMemories(memQuery);
  }, [tab]);
  const [kmPrompt, setKmPrompt] = useState('');
  const [kmFrames, setKmFrames] = useState(120);
  const [kmSteps, setKmSteps] = useState(100);
  const [kmModel, setKmModel] = useState('soma-rp-v1.1');
  const [kmQuant, setKmQuant] = useState('q8_0');
  const [kmModels, setKmModels] = useState<Array<{ id: string; label: string; available: boolean }>>([]);
  const [kmQuants, setKmQuants] = useState<Array<{ id: string; label: string; available: boolean }>>([]);
  const [kmAnims, setKmAnims] = useState<Array<{ id: string; prompt: string; frames: number; status: string; model: string; error?: string }>>([]);
  const [kmStatus, setKmStatus] = useState<string | null>(null);
  const [genMode, setGenMode] = useState<'image' | '3d' | 'sfx' | 'tts' | 'freesound'>('3d');
  const [genPrompt, setGenPrompt] = useState('');
  const [genModel, setGenModel] = useState('flux.1-schnell');
  const [genDuration, setGenDuration] = useState(2.5);
  const [genBusy, setGenBusy] = useState(false);
  const [genResult, setGenResult] = useState<{ text: string; preview?: string } | null>(null);
  const [fsHits, setFsHits] = useState<Array<{ id: number; name: string; duration: number; license: string; username: string; previewUrl: string; pageUrl: string }>>([]);
  const [ueProjects, setUeProjects] = useState<Array<{ name: string; dir: string; uproject: string }>>([]);
  const [selectedProjDir, setSelectedProjDir] = useState('');
  const [ueActionMsg, setUeActionMsg] = useState<string | null>(null);
  const [ueShotPreview, setUeShotPreview] = useState<string | null>(null);
  const pieActive = locks.some((l) => l.scope === 'pie');

  // 3D Asset Library, Sound Bank & Terrain Builder state
  const [assetSubTab, setAssetSubTab] = useState<'3d' | 'audio' | 'map'>('3d');
  const [assetList, setAssetList] = useState<Array<{ name: string; ext: string; fullPath: string; relPath: string; source: string; sizeBytes: number; previewable3d: boolean }>>([]);
  const [audioList, setAudioList] = useState<Array<{ name: string; ext: string; fullPath: string; relPath: string; source: string; category: 'voice' | 'sfx' | 'other'; sizeBytes: number }>>([]);
  const [assetFilter, setAssetFilter] = useState('');
  const [audioFilter, setAudioFilter] = useState('');
  const [audioReport, setAudioReport] = useState<{
    filePath: string;
    durationSec: number;
    overallRmsDb: number;
    peakDb: number;
    clippedSamples: number;
    silenceThresholdDb: number;
    silenceSegments: Array<{ startSec: number; endSec: number; durationSec: number }>;
    totalSilenceSec: number;
    silenceRatio: number;
    timelineDb: number[];
    summaryCz: string;
    recommendations: string[];
  } | null>(null);
  const [audioAnalyzeMsg, setAudioAnalyzeMsg] = useState<string | null>(null);
  const [selectedAsset, setSelectedAsset] = useState<{ name: string; fullPath: string; previewable3d: boolean } | null>(null);
  const [terrainBiome, setTerrainBiome] = useState('Tropická džungle / Vietnam');
  const [terrainSize, setTerrainSize] = useState('1024m x 1024m');
  const [terrainLighting, setTerrainLighting] = useState('Zlatá hodinka / mlha');
  const [terrainNotes, setTerrainNotes] = useState('');

  const loadAssets = () => {
    void studioApi.listAssets().then((r) => setAssetList(r.assets)).catch(() => {});
  };

  const loadAudio = () => {
    void studioApi.listAudio().then((r) => setAudioList(r.sounds)).catch(() => {});
  };

  useEffect(() => {
    if (tab === 'assets') {
      loadAssets();
      loadAudio();
    }
  }, [tab, projectIndex?.projectPath]);

  useEffect(() => {
    if (tab === 'project') {
      void studioApi.ueProjects().then((r) => {
        setUeProjects(r.projects);
        if (!selectedProjDir && r.projects.length > 0) {
          setSelectedProjDir(projectIndex?.projectPath || r.projects[0].dir);
        }
      }).catch(() => {});
    }
  }, [tab, projectIndex?.projectPath]);

  const loadKimodo = () => {
    void studioApi
      .kimodoList()
      .then((res) => {
        setKmModels(res.models);
        setKmQuants(res.quantizations);
        setKmAnims(res.animations);
        setKmStatus(null);
        const firstAvail = res.models.find((m) => m.available);
        if (firstAvail && !res.models.some((m) => m.id === kmModel && m.available)) {
          setKmModel(firstAvail.id);
        }
      })
      .catch((e) => setKmStatus(`Kimodo offline: ${e instanceof Error ? e.message : String(e)}`));
  };

  useEffect(() => {
    if (tab === 'kimodo') {
      loadKimodo();
    }
  }, [tab]);

  const botMap = new Map(bots.map((b) => [b.id, b]));

  return (
    <aside className="pane pane-right">
      <div className="tab-bar">
        <button className={`tab-btn ${tab === 'board' ? 'active' : ''}`} onClick={() => setTab('board')} title="Sdílená týmová tabule (Grok Bot styl): zprávy, @mentions a auto-handoff mezi boty">
          <MessageSquare size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
          Board
        </button>
        <button className={`tab-btn ${tab === 'locks' ? 'active' : ''}`} onClick={() => setTab('locks')} title="Zámky na UE assety, Blender scénu, Kimodo GPU a Pre-Compile Gate před kompilací">
          <ShieldCheck size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
          Locks ({locks.length})
        </button>
        <button className={`tab-btn ${tab === 'tasks' ? 'active' : ''}`} onClick={() => setTab('tasks')} title="Přehled úkolů přiřazených jednotlivým botům">
          <CheckCircle2 size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
          Tasks ({tasks.length})
        </button>
        <button className={`tab-btn ${tab === 'memory' ? 'active' : ''}`} onClick={() => setTab('memory')} title="Sdílená dlouhodobá paměť celého studia (přežije restart i změnu modelu)">
          <Brain size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
          Memory
        </button>
        <button className={`tab-btn ${tab === 'assets' ? 'active' : ''}`} onClick={() => setTab('assets')} title="3D prohlížeč modelů v projektu (GLB/GLTF/FBX/OBJ) + Terrain & Map Builder pro @level-env">
          <Box size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
          3D & Mapa
        </button>
        <button className={`tab-btn ${tab === 'kimodo' ? 'active' : ''}`} onClick={() => setTab('kimodo')} title="Generování 3D animací (30 FPS GLB) přes lokální Kimodo server na :8094">
          <PersonStanding size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
          Kimodo
        </button>
        <button className={`tab-btn ${tab === 'genai' ? 'active' : ''}`} onClick={() => setTab('genai')} title="3D (TRELLIS), 2D (FLUX/SD3), Audio SFX & NPC hlasy (ElevenLabs / Freesound) a OpenArt MCP">
          <Sparkles size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
          GenAI
        </button>
        <button className={`tab-btn ${tab === 'mcp' ? 'active' : ''}`} onClick={() => setTab('mcp')} title="Živý log všech MCP volání přes Guard Proxy a Studio Bus">
          <Terminal size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
          MCP Log
        </button>
        <button className={`tab-btn ${tab === 'project' ? 'active' : ''}`} onClick={() => setTab('project')} title="Rychlé akce (Launch UE 5.9, Blender, Kimodo), Fab/Sketchfab info a index projektu">
          <FolderSearch size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
          UE Project
        </button>
      </div>

      {/* MEMORY TAB (Persistent Shared + Per-Bot Studio Memory) */}
      {tab === 'memory' && (
        <div className="scroll">
          <div className="card">
            <div className="row-between" style={{ marginBottom: 6 }}>
              <span className="pane-title">Sdílená paměť studia</span>
              <button className="row" onClick={() => refreshMemories(memQuery)} style={{ fontSize: 10.5, padding: '2px 6px' }}>
                <RefreshCw size={11} /> Obnovit
              </button>
            </div>
            <div className="row" style={{ gap: 5, marginBottom: 6 }}>
              <input
                style={{ flex: 1, fontSize: 11 }}
                placeholder="Hledat v paměti…"
                value={memQuery}
                onChange={(e) => {
                  setMemQuery(e.target.value);
                  refreshMemories(e.target.value);
                }}
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <input
                style={{ fontSize: 11 }}
                placeholder="Nadpis (např. Konvence pro C++ názvy)"
                value={memTitle}
                onChange={(e) => setMemTitle(e.target.value)}
              />
              <textarea
                rows={2}
                style={{ fontSize: 11, resize: 'vertical' }}
                placeholder="Co si mají všichni boti trvale pamatovat…"
                value={memContent}
                onChange={(e) => setMemContent(e.target.value)}
              />
              <div className="row" style={{ gap: 6 }}>
                <select value={memCategory} onChange={(e) => setMemCategory(e.target.value)} style={{ fontSize: 11 }}>
                  <option value="decision">decision</option>
                  <option value="architecture">architecture</option>
                  <option value="convention">convention</option>
                  <option value="bugfix">bugfix</option>
                  <option value="asset">asset</option>
                  <option value="preference">preference</option>
                  <option value="lesson">lesson</option>
                </select>
                <label className="row muted" style={{ fontSize: 11, gap: 4 }}>
                  <input type="checkbox" checked={memPinned} onChange={(e) => setMemPinned(e.target.checked)} />
                  Připnout
                </label>
                <button
                  className="primary row"
                  style={{ marginLeft: 'auto', fontSize: 11 }}
                  disabled={!memTitle.trim() || !memContent.trim()}
                  onClick={() => {
                    void studioApi
                      .memorySave({
                        title: memTitle.trim(),
                        content: memContent.trim(),
                        scope: 'studio',
                        category: memCategory,
                        pinned: memPinned,
                      })
                      .then(() => {
                        setMemTitle('');
                        setMemContent('');
                        refreshMemories(memQuery);
                      });
                  }}
                >
                  <Plus size={12} /> Uložit
                </button>
              </div>
            </div>
          </div>

          {memories.length === 0 ? (
            <div className="card muted" style={{ fontSize: 11 }}>
              Zatím žádné uložené vzpomínky. Boti si sem ukládají rozhodnutí přes <code>memory_save</code>, nebo můžeš přidat pravidlo ručně výše.
            </div>
          ) : (
            memories.map((m) => (
              <div key={m.id} className="card" style={{ borderColor: m.pinned ? 'rgba(56, 189, 248, 0.4)' : undefined }}>
                <div className="row-between" style={{ gap: 6 }}>
                  <div className="row" style={{ gap: 5, minWidth: 0 }}>
                    {m.pinned && <Pin size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />}
                    <strong style={{ fontSize: 11.5 }}>{m.title}</strong>
                  </div>
                  <div className="row" style={{ gap: 4, flexShrink: 0 }}>
                    <button
                      title={m.pinned ? 'Odepnout' : 'Připnout'}
                      style={{ padding: '2px 5px', fontSize: 10 }}
                      onClick={() =>
                        void studioApi
                          .memorySave({
                            title: m.title,
                            content: m.content,
                            scope: m.scope,
                            category: m.category,
                            tags: m.tags,
                            pinned: !m.pinned,
                          })
                          .then(() => refreshMemories(memQuery))
                      }
                    >
                      <Pin size={10} />
                    </button>
                    <button
                      title="Smazat vzpomínku"
                      style={{ padding: '2px 5px', fontSize: 10 }}
                      onClick={() => void studioApi.memoryDelete(m.id).then(() => refreshMemories(memQuery))}
                    >
                      <Trash2 size={10} />
                    </button>
                  </div>
                </div>
                <div style={{ fontSize: 11, marginTop: 4, whiteSpace: 'pre-wrap' }}>{m.content}</div>
                <div className="muted mono" style={{ fontSize: 10, marginTop: 4 }}>
                  {m.id} · {m.scope} · {m.category} · by @{m.authorBotId}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* BOARD TAB (Grok Bot style team feed) */}
      {tab === 'board' && (
        <>
          <div className="scroll">
            {boardMessages.map((m) => {
              const sender = botMap.get(m.from);
              return (
                <div key={m.id} className={`card ${m.channel === 'compile' ? 'compile' : ''}`}>
                  <div className="row-between" style={{ marginBottom: 3, fontSize: 11 }}>
                    <strong style={{ color: sender?.color ?? (m.from === 'system' ? '#fbbf24' : '#38bdf8') }}>
                      {sender ? `${sender.avatarEmoji} @${sender.id}` : m.from === 'user' ? '👤 @user' : '⚡ system'}
                    </strong>
                    <span className="muted">{new Date(m.createdAt).toLocaleTimeString('cs-CZ')}</span>
                  </div>
                  <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12 }}>{m.content}</div>
                  {m.mentions.length > 0 && (
                    <div className="row" style={{ marginTop: 5, gap: 4, flexWrap: 'wrap' }}>
                      {m.mentions.map((tag) => (
                        <span key={tag} className="pill mono" style={{ fontSize: 10, padding: '1px 6px' }}>
                          @{tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div style={{ padding: 8, borderTop: '1px solid var(--border)', display: 'flex', gap: 6 }}>
            <input
              style={{ flex: 1 }}
              value={boardDraft}
              placeholder="Zpráva na tabuli (@cpp-dev, @all…)"
              onChange={(e) => setBoardDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && boardDraft.trim()) {
                  onPostBoard(boardDraft.trim());
                  setBoardDraft('');
                }
              }}
            />
            <button
              className="primary"
              onClick={() => {
                if (boardDraft.trim()) {
                  onPostBoard(boardDraft.trim());
                  setBoardDraft('');
                }
              }}
            >
              Post
            </button>
          </div>
        </>
      )}

      {/* LOCKS & PRE-COMPILE GATE TAB */}
      {tab === 'locks' && (
        <div className="scroll">
          <div className={`card ${compileGate.phase === 'compiling' ? 'blocked' : compileGate.phase === 'waiting-bots' ? 'compile' : ''}`}>
            <div className="row-between" style={{ marginBottom: 6 }}>
              <strong>Pre-Compile Gate</strong>
              <span className="state-badge">{compileGate.phase}</span>
            </div>
            {compileGate.requestedBy && (
              <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>
                Žádal: <span className="mono">@{compileGate.requestedBy}</span> — {compileGate.reason}
              </div>
            )}
            {compileGate.waitingForBots.length > 0 && (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 11, color: '#fcd34d', marginBottom: 4 }}>
                  Čeká se na: {compileGate.waitingForBots.map((b) => `@${b}`).join(', ')}
                </div>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  {compileGate.waitingForBots.map((b) => (
                    <button key={b} className="warn" onClick={() => onMarkReady(b)}>
                      Mark @{b} Ready
                    </button>
                  ))}
                </div>
              </div>
            )}
            {compileGate.lastError && (
              <div style={{ color: '#fda4af', fontSize: 11.5, marginBottom: 6 }}>{compileGate.lastError}</div>
            )}
            <div className="row" style={{ marginTop: 6 }}>
              <input
                style={{ flex: 1 }}
                value={compileReason}
                onChange={(e) => setCompileReason(e.target.value)}
                placeholder="Důvod kompilace"
              />
              {compileGate.phase !== 'compiling' ? (
                <button className="warn" onClick={() => onRequestCompile('cpp-dev', compileReason)}>
                  Request
                </button>
              ) : (
                <>
                  <button className="primary" onClick={() => onFinishCompile(true)}>
                    OK
                  </button>
                  <button className="danger" onClick={() => onFinishCompile(false)}>
                    Fail
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="pane-title" style={{ margin: '10px 0 6px' }}>
            Aktivní zámky ({locks.length})
          </div>
          {locks.length === 0 ? (
            <div className="card muted">Žádné aktivní zámky. Read-only nástroje běží paralelně.</div>
          ) : (
            locks.map((l) => (
              <div key={l.id} className="card">
                <div className="row-between">
                  <span className="row mono" style={{ fontSize: 11.5, color: '#fcd34d' }}>
                    <Lock size={12} />
                    {l.scope}:{l.resource}
                  </span>
                  <button onClick={() => onReleaseLocks(l.ownerBotId)} title="Force unlock">
                    <Unlock size={12} />
                  </button>
                </div>
                <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                  Drží <span className="mono">@{l.ownerBotId}</span> — {l.reason}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TASKS TAB */}
      {tab === 'tasks' && (
        <>
          <div style={{ padding: 8, borderBottom: '1px solid var(--border)', display: 'flex', gap: 6 }}>
            <input
              style={{ flex: 1 }}
              value={taskTitle}
              placeholder="Nový úkol..."
              onChange={(e) => setTaskTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && taskTitle.trim()) {
                  onCreateTask(taskTitle.trim(), taskAssignee);
                  setTaskTitle('');
                }
              }}
            />
            <select value={taskAssignee} onChange={(e) => setTaskAssignee(e.target.value)}>
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  @{b.id}
                </option>
              ))}
            </select>
            <button
              className="primary"
              onClick={() => {
                if (taskTitle.trim()) {
                  onCreateTask(taskTitle.trim(), taskAssignee);
                  setTaskTitle('');
                }
              }}
            >
              <Plus size={14} />
            </button>
          </div>
          <div className="scroll">
            {tasks.length === 0 ? (
              <div className="card muted">Zatím žádné úkoly. Vytvoř úkol nahoře nebo nech @director rozplánovat práci.</div>
            ) : (
              tasks.map((t) => (
                <div key={t.id} className="card">
                  <div className="row-between" style={{ marginBottom: 4 }}>
                    <span className="mono muted" style={{ fontSize: 10.5 }}>
                      {t.id} {t.assignee ? `· @${t.assignee}` : ''}
                    </span>
                    <select
                      value={t.status}
                      onChange={(e) => onUpdateTaskStatus(t.id, e.target.value as StudioTask['status'])}
                      style={{ padding: '2px 5px', fontSize: 11 }}
                    >
                      <option value="backlog">backlog</option>
                      <option value="in_progress">in_progress</option>
                      <option value="blocked">blocked</option>
                      <option value="review">review</option>
                      <option value="done">done</option>
                    </select>
                  </div>
                  <div style={{ fontWeight: 600 }}>{t.title}</div>
                  {t.description && <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>{t.description}</div>}
                </div>
              ))
            )}
          </div>
        </>
      )}

      {/* 3D ASSET LIBRARY, SOUND BANK & TERRAIN / MAP BUILDER */}
      {tab === 'assets' && (
        <div className="scroll">
          <div className="row-between" style={{ marginBottom: 8 }}>
            <div className="segmented">
              <button className={assetSubTab === '3d' ? 'active' : ''} onClick={() => setAssetSubTab('3d')}>
                3D ({assetList.length})
              </button>
              <button className={assetSubTab === 'audio' ? 'active free' : ''} onClick={() => setAssetSubTab('audio')}>
                Zvuky ({audioList.length})
              </button>
              <button className={assetSubTab === 'map' ? 'active' : ''} onClick={() => setAssetSubTab('map')}>
                Mapa
              </button>
            </div>
            <button
              onClick={() => {
                loadAssets();
                loadAudio();
              }}
              title="Znovu naskenuje 3D modely i zvukovou banku projektu"
            >
              <RefreshCw size={12} />
            </button>
          </div>

          {assetSubTab === '3d' && (
            <>
              {selectedAsset?.previewable3d && (
                <ModelViewer3D
                  url={`${getServerUrl()}/api/assets/file?path=${encodeURIComponent(selectedAsset.fullPath)}`}
                  name={selectedAsset.name}
                />
              )}

              {selectedAsset && (
                <div className="card row-between" style={{ gap: 6 }}>
                  <span className="mono" style={{ fontSize: 10.5, wordBreak: 'break-all', flex: 1 }}>
                    {selectedAsset.name}
                  </span>
                  <button
                    className="primary"
                    style={{ fontSize: 11, whiteSpace: 'nowrap' }}
                    title="Připojí přesnou cestu k tomuto modelu do aktuálního chatu jako kontext pro bota"
                    onClick={() => onAttachAssetToChat(selectedAsset.name, selectedAsset.fullPath)}
                  >
                    @ Do chatu
                  </button>
                </div>
              )}

              <input
                style={{ width: '100%', marginBottom: 7 }}
                value={assetFilter}
                onChange={(e) => setAssetFilter(e.target.value)}
                placeholder="Filtrovat modely (např. glb, fbx, hero…)"
              />

              <div>
                {assetList
                  .filter((a) => !assetFilter.trim() || `${a.name} ${a.relPath}`.toLowerCase().includes(assetFilter.trim().toLowerCase()))
                  .slice(0, 80)
                  .map((a) => (
                    <div
                      key={a.fullPath}
                      className="card"
                      style={{
                        padding: '6px 8px',
                        marginBottom: 4,
                        cursor: 'pointer',
                        borderColor: selectedAsset?.fullPath === a.fullPath ? 'var(--accent)' : undefined,
                      }}
                      onClick={() => setSelectedAsset({ name: a.name, fullPath: a.fullPath, previewable3d: a.previewable3d })}
                      title={a.fullPath}
                    >
                      <div className="row-between" style={{ fontSize: 11 }}>
                        <strong className="mono" style={{ color: a.previewable3d ? '#38bdf8' : 'var(--text-0)' }}>
                          {a.previewable3d ? '🧊 ' : '📦 '}
                          {a.name}
                        </strong>
                        <span className="muted mono" style={{ fontSize: 10 }}>
                          {a.previewable3d ? '3D LIVE' : a.ext} · {Math.max(1, Math.round(a.sizeBytes / 1024))}KB
                        </span>
                      </div>
                      <div className="muted mono" style={{ fontSize: 10 }}>{a.relPath}</div>
                    </div>
                  ))}
                {assetList.length === 0 && (
                  <div className="card muted" style={{ fontSize: 11 }}>
                    Žádné modely nenalezeny. Vyber UE 5.9 projekt v záložce <code>UE Project</code> nebo vygeneruj 3D model přes <code>GenAI → TRELLIS</code> / <code>Kimodo</code>.
                  </div>
                )}
              </div>
            </>
          )}

          {assetSubTab === 'audio' && (
            <>
              <div className="card" style={{ marginBottom: 8 }}>
                <div className="pane-title" style={{ marginBottom: 4 }}>Analýza zvuku celé mise (@sound-designer)</div>
                <div className="muted" style={{ fontSize: 10.5, marginBottom: 6 }}>
                  Klikni <strong>Analyzovat</strong> u libovolného <code>.wav</code> záznamu mise. Najdu dlouhé ticho, hlasitost, clipping i špičky a pošlu návrh celé zvukové scény přímo <code>@sound-designer</code>ovi.
                </div>
                {audioAnalyzeMsg && (
                  <div className="mono muted" style={{ fontSize: 10.5, marginBottom: 6 }}>{audioAnalyzeMsg}</div>
                )}
                {audioReport && (
                  <div>
                    <div className="mono" style={{ fontSize: 10.5, marginBottom: 6, color: '#f9a8d4' }}>
                      {audioReport.summaryCz}
                    </div>
                    <div
                      title="Modré = aktivní zvuk | Červené = nepříjemné ticho pod prahem"
                      style={{
                        display: 'flex',
                        alignItems: 'flex-end',
                        gap: 1,
                        height: 46,
                        padding: 4,
                        borderRadius: 6,
                        background: 'var(--bg-0)',
                        border: '1px solid var(--border)',
                        marginBottom: 6,
                      }}
                    >
                      {audioReport.timelineDb.map((db, idx) => {
                        const pct = Math.max(8, Math.min(100, ((db + 72) / 72) * 100));
                        const isSilent = db <= audioReport.silenceThresholdDb;
                        return (
                          <div
                            key={idx}
                            title={`${db.toFixed(1)} dBFS`}
                            style={{
                              flex: 1,
                              height: `${pct}%`,
                              background: isSilent ? '#f43f5e' : '#38bdf8',
                              opacity: isSilent ? 0.85 : 0.9,
                              borderRadius: 1,
                            }}
                          />
                        );
                      })}
                    </div>
                    {audioReport.silenceSegments.length > 0 && (
                      <div className="muted mono" style={{ fontSize: 10, marginBottom: 6 }}>
                        Ticho: {audioReport.silenceSegments.slice(0, 6).map((s) => `${s.startSec}s–${s.endSec}s (${s.durationSec}s)`).join(', ')}
                      </div>
                    )}
                    <button
                      className="primary"
                      style={{ width: '100%', fontSize: 11 }}
                      onClick={() => {
                        const msg =
                          `Analyzoval jsem průchod misí (${audioReport.filePath}):\n` +
                          `${audioReport.summaryCz}\n` +
                          `Hluché úseky: ${audioReport.silenceSegments.map((s) => `${s.startSec}s–${s.endSec}s (${s.durationSec}s)`).join(', ') || 'žádné'}\n` +
                          `Doporučení z analýzy:\n${audioReport.recommendations.map((r) => `• ${r}`).join('\n')}\n\n` +
                          `Navrhni kompletní zvukovou scénu (ambience, foley, combat, hudba, reverb) přesně pro tyto úseky a vypiš SFX, které máme vygenerovat přes ElevenLabs/Freesound.`;
                        onAttachAssetToChat(`Mission WAV: ${audioReport.filePath.split(/[\\/]/).pop()}`, audioReport.filePath);
                        onPostBoard(`@sound-designer [AUDIO REPORT] ${audioReport.summaryCz}`);
                        onDispatchTerrainToLevelBot(`[SOUND_DESIGNER_REPORT]\n${msg}`);
                      }}
                    >
                      Odeslat report → @sound-designer
                    </button>
                  </div>
                )}
              </div>

              <input
                style={{ width: '100%', marginBottom: 7 }}
                value={audioFilter}
                onChange={(e) => setAudioFilter(e.target.value)}
                placeholder="Filtrovat zvuky (wav, mp3, ogg, sfx, voice…)"
              />
              {audioList
                .filter((s) => !audioFilter.trim() || `${s.name} ${s.relPath} ${s.category}`.toLowerCase().includes(audioFilter.trim().toLowerCase()))
                .slice(0, 80)
                .map((s) => (
                  <div key={s.fullPath} className="card" style={{ padding: '7px 8px', marginBottom: 6 }} title={s.fullPath}>
                    <div className="row-between" style={{ marginBottom: 4, gap: 4 }}>
                      <span className="mono" style={{ fontSize: 11, fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {s.category === 'voice' ? '🗣️ ' : s.category === 'sfx' ? '🔊 ' : '🎵 '}
                        {s.name}
                      </span>
                      <div className="row" style={{ gap: 4 }}>
                        {s.ext === '.wav' && (
                          <button
                            style={{ padding: '2px 7px', fontSize: 10.5 }}
                            title="Analyzuje .wav záznam (hluché úseky, loudness, clipping)"
                            onClick={() => {
                              setAudioAnalyzeMsg(`Analyzuji ${s.name}…`);
                              void studioApi
                                .analyzeAudio({ filePath: s.fullPath })
                                .then((rep) => {
                                  setAudioReport(rep);
                                  setAudioAnalyzeMsg(null);
                                })
                                .catch((e) => setAudioAnalyzeMsg(`Chyba: ${e instanceof Error ? e.message : String(e)}`));
                            }}
                          >
                            Analyzovat
                          </button>
                        )}
                        <button
                          style={{ padding: '2px 7px', fontSize: 10.5 }}
                          title="Připojí cestu k tomuto zvuku do aktuálního chatu jako kontext pro bota"
                          onClick={() => onAttachAssetToChat(`Audio: ${s.name}`, s.fullPath)}
                        >
                          @ Do chatu
                        </button>
                      </div>
                    </div>
                    <audio
                      controls
                      preload="none"
                      src={`${getServerUrl()}/api/assets/file?path=${encodeURIComponent(s.fullPath)}`}
                      style={{ width: '100%', height: 30 }}
                    />
                    <div className="row-between muted mono" style={{ fontSize: 10, marginTop: 3 }}>
                      <span>{s.relPath}</span>
                      <span>{Math.max(1, Math.round(s.sizeBytes / 1024))}KB</span>
                    </div>
                  </div>
                ))}
              {audioList.length === 0 && (
                <div className="card muted" style={{ fontSize: 11 }}>
                  Zatím žádné <code>.wav / .mp3 / .ogg / .flac</code> soubory. Vygeneruj SFX / hlasy přes <code>GenAI → SFX / Voice / Freesound</code> nebo vyber UE projekt v <code>UE Project</code>.
                </div>
              )}
            </>
          )}

          {assetSubTab === 'map' && (
            <div className="card">
              <div className="row" style={{ gap: 6, marginBottom: 7 }}>
                <Mountain size={13} style={{ color: 'var(--ok)' }} />
                <span className="pane-title">Terrain & Map Builder (@level-env)</span>
              </div>
              <div className="field" style={{ marginBottom: 6 }}>
                <label>Biom / prostředí</label>
                <select value={terrainBiome} onChange={(e) => setTerrainBiome(e.target.value)}>
                  <option>Tropická džungle / Vietnam</option>
                  <option>Městská zástavba / ulice</option>
                  <option>Poušť & kaňony</option>
                  <option>Alpské hory & les</option>
                  <option>Podzemní bunker / dungeon</option>
                </select>
              </div>
              <div className="row" style={{ marginBottom: 6 }}>
                <select value={terrainSize} onChange={(e) => setTerrainSize(e.target.value)} style={{ flex: 1 }}>
                  <option>512m x 512m</option>
                  <option>1024m x 1024m</option>
                  <option>2048m x 2048m</option>
                </select>
                <select value={terrainLighting} onChange={(e) => setTerrainLighting(e.target.value)} style={{ flex: 1 }}>
                  <option>Zlatá hodinka / mlha</option>
                  <option>Polední ostré slunce</option>
                  <option>Noční déšť & měsíční svit</option>
                  <option>Zataženo / overcast</option>
                </select>
              </div>
              <textarea
                style={{ width: '100%', minHeight: 46, resize: 'vertical', marginBottom: 6 }}
                value={terrainNotes}
                onChange={(e) => setTerrainNotes(e.target.value)}
                placeholder="Detaily: řeka přes střed, vesnice na kopci, hustý PCG podrost…"
              />
              <button
                className="primary"
                style={{ width: '100%' }}
                title="Vytvoří strukturované zadání pro @level-env (UE 5.9 PCGToolset, GeometryToolset, Landscape & Lighting)"
                onClick={() => {
                  const prompt =
                    `Vytvoř plán a blockout nové mapy v UE 5.9:\n` +
                    `• Biom: ${terrainBiome}\n` +
                    `• Rozměr: ${terrainSize}\n` +
                    `• Osvětlení: ${terrainLighting}\n` +
                    `• Požadavky: ${terrainNotes.trim() || 'vyvážený layout, cesty, landmark, PCG vegetace a kolize'}\n` +
                    `Použij PCGToolset, GeometryToolset a EditorToolset (nejprve zkontroluj studio_status a zamkni level).`;
                  onDispatchTerrainToLevelBot(prompt);
                }}
              >
                Poslat zadání mapy → @level-env
              </button>
            </div>
          )}
        </div>
      )}

      {/* KIMODO LOCAL MOTION TAB */}
      {tab === 'kimodo' && (
        <div className="scroll">
          <div className="row-between" style={{ marginBottom: 8 }}>
            <span className="pane-title">Kimodo Text-to-Motion (:8094)</span>
            <button onClick={loadKimodo} title="Obnovit seznam">
              <RefreshCw size={12} />
            </button>
          </div>
          <div className="card">
            <textarea
              style={{ width: '100%', minHeight: 54, resize: 'vertical', marginBottom: 6 }}
              value={kmPrompt}
              placeholder="A character walks forward, stops, and waves..."
              onChange={(e) => setKmPrompt(e.target.value)}
            />
            <div className="row" style={{ marginBottom: 6, flexWrap: 'wrap' }}>
              <select value={kmModel} onChange={(e) => setKmModel(e.target.value)} style={{ flex: 1 }}>
                {(kmModels.length > 0 ? kmModels : [{ id: 'soma-rp-v1.1', label: 'SOMA RP v1.1', available: true }]).map((m) => (
                  <option key={m.id} value={m.id} disabled={!m.available}>
                    {m.label} {!m.available ? '(missing)' : ''}
                  </option>
                ))}
              </select>
              <select value={kmQuant} onChange={(e) => setKmQuant(e.target.value)} style={{ width: 90 }}>
                {(kmQuants.length > 0 ? kmQuants : [{ id: 'q8_0', label: 'Q8_0', available: true }]).map((q) => (
                  <option key={q.id} value={q.id} disabled={!q.available}>
                    {q.id}
                  </option>
                ))}
              </select>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="row" style={{ fontSize: 11 }}>
                <label className="muted">Frames</label>
                <input
                  type="number"
                  min={60}
                  max={150}
                  value={kmFrames}
                  onChange={(e) => setKmFrames(Number(e.target.value) || 120)}
                  style={{ width: 62 }}
                />
                <label className="muted">Steps</label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={kmSteps}
                  onChange={(e) => setKmSteps(Number(e.target.value) || 100)}
                  style={{ width: 62 }}
                />
              </div>
              <button
                className="primary"
                disabled={!kmPrompt.trim()}
                onClick={() => {
                  void studioApi
                    .kimodoGenerate({ prompt: kmPrompt, frames: kmFrames, steps: kmSteps, model: kmModel, textQuantization: kmQuant })
                    .then((res) => {
                      setKmStatus(`Zařazeno: ${res.id} (${res.status})`);
                      setKmPrompt('');
                      loadKimodo();
                    })
                    .catch((e) => setKmStatus(`Chyba: ${e instanceof Error ? e.message : String(e)}`));
                }}
              >
                Generate
              </button>
            </div>
          </div>
          {kmStatus && <div className="card compile mono" style={{ fontSize: 11 }}>{kmStatus}</div>}
          <div className="pane-title" style={{ margin: '10px 0 6px' }}>
            Animace ({kmAnims.length})
          </div>
          {kmAnims.length === 0 ? (
            <div className="card muted">Žádné animace (nebo Kimodo neběží na localhost:8094).</div>
          ) : (
            kmAnims.map((a) => (
              <div key={a.id} className="card">
                <div className="row-between">
                  <span className="mono" style={{ fontSize: 11 }}>
                    <strong>{a.id}</strong> · {a.model} · {a.frames}f
                  </span>
                  <span className={`state-badge ${a.status === 'ready' ? 'working' : a.status === 'failed' ? 'error' : 'waiting'}`}>
                    {a.status}
                  </span>
                </div>
                <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                  {a.prompt}
                </div>
                {a.error && <div style={{ color: '#fda4af', fontSize: 11, marginTop: 2 }}>{a.error}</div>}
                {a.status === 'ready' && (
                  <button
                    className="row"
                    style={{ marginTop: 6, fontSize: 11 }}
                    onClick={() => {
                      void studioApi
                        .kimodoDownload(a.id)
                        .then((s) => setKmStatus(`Uloženo: ${s.path}`))
                        .catch((e) => setKmStatus(`Download chyba: ${e instanceof Error ? e.message : String(e)}`));
                    }}
                  >
                    <Download size={12} /> Uložit GLB do UE projektu
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* FREE NVIDIA GENAI (2D FLUX/SD3 + 3D TRELLIS) + OPENART MCP */}
      {tab === 'genai' && (
        <div className="scroll">
          <div className="row-between" style={{ marginBottom: 8 }}>
            <span className="pane-title">NVIDIA Free GenAI + OpenArt</span>
            <span className="price-badge dev-free">$0 DEV</span>
          </div>
          <div className="card">
            <div className="segmented" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
              <button className={genMode === '3d' ? 'active' : ''} onClick={() => setGenMode('3d')}>
                3D (TRELLIS)
              </button>
              <button className={genMode === 'image' ? 'active' : ''} onClick={() => setGenMode('image')}>
                2D (FLUX)
              </button>
              <button className={genMode === 'sfx' ? 'active' : ''} onClick={() => setGenMode('sfx')}>
                SFX
              </button>
              <button className={genMode === 'tts' ? 'active' : ''} onClick={() => setGenMode('tts')}>
                Voice
              </button>
              <button className={genMode === 'freesound' ? 'active free' : ''} onClick={() => setGenMode('freesound')}>
                Freesound
              </button>
            </div>
            <textarea
              style={{ width: '100%', minHeight: 58, resize: 'vertical', marginBottom: 6 }}
              value={genPrompt}
              placeholder={
                genMode === '3d'
                  ? 'A stylized wooden treasure chest with iron bands, game ready'
                  : genMode === 'image'
                    ? 'Seamless mossy stone dungeon floor texture, PBR top-down'
                    : genMode === 'sfx'
                      ? 'Heavy medieval wooden door creaking open slowly'
                      : genMode === 'freesound'
                        ? 'footsteps stone dungeon'
                        : 'Text repliky NPC postavy (čeština i angličtina)...'
              }
              onChange={(e) => setGenPrompt(e.target.value)}
            />
            {genMode === 'image' && (
              <select value={genModel} onChange={(e) => setGenModel(e.target.value)} style={{ width: '100%', marginBottom: 6 }}>
                <option value="flux.1-schnell">FLUX.1 Schnell (rychlý, 4 steps)</option>
                <option value="flux.2-klein-4b">FLUX.2 Klein 4B (nejrychlejší)</option>
                <option value="flux.1-dev">FLUX.1 Dev (nejvyšší kvalita)</option>
                <option value="sd3-medium">Stable Diffusion 3 Medium</option>
              </select>
            )}
            {genMode === 'sfx' && (
              <div className="row" style={{ marginBottom: 6, fontSize: 11 }}>
                <label className="muted">Délka (s):</label>
                <input
                  type="number"
                  min={0.5}
                  max={22}
                  step={0.5}
                  value={genDuration}
                  onChange={(e) => setGenDuration(Number(e.target.value) || 2.5)}
                  style={{ width: 70 }}
                />
              </div>
            )}
            <button
              className="primary"
              style={{ width: '100%' }}
              disabled={genBusy || !genPrompt.trim()}
              onClick={() => {
                setGenBusy(true);
                setGenResult(null);
                if (genMode === 'freesound') {
                  void studioApi
                    .freesoundSearch(genPrompt.trim())
                    .then((r) => {
                      setFsHits(r.results ?? []);
                      setGenResult({ text: r.ok ? `Nalezeno ${r.results.length} CC0/free zvuků.` : `Chyba: ${r.error}` });
                    })
                    .catch((e) => setGenResult({ text: `Chyba: ${e instanceof Error ? e.message : String(e)}` }))
                    .finally(() => setGenBusy(false));
                  return;
                }
                const task =
                  genMode === '3d'
                    ? studioApi.genai3d({ prompt: genPrompt.trim() })
                    : genMode === 'image'
                      ? studioApi.genaiImage({ prompt: genPrompt.trim(), modelId: genModel })
                      : genMode === 'sfx'
                        ? studioApi.audioSfx({ prompt: genPrompt.trim(), durationSeconds: genDuration })
                        : studioApi.audioTts({ text: genPrompt.trim() });
                void task
                  .then((r) => {
                    setGenResult({
                      text: r.ok ? `Uloženo: ${r.path} (${Math.round((r.bytes ?? 0) / 1024)} KB)` : `Chyba: ${r.error}`,
                      preview: 'base64Preview' in r && typeof r.base64Preview === 'string' ? r.base64Preview : undefined,
                    });
                  })
                  .catch((e) => setGenResult({ text: `Chyba: ${e instanceof Error ? e.message : String(e)}` }))
                  .finally(() => setGenBusy(false));
              }}
            >
              {genBusy
                ? 'Pracuji…'
                : genMode === '3d'
                  ? 'Vygenerovat 3D .GLB (TRELLIS)'
                  : genMode === 'image'
                    ? 'Vygenerovat 2D .PNG'
                    : genMode === 'sfx'
                      ? 'Vygenerovat SFX .MP3 (ElevenLabs)'
                      : genMode === 'freesound'
                        ? 'Hledat free SFX (Freesound)'
                        : 'Vygenerovat NPC hlas .MP3 (ElevenLabs)'}
            </button>
          </div>
          {genMode === 'freesound' && fsHits.length > 0 && (
            <div style={{ marginTop: 6 }}>
              {fsHits.map((h) => (
                <div key={h.id} className="card">
                  <div className="row-between">
                    <strong style={{ fontSize: 11.5 }}>{h.name}</strong>
                    <span className="muted mono" style={{ fontSize: 10.5 }}>{h.duration.toFixed(1)}s</span>
                  </div>
                  <div className="muted" style={{ fontSize: 10.5, marginBottom: 5 }}>
                    {h.username} · {h.license.split('/').slice(-2).join('/')}
                  </div>
                  <button
                    className="row"
                    style={{ fontSize: 11 }}
                    onClick={() => {
                      void studioApi
                        .freesoundDownload({ id: h.id, name: h.name, previewUrl: h.previewUrl })
                        .then((dl) => setGenResult({ text: dl.ok ? `Uloženo: ${dl.path}` : `Chyba: ${dl.error}` }));
                    }}
                  >
                    <Download size={12} /> Stáhnout MP3 do UE projektu
                  </button>
                </div>
              ))}
            </div>
          )}
          {genResult && (
            <div className="card">
              <div className="mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>{genResult.text}</div>
              {genResult.preview && (
                <img
                  src={genResult.preview}
                  alt="Generated preview"
                  style={{ width: '100%', borderRadius: 6, marginTop: 8, border: '1px solid var(--border)' }}
                />
              )}
            </div>
          )}

          <div className="card">
            <div className="row-between" style={{ marginBottom: 6 }}>
              <strong>ElevenLabs & OpenArt MCP (OAuth)</strong>
              <span className="price-badge free">1-click login</span>
            </div>
            <div className="muted" style={{ fontSize: 11, marginBottom: 8 }}>
              Klikni pro otevření přihlášení v prohlížeči přes OpenCode MCP (automaticky zapne server v <code>opencode.json</code>):
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button
                className="primary"
                style={{ fontSize: 11 }}
                title="Otevře ElevenLabs OAuth přihlášení v prohlížeči"
                onClick={() => void studioApi.mcpOAuth('elevenlabs').then((r) => setGenResult({ text: r.message }))}
              >
                Připojit ElevenLabs
              </button>
              <button
                style={{ fontSize: 11 }}
                title="Otevře OpenArt OAuth přihlášení v prohlížeči"
                onClick={() => void studioApi.mcpOAuth('openart').then((r) => setGenResult({ text: r.message }))}
              >
                Připojit OpenArt
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MCP CALL LOG */}
      {tab === 'mcp' && (
        <div className="scroll">
          {mcpLogs.length === 0 ? (
            <div className="card muted">Zatím žádná MCP volání. Každé volání přes Guard Proxy se objeví živě tady.</div>
          ) : (
            mcpLogs.map((l) => (
              <div key={l.id} className={`card ${l.status === 'blocked' ? 'blocked' : ''}`}>
                <div className="row-between mono" style={{ fontSize: 11 }}>
                  <span>
                    <strong style={{ color: l.target === 'ue' ? '#38bdf8' : '#a78bfa' }}>[{l.target}]</strong>{' '}
                    @{l.botId} → {l.toolName}
                  </span>
                  <span style={{ color: l.status === 'ok' ? 'var(--ok)' : l.status === 'blocked' ? 'var(--warn)' : 'var(--err)' }}>
                    {l.status} · {l.durationMs}ms
                  </span>
                </div>
                <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                  {l.summary}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* PROJECT INDEX & QUICK ACTIONS */}
      {tab === 'project' && (
        <div className="scroll">
          <div className="card">
            <div className="pane-title" style={{ marginBottom: 7 }}>Rychlé akce (UE 5.9 / Blender / Kimodo)</div>
            <div className="row" style={{ marginBottom: 7 }}>
              <select
                value={selectedProjDir}
                onChange={(e) => setSelectedProjDir(e.target.value)}
                title="Vyber lokální UE 5.9 projekt z Documents\\Unreal Projects"
                style={{ flex: 1 }}
              >
                {ueProjects.length === 0 && <option value="">Žádný projekt nenalezen</option>}
                {ueProjects.map((p) => (
                  <option key={p.dir} value={p.dir}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <button
                className="primary row"
                title="Spustí Unreal Editor 5.9 s vybraným projektem — nativní MCP server na :8000 naběhne automaticky"
                onClick={() =>
                  void studioApi
                    .ueLaunch(selectedProjDir || undefined)
                    .then((r) => setUeActionMsg(r.message))
                    .catch((e) => setUeActionMsg(`Chyba: ${e instanceof Error ? e.message : String(e)}`))
                }
              >
                <Play size={12} /> Launch UE 5.9
              </button>
              <button
                className="row"
                title="Ukončí běžící UnrealEditor.exe a znovu ho spustí s vybraným projektem (MCP naběhne automaticky)"
                onClick={() =>
                  void studioApi
                    .ueRestart(selectedProjDir || undefined)
                    .then((r) => setUeActionMsg(r.message))
                    .catch((e) => setUeActionMsg(`Chyba: ${e instanceof Error ? e.message : String(e)}`))
                }
              >
                <RotateCcw size={12} /> Restart UE
              </button>
              <button
                className="warn row"
                title="Spustí Pre-Compile Gate a poté zkompiluje C++ modul projektu přes UnrealBuildTool (Build.bat)"
                onClick={() =>
                  void studioApi
                    .ueBuild(selectedProjDir || undefined)
                    .then((r) => setUeActionMsg(r.message))
                    .catch((e) => setUeActionMsg(`Chyba: ${e instanceof Error ? e.message : String(e)}`))
                }
              >
                <Hammer size={12} /> Build C++
              </button>
              <button
                className="row"
                title="Odešle příkaz Save All do běžícího UE 5.9 editoru přes MCP"
                onClick={() =>
                  void studioApi
                    .ueSaveAll()
                    .then((r) => setUeActionMsg(r.message))
                    .catch((e) => setUeActionMsg(`Chyba: ${e instanceof Error ? e.message : String(e)}`))
                }
              >
                <Save size={12} /> Save All
              </button>
              <button
                className={pieActive ? 'danger row' : 'row'}
                title={pieActive ? 'Zastaví Play-In-Editor a uvolní zámek pie' : 'Spustí Play-In-Editor a uzamkne zámek pie proti kolizi'}
                onClick={() =>
                  void studioApi
                    .uePieToggle('toggle')
                    .then((r) => setUeActionMsg(r.message))
                    .catch((e) => setUeActionMsg(`Chyba: ${e instanceof Error ? e.message : String(e)}`))
                }
              >
                {pieActive ? <Square size={11} /> : <Play size={11} />} {pieActive ? 'Stop PIE' : 'Play PIE'}
              </button>
              <button
                className="row"
                title="Pořídí screenshot aktuálního viewportu přes UE 5.9 SceneCaptureToolset a rovnou ho přiloží do chatu"
                onClick={() =>
                  void studioApi
                    .ueScreenshot()
                    .then((r) => {
                      setUeActionMsg(r.message);
                      if (r.preview) {
                        setUeShotPreview(r.preview);
                        onAttachScreenshotToChat('UE5.9 Viewport', 'UE 5.9 viewport screenshot', r.preview);
                      }
                    })
                    .catch((e) => setUeActionMsg(`Chyba: ${e instanceof Error ? e.message : String(e)}`))
                }
              >
                <Camera size={12} /> Screenshot → Chat
              </button>
              <button
                className="row"
                title="Nainstaluje náš vlastní UE 5.9 plugin UnrealStudioBridge do <Projekt>/Plugins/ (přidá menu Tools -> Unreal Studio přímo v editoru)"
                onClick={() =>
                  void studioApi
                    .ueInstallPlugin(selectedProjDir || undefined)
                    .then((r) => setUeActionMsg(r.message))
                    .catch((e) => setUeActionMsg(`Chyba: ${e instanceof Error ? e.message : String(e)}`))
                }
              >
                <Download size={12} /> Install UE Plugin
              </button>
              <button
                className="row"
                title="Otevře složku vybraného projektu v Průzkumníku Windows"
                onClick={() =>
                  void studioApi
                    .ueOpenFolder(selectedProjDir || undefined)
                    .catch((e) => setUeActionMsg(`Chyba: ${e instanceof Error ? e.message : String(e)}`))
                }
              >
                <FolderOpen size={12} /> Složka
              </button>
              <button
                className="row"
                title="Spustí Blender 5.3 (pro živou práci přes mcp-for-blender)"
                onClick={() =>
                  void studioApi
                    .launchBlender()
                    .then((r) => setUeActionMsg(r.message))
                    .catch((e) => setUeActionMsg(`Chyba: ${e instanceof Error ? e.message : String(e)}`))
                }
              >
                <ExternalLink size={12} /> Blender 5.3
              </button>
              <button
                className="row"
                title="Otevře webové rozhraní lokálního Kimodo serveru (http://localhost:8094)"
                onClick={() => {
                  const u = 'http://localhost:8094/';
                  if (window.studioDesktop?.openExternal) void window.studioDesktop.openExternal(u);
                  else window.open(u, '_blank');
                }}
              >
                <ExternalLink size={12} /> Kimodo UI
              </button>
            </div>
            {ueActionMsg && (
              <div className="muted mono" style={{ fontSize: 11, marginTop: 7 }}>
                {ueActionMsg}
              </div>
            )}
            {ueShotPreview && (
              <img
                src={ueShotPreview}
                alt="UE 5.9 Viewport Screenshot"
                style={{ width: '100%', borderRadius: 6, marginTop: 8, border: '1px solid var(--border)' }}
              />
            )}
          </div>

          <div className="card" title="Přehled jak v tomto studiu funguje Fab marketplace v UE 5.9 a Sketchfab / Poly Haven přes Blender MCP">
            <div className="pane-title" style={{ marginBottom: 5 }}>Fab (UE 5.9) & Sketchfab (Blender MCP)</div>
            <div className="muted" style={{ fontSize: 11, lineHeight: 1.5 }}>
              <strong>• Fab v UE 5.9:</strong> Nainstalovaný plugin <code>Engine/Plugins/Fab</code> má C++ importér{' '}
              <code>FFabGenericImporter</code> a v kombinaci s UE 5.9 MCP umí hledat/importovat owned i free assety.
              <br />
              <strong>• Sketchfab / Poly Haven:</strong> Běží přímo uvnitř <code>mcp-for-blender</code> (bot{' '}
              <code>@blender-artist</code> umí stáhnout CC0 PBR textury, HDRI, Poly Pizza low-poly i Sketchfab modely a
              vyexportovat GLB do UE).
            </div>
          </div>

          <div className="row-between" style={{ marginBottom: 8 }}>
            <span className="pane-title">UE 5.9 Knowledge Index</span>
            <button onClick={onScanProject} title="Znovu naskenuje .uproject, C++ třídy a složky v Content/">
              Rescan
            </button>
          </div>
          {!projectIndex || !projectIndex.uprojectFile ? (
            <div className="card muted">
              V <strong>Settings</strong> vyber složku UE 5.9 projektu. Studio naskenuje <code>.uproject</code>, C++
              moduly/třídy, pluginy a složky v <code>Content/</code>.
            </div>
          ) : (
            <>
              <div className="card">
                <div style={{ fontWeight: 600 }}>{projectIndex.uprojectFile.split(/[\\/]/).pop()}</div>
                <div className="muted mono" style={{ fontSize: 11, marginTop: 3 }}>
                  UE {projectIndex.engineAssociation ?? '?'} · {projectIndex.totalCppFiles} C++ files ·{' '}
                  {projectIndex.totalAssets} assets
                </div>
                <div style={{ marginTop: 5, fontSize: 11.5 }}>
                  Native MCP plugin:{' '}
                  <strong style={{ color: projectIndex.hasNativeMcpPluginHint ? 'var(--ok)' : 'var(--warn)' }}>
                    {projectIndex.hasNativeMcpPluginHint ? 'Enabled in .uproject' : 'Check Engine/Project Plugins'}
                  </strong>
                </div>
              </div>

              {projectIndex.cppModules.length > 0 && (
                <div className="card">
                  <div className="pane-title" style={{ marginBottom: 5 }}>C++ Modules</div>
                  {projectIndex.cppModules.map((m) => (
                    <div key={m.name} style={{ marginBottom: 6 }}>
                      <div className="mono" style={{ fontWeight: 600 }}>
                        {m.name} <span className="muted">({m.files} files)</span>
                      </div>
                      {m.classes.length > 0 && (
                        <div className="muted mono" style={{ fontSize: 10.5 }}>
                          {m.classes.slice(0, 12).join(', ')}
                          {m.classes.length > 12 ? ` +${m.classes.length - 12}` : ''}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {projectIndex.contentFolders.length > 0 && (
                <div className="card">
                  <div className="pane-title" style={{ marginBottom: 5 }}>Content Folders</div>
                  {projectIndex.contentFolders.map((f) => (
                    <div key={f.path} className="row-between mono" style={{ fontSize: 11, padding: '2px 0' }}>
                      <span>{f.path}</span>
                      <span className="muted">{f.assetCount}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </aside>
  );
}
