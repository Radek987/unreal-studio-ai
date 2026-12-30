import { useState } from 'react';
import { Bot, Cpu, FileJson, FolderOpen, KeyRound, LogIn, Play, Plug, Save, X } from 'lucide-react';
import { studioApi } from '../api';
import type { ServiceHealth, StudioConfig } from '../types';

type SettingsTab = 'models' | 'integrations' | 'engine' | 'collab';

interface SettingsModalProps {
  config: StudioConfig;
  health: ServiceHealth;
  orchestratorUrl: string;
  onSave: (patch: Partial<StudioConfig>) => Promise<void>;
  onStartOpenCode: () => Promise<string>;
  onSyncGlobalOpenCode: () => Promise<string>;
  onExportOpenCode: (targetDir?: string) => Promise<string>;
  onClose: () => void;
}

export function SettingsModal({
  config,
  health,
  orchestratorUrl,
  onSave,
  onStartOpenCode,
  onSyncGlobalOpenCode,
  onExportOpenCode,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>('models');
  const [form, setForm] = useState<StudioConfig>({ ...config });
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testingFree, setTestingFree] = useState(false);
  const [freeTestResults, setFreeTestResults] = useState<Array<{ provider: string; model: string; ok: boolean; latencyMs: number; status?: number; error?: string }> | null>(null);

  const pickProject = async () => {
    if (window.studioDesktop?.pickFolder) {
      const picked = await window.studioDesktop.pickFolder('Vyber složku UE 5.9 projektu');
      if (picked) setForm((f) => ({ ...f, ueProjectPath: picked }));
    }
  };

  const handleSave = async () => {
    setBusy(true);
    try {
      await onSave(form);
      setNotice('Nastavení uloženo.');
    } catch (e) {
      setNotice(`Chyba: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: 'min(760px, 94vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="pane-header">
          <strong>Studio & Provider Settings</strong>
          <button onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="tab-bar" style={{ paddingLeft: 14 }}>
          <button className={`tab-btn ${tab === 'models' ? 'active' : ''}`} onClick={() => setTab('models')}>
            <KeyRound size={12} style={{ marginRight: 5, verticalAlign: -2 }} />
            Modely & Předplatné
          </button>
          <button className={`tab-btn ${tab === 'integrations' ? 'active' : ''}`} onClick={() => setTab('integrations')}>
            <Plug size={12} style={{ marginRight: 5, verticalAlign: -2 }} />
            Integrace & MCP
          </button>
          <button className={`tab-btn ${tab === 'engine' ? 'active' : ''}`} onClick={() => setTab('engine')}>
            <Cpu size={12} style={{ marginRight: 5, verticalAlign: -2 }} />
            Engine & Cesty
          </button>
          <button className={`tab-btn ${tab === 'collab' ? 'active' : ''}`} onClick={() => setTab('collab')}>
            <Bot size={12} style={{ marginRight: 5, verticalAlign: -2 }} />
            Kooperace & Gate
          </button>
        </div>

        <div className="scroll" style={{ padding: 16 }}>
          {tab === 'models' && (
            <>
              <div className="card" style={{ marginBottom: 12 }}>
                <div className="row-between" style={{ marginBottom: 6 }}>
                  <span className="pane-title">Předplatné (Claude Code & OpenAI Codex)</span>
                  <span className="price-badge subscription">SUB · $0 extra</span>
                </div>
                <div className="row-between" style={{ marginBottom: 7, fontSize: 11.5 }}>
                  <span>
                    <strong>Claude Code</strong> ({health.claudeCode.version ?? 'nenalezeno'}) —{' '}
                    <span style={{ color: health.claudeCode.loggedIn ? 'var(--ok)' : 'var(--warn)' }}>
                      {health.claudeCode.loggedIn ? 'přihlášen' : 'nepřihlášen'}
                    </span>
                  </span>
                  <button className="row" onClick={() => void studioApi.claudeLogin().then((r) => setNotice(r.message))}>
                    <LogIn size={12} /> Přihlásit Claude
                  </button>
                </div>
                <div className="row-between" style={{ fontSize: 11.5 }}>
                  <span>
                    <strong>OpenAI Codex</strong> ({health.codex.version ?? 'nenalezeno'}) —{' '}
                    <span style={{ color: health.codex.loggedIn ? 'var(--ok)' : 'var(--warn)' }}>
                      {health.codex.loggedIn ? 'přihlášen' : 'nepřihlášen'}
                    </span>
                  </span>
                  <button className="row" onClick={() => void studioApi.codexLogin().then((r) => setNotice(r.message))}>
                    <LogIn size={12} /> Přihlásit Codex
                  </button>
                </div>
              </div>

              <div className="card" style={{ marginBottom: 12 }}>
                <div className="row-between" style={{ marginBottom: 6 }}>
                  <span className="pane-title">OpenCode v2 CLI (9 FREE modelů + MCP)</span>
                  <span className="state-badge" style={{ color: health.opencode.running ? 'var(--ok)' : 'var(--warn)' }}>
                    {health.opencode.running ? 'LIVE' : health.opencode.installed ? 'READY' : 'MISSING'}
                  </span>
                </div>
                <div className="row">
                  <input
                    style={{ flex: 1 }}
                    value={form.opencodeServerUrl}
                    onChange={(e) => setForm((f) => ({ ...f, opencodeServerUrl: e.target.value }))}
                  />
                  <button
                    className="warn row"
                    onClick={async () => {
                      setBusy(true);
                      setNotice(await onStartOpenCode());
                      setBusy(false);
                    }}
                    disabled={busy}
                  >
                    <Play size={13} /> Start Service
                  </button>
                  <button
                    className="row"
                    onClick={async () => {
                      setBusy(true);
                      setNotice(await onSyncGlobalOpenCode());
                      setBusy(false);
                    }}
                    disabled={busy}
                  >
                    <FileJson size={13} /> Sync Global
                  </button>
                </div>
              </div>

              <div className="card" style={{ marginBottom: 12 }}>
                <div className="row-between" style={{ marginBottom: 6 }}>
                  <span className="pane-title">NVIDIA Build NIM (Free Dev API + FLUX + TRELLIS)</span>
                  <span className="state-badge" style={{ color: health.nvidia.configured ? 'var(--ok)' : 'var(--warn)' }}>
                    {health.nvidia.configured ? `ACTIVE (${health.nvidia.source})` : 'NO KEY'}
                  </span>
                </div>
                <div className="field">
                  <label>API Key (nvapi-... — nech prázdné pro zachování uloženého klíče)</label>
                  <input
                    type="password"
                    value={form.nvidiaApiKey}
                    placeholder={health.nvidia.configured ? '•••••••• (uloženo)' : 'nvapi-...'}
                    onChange={(e) => setForm((f) => ({ ...f, nvidiaApiKey: e.target.value }))}
                  />
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>Base URL</label>
                  <input
                    value={form.nvidiaApiBaseUrl}
                    onChange={(e) => setForm((f) => ({ ...f, nvidiaApiBaseUrl: e.target.value }))}
                  />
                </div>
              </div>

              <div className="card" style={{ marginBottom: 12 }}>
                <div className="row-between" style={{ marginBottom: 6 }}>
                  <span className="pane-title">OpenRouter (:free záložní modely)</span>
                  <span className="state-badge" style={{ color: health.openRouter.configured ? 'var(--ok)' : 'var(--warn)' }}>
                    {health.openRouter.configured ? `ACTIVE (${health.openRouter.freeCount} free)` : 'NO KEY'}
                  </span>
                </div>
                <input
                  style={{ width: '100%' }}
                  type="password"
                  value={form.openRouterApiKey}
                  placeholder={health.openRouter.configured ? '•••••••• (uloženo)' : 'sk-or-v1-... (zdarma na openrouter.ai/keys)'}
                  onChange={(e) => setForm((f) => ({ ...f, openRouterApiKey: e.target.value }))}
                />
              </div>

              <div className="card">
                <div className="row-between" style={{ marginBottom: 6 }}>
                  <span className="pane-title">Lokální Ollama (Offline ∞ zdarma)</span>
                  <span className="state-badge" style={{ color: health.ollama.reachable ? 'var(--ok)' : 'var(--text-2)' }}>
                    {health.ollama.reachable ? `${health.ollama.models.length} modelů` : 'OFFLINE'}
                  </span>
                </div>
                <input
                  style={{ width: '100%' }}
                  value={form.ollamaUrl}
                  placeholder="http://127.0.0.1:11434"
                  onChange={(e) => setForm((f) => ({ ...f, ollamaUrl: e.target.value }))}
                />
              </div>

              <div className="card">
                <div className="row-between" style={{ marginBottom: 8 }}>
                  <span className="pane-title">Výkonnost modelu (API parametry)</span>
                  <span className="muted" style={{ fontSize: 10.5 }}>NVIDIA / OpenRouter / Ollama</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label style={{ fontSize: 11 }}>
                    <div className="row-between muted" style={{ marginBottom: 3 }}>
                      <span>Temperature</span>
                      <span className="mono">{(form.modelTemperature ?? 0.4).toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1.2}
                      step={0.05}
                      style={{ width: '100%' }}
                      value={form.modelTemperature ?? 0.4}
                      onChange={(e) => setForm((f) => ({ ...f, modelTemperature: Number(e.target.value) }))}
                    />
                  </label>
                  <label style={{ fontSize: 11 }}>
                    <div className="muted" style={{ marginBottom: 3 }}>Reasoning effort</div>
                    <select
                      style={{ width: '100%' }}
                      value={form.modelReasoningEffort ?? 'medium'}
                      onChange={(e) => setForm((f) => ({ ...f, modelReasoningEffort: e.target.value as 'low' | 'medium' | 'high' | 'ultra' }))}
                    >
                      <option value="low">Low (rychlý · 2k tok)</option>
                      <option value="medium">Medium (vyvážený · 8k tok)</option>
                      <option value="high">High (hluboký · 16k tok)</option>
                      <option value="ultra">Ultra (maximum · 24k tok)</option>
                    </select>
                  </label>
                  <label style={{ fontSize: 11 }}>
                    <div className="muted" style={{ marginBottom: 3 }}>Max tokens (včetně thinking)</div>
                    <input
                      type="number"
                      min={512}
                      max={32768}
                      step={512}
                      style={{ width: '100%' }}
                      value={form.modelMaxTokens ?? 8192}
                      onChange={(e) => setForm((f) => ({ ...f, modelMaxTokens: Number(e.target.value) }))}
                    />
                  </label>
                  <label style={{ fontSize: 11 }}>
                    <div className="muted" style={{ marginBottom: 3 }}>Max tool-call kroků</div>
                    <input
                      type="number"
                      min={1}
                      max={150}
                      step={5}
                      style={{ width: '100%' }}
                      value={form.modelMaxToolSteps ?? 100}
                      onChange={(e) => setForm((f) => ({ ...f, modelMaxToolSteps: Number(e.target.value) }))}
                    />
                  </label>
                </div>
              </div>

              <div className="card">
                <div className="row-between" style={{ marginBottom: 6 }}>
                  <span className="pane-title">Test spojení všech FREE modelů</span>
                  <button
                    className="primary"
                    disabled={testingFree}
                    onClick={() => {
                      setTestingFree(true);
                      setFreeTestResults(null);
                      void studioApi
                        .testFreeModels()
                        .then((r) => setFreeTestResults(r.results))
                        .catch((e) =>
                          setFreeTestResults([
                            { provider: 'error', model: 'request', ok: false, latencyMs: 0, error: e instanceof Error ? e.message : String(e) },
                          ]),
                        )
                        .finally(() => setTestingFree(false));
                    }}
                  >
                    {testingFree ? 'Testuji…' : 'Otestovat všechny FREE'}
                  </button>
                </div>
                <div className="muted" style={{ fontSize: 11, marginBottom: freeTestResults ? 8 : 0 }}>
                  Otestuje živé API spojení pro všechny kurátorované NVIDIA NIM, OpenRouter <code>:free</code> a lokální Ollama modely.
                </div>
                {freeTestResults && (
                  <div style={{ maxHeight: 210, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div style={{ fontSize: 11, marginBottom: 3 }}>
                      Funkčních:{' '}
                      <strong style={{ color: 'var(--ok)' }}>
                        {freeTestResults.filter((r) => r.ok).length} / {freeTestResults.length}
                      </strong>
                    </div>
                    {freeTestResults.map((r) => (
                      <div
                        key={`${r.provider}-${r.model}`}
                        className="row-between"
                        style={{
                          fontSize: 11,
                          padding: '3px 6px',
                          borderRadius: 5,
                          background: r.ok ? 'rgba(52, 211, 153, 0.08)' : 'rgba(244, 63, 94, 0.08)',
                        }}
                        title={r.error || 'OK'}
                      >
                        <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {r.ok ? '✅' : '❌'} [{r.provider}] {r.model}
                        </span>
                        <span className="mono muted" style={{ flexShrink: 0, marginLeft: 8 }}>
                          {r.ok ? `${r.latencyMs} ms` : `HTTP ${r.status ?? 'ERR'}`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'integrations' && (
            <>
              <div className="card" style={{ marginBottom: 12 }}>
                <div className="row-between" style={{ marginBottom: 6 }}>
                  <span className="pane-title">ElevenLabs Audio (SFX & NPC hlasy)</span>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      className="primary row"
                      style={{ fontSize: 11, padding: '3px 9px' }}
                      title="Otevře ElevenLabs v prohlížeči pro jednoklikové OAuth propojení přes OpenCode MCP"
                      onClick={() => void studioApi.mcpOAuth('elevenlabs').then((r) => setNotice(r.message))}
                    >
                      <LogIn size={12} /> Připojit OAuth
                    </button>
                    <span className="state-badge" style={{ color: health.elevenLabs.configured ? 'var(--ok)' : 'var(--warn)' }}>
                      {health.elevenLabs.configured ? `ACTIVE (${health.elevenLabs.source})` : 'NO KEY'}
                    </span>
                  </div>
                </div>
                <div className="field">
                  <label>ElevenLabs API Key (volitelné pro přímé generování bez OAuth)</label>
                  <input
                    type="password"
                    value={form.elevenLabsApiKey}
                    placeholder={health.elevenLabs.configured ? '•••••••• (uloženo)' : 'xi-...'}
                    onChange={(e) => setForm((f) => ({ ...f, elevenLabsApiKey: e.target.value }))}
                  />
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>Výchozí Voice ID</label>
                  <input
                    value={form.elevenLabsDefaultVoiceId}
                    onChange={(e) => setForm((f) => ({ ...f, elevenLabsDefaultVoiceId: e.target.value }))}
                  />
                </div>
              </div>

              <div className="card" style={{ marginBottom: 12 }}>
                <div className="row-between" style={{ marginBottom: 6 }}>
                  <span className="pane-title">Freesound.org (Free CC0 SFX alternativa)</span>
                  <span className="state-badge" style={{ color: health.freesound.configured ? 'var(--ok)' : 'var(--warn)' }}>
                    {health.freesound.configured ? `ACTIVE (${health.freesound.source})` : 'NO KEY'}
                  </span>
                </div>
                <input
                  style={{ width: '100%' }}
                  type="password"
                  value={form.freesoundApiKey}
                  placeholder={health.freesound.configured ? '•••••••• (uloženo)' : 'API klíč zdarma z freesound.org/apiv2/apply'}
                  onChange={(e) => setForm((f) => ({ ...f, freesoundApiKey: e.target.value }))}
                />
              </div>

              <div className="card">
                <div className="pane-title" style={{ marginBottom: 8 }}>Remote MCP Server Toggle (pro opencode.json)</div>
                <label className="row" style={{ marginBottom: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={form.enableContext7Mcp}
                    onChange={(e) => setForm((f) => ({ ...f, enableContext7Mcp: e.target.checked }))}
                  />
                  <span>
                    <strong>Context7 MCP</strong> <span className="muted">(aktuální dokumentace UE 5.9 / C++ / Blender 5.3)</span>
                  </span>
                </label>
                <label className="row" style={{ cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={form.enableGithubMcp}
                    onChange={(e) => setForm((f) => ({ ...f, enableGithubMcp: e.target.checked }))}
                  />
                  <span>
                    <strong>GitHub MCP</strong> <span className="muted">(PR, issues, checkpointy přes OAuth)</span>
                  </span>
                </label>
                <div className="muted mono" style={{ fontSize: 10.5, marginTop: 10 }}>
                  Po uložení klikni „Sync Global“ nebo „Export opencode.json“.
                </div>
              </div>
            </>
          )}

          {tab === 'engine' && (
            <>
              <div className="card" style={{ marginBottom: 14 }}>
                <div className="pane-title" style={{ marginBottom: 4 }}>Lokální MCP Endpointy tohoto studia</div>
                <div className="mono" style={{ fontSize: 11.5 }}>
                  UE 5.9 Guard Proxy: <span style={{ color: '#38bdf8' }}>{orchestratorUrl}/mcp/ue/&lt;botId&gt;</span>
                  <br />
                  Studio Bus: <span style={{ color: '#a78bfa' }}>{orchestratorUrl}/mcp/studio/&lt;botId&gt;</span>
                </div>
              </div>

              <div className="field">
                <label>UE 5.9 Projekt (složka s .uproject)</label>
                <div className="row">
                  <input
                    style={{ flex: 1 }}
                    value={form.ueProjectPath}
                    placeholder="C:\Users\<YOUR_USERNAME>\Documents\Unreal Projects\MyGame"
                    onChange={(e) => setForm((f) => ({ ...f, ueProjectPath: e.target.value }))}
                  />
                  {window.studioDesktop?.isElectron && (
                    <button onClick={pickProject}>
                      <FolderOpen size={14} />
                    </button>
                  )}
                </div>
              </div>

              <div className="field">
                <label>UE 5.9 Native MCP Server URL</label>
                <input value={form.ueMcpUrl} onChange={(e) => setForm((f) => ({ ...f, ueMcpUrl: e.target.value }))} />
              </div>

              <div className="field">
                <label>Kimodo Local Motion Server URL</label>
                <input value={form.kimodoUrl} onChange={(e) => setForm((f) => ({ ...f, kimodoUrl: e.target.value }))} />
              </div>

              <div className="field">
                <label>Blender MCP Command & Args (tvůj existující mcp-for-blender)</label>
                <div className="row">
                  <input
                    style={{ width: 120 }}
                    value={form.blenderMcpCommand}
                    onChange={(e) => setForm((f) => ({ ...f, blenderMcpCommand: e.target.value }))}
                  />
                  <input
                    style={{ flex: 1 }}
                    value={form.blenderMcpArgs.join(' ')}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, blenderMcpArgs: e.target.value.split(/\s+/).filter(Boolean) }))
                    }
                  />
                </div>
              </div>
            </>
          )}

          {tab === 'collab' && (
            <>
              <div className="card" style={{ marginBottom: 12 }}>
                <div className="pane-title" style={{ marginBottom: 8 }}>Autonomní předávání úkolů (@mention relay)</div>
                <label className="row" style={{ marginBottom: 10, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={form.autoHandoffEnabled}
                    onChange={(e) => setForm((f) => ({ ...f, autoHandoffEnabled: e.target.checked }))}
                  />
                  <span>
                    Když bot ve své odpovědi označí kolegu (např. <code>@level-env</code> nebo <code>@blender-artist</code>),
                    kolega se automaticky probudí a převezme štafetu.
                  </span>
                </label>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>Maximální počet řetězových předání (loop guard: 1–5)</label>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={form.autoHandoffMaxHops}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        autoHandoffMaxHops: Math.min(Math.max(Number(e.target.value) || 2, 1), 5),
                      }))
                    }
                    style={{ width: 100 }}
                  />
                </div>
              </div>

              <div className="card">
                <div className="pane-title" style={{ marginBottom: 8 }}>Lock & Pre-Compile Gate</div>
                <div className="field">
                  <label>Pre-Compile Gate Timeout (ms)</label>
                  <input
                    type="number"
                    value={form.compileWaitTimeoutMs}
                    onChange={(e) => setForm((f) => ({ ...f, compileWaitTimeoutMs: Number(e.target.value) || 12000 }))}
                  />
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>Výchozí model pro nové boty</label>
                  <input
                    value={form.defaultModel}
                    onChange={(e) => setForm((f) => ({ ...f, defaultModel: e.target.value }))}
                  />
                </div>
              </div>
            </>
          )}

          {notice && (
            <div className="card compile mono" style={{ fontSize: 11.5, marginTop: 12 }}>
              {notice}
            </div>
          )}
        </div>

        <div className="pane-header" style={{ borderTop: '1px solid var(--border)', borderBottom: 'none' }}>
          <button
            className="row"
            onClick={async () => {
              setBusy(true);
              await onSave(form);
              setNotice(await onExportOpenCode(form.ueProjectPath));
              setBusy(false);
            }}
            disabled={busy}
          >
            <FileJson size={14} />
            Export opencode.json do UE projektu
          </button>
          <div className="row">
            <button onClick={onClose}>Zavřít</button>
            <button className="primary row" onClick={handleSave} disabled={busy}>
              <Save size={14} />
              Uložit
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
