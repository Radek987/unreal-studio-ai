import { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Brain, Camera, Loader2, ListPlus, Send, Sparkles, Square, Trash2, Wrench, X } from 'lucide-react';
import type { BotProfile, ChatMessage, ModelInfo, ProviderMode } from '../types';

export interface ChatAttachment {
  id: string;
  kind: 'asset' | 'screenshot';
  label: string;
  value: string;
  preview?: string;
}

interface ChatPaneProps {
  bot: BotProfile | undefined;
  messages: ChatMessage[];
  catalog: ModelInfo[];
  activeProvider: ProviderMode;
  onlyFree: boolean;
  reasoningEffort: 'low' | 'medium' | 'high' | 'ultra';
  sending: boolean;
  queue: string[];
  onRemoveQueued: (index: number) => void;
  onClearQueue: () => void;
  onAbort: () => void;
  attachments: ChatAttachment[];
  onRemoveAttachment: (id: string) => void;
  onCaptureScreenshot: () => void;
  onSend: (text: string) => void;
  onClear: () => void;
  onChangeModel: (model: string) => void;
  onChangeMode: (mode: 'plan' | 'full') => void;
  onToggleOnlyFree: (val: boolean) => void;
  onChangeReasoningEffort: (effort: 'low' | 'medium' | 'high' | 'ultra') => void;
  onChangeProvider: (mode: ProviderMode) => void;
}

const QUICK_PROMPTS: Record<string, string[]> = {
  director: [
    'Zkontroluj studio_status a navrhni rozdělení úkolů pro nový systém inventáře.',
    'Vytvoř tasky pro @blender-artist a @level-env na nový modulární prop.',
  ],
  'cpp-dev': [
    'Spusť studio_status a zkontroluj, jestli je bezpečné zkompilovat Live Coding.',
    'Navrhni C++ ActorComponent s GAS podporou.',
  ],
  'bp-tech': [
    'Pomocí list_toolsets zjisti dostupné Blueprint a StateTree nástroje.',
    'Zkontroluj widgety v projektu.',
  ],
  'blender-artist': [
    'Zkontroluj aktivní scénu v Blenderu přes mcp-for-blender.',
    'Připrav low-poly bednu s UV a PBR materiálem a exportuj GLB pro @level-env.',
  ],
  'motion-ai': [
    'Zkontroluj kimodo_status a dostupné modely na localhost:8094.',
    'Vygeneruj 120f animaci "a knight walks forward and raises a sword" přes soma-rp-v1.1.',
  ],
  'sound-designer': [
    'Navrhni kompletní zvukovou scénu (ambience, foley, combat, reverb) pro džunglovou misi.',
    'Zkontroluj zvukovou banku v projektu a navrhni, jaké SFX nebo NPC hlasy nám chybí.',
  ],
  'level-env': [
    'Přečti studio_read_messages, jestli @blender-artist nedodal nový asset.',
    'Zkontroluj aktuální level a světla.',
  ],
  'qa-playtest': [
    'Zkontroluj logy a stav editoru bez spouštění PIE.',
    'Pořiď screenshot aktuálního viewportu přes SceneCaptureToolset.',
  ],
};

export function ChatPane({
  bot,
  messages,
  catalog,
  activeProvider,
  onlyFree,
  reasoningEffort,
  sending,
  queue,
  onRemoveQueued,
  onClearQueue,
  onAbort,
  attachments,
  onRemoveAttachment,
  onCaptureScreenshot,
  onSend,
  onClear,
  onChangeModel,
  onChangeMode,
  onToggleOnlyFree,
  onChangeReasoningEffort,
  onChangeProvider,
}: ChatPaneProps) {
  const [draft, setDraft] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [pickedProposals, setPickedProposals] = useState<Record<string, string>>({});
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isWorking = sending || bot?.state === 'working';

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isWorking) {
        e.preventDefault();
        onAbort();
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [isWorking, onAbort]);

  useEffect(() => {
    if (!isWorking) {
      setElapsedSec(0);
      return;
    }
    const start = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec((Date.now() - start) / 1000);
    }, 200);
    return () => window.clearInterval(timer);
  }, [isWorking, bot?.id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [messages.length, bot?.id]);

  const filteredModels = useMemo(() => {
    return catalog.filter((m) => {
      if (onlyFree && m.tier === 'paid') return false;
      if (activeProvider !== 'auto' && m.provider !== activeProvider) return false;
      return true;
    });
  }, [catalog, onlyFree, activeProvider]);

  if (!bot) {
    return (
      <main className="pane pane-center">
        <div className="scroll muted">Vyber bota vlevo.</div>
      </main>
    );
  }

  const currentInfo = catalog.find((m) => m.id === bot.model);
  const options = filteredModels.some((m) => m.id === bot.model)
    ? filteredModels
    : currentInfo
      ? [currentInfo, ...filteredModels]
      : filteredModels;

  const submit = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    setDraft('');
    onSend(trimmed);
  };

  const chips = QUICK_PROMPTS[bot.id] ?? [];
  const effectiveRoute =
    activeProvider === 'claude-code' || (activeProvider === 'auto' && currentInfo?.provider === 'claude-code')
      ? 'Claude Code Sub'
      : activeProvider === 'codex' || (activeProvider === 'auto' && currentInfo?.provider === 'codex')
        ? 'Codex Sub'
        : activeProvider === 'openrouter' || (activeProvider === 'auto' && currentInfo?.provider === 'openrouter')
          ? 'OpenRouter :free'
          : activeProvider === 'ollama' || (activeProvider === 'auto' && currentInfo?.provider === 'ollama')
            ? 'Ollama Local'
            : activeProvider === 'nvidia' || (activeProvider === 'auto' && currentInfo?.provider === 'nvidia')
              ? 'NVIDIA NIM'
              : 'OpenCode v2';

  const pickProvider = (mode: ProviderMode) => {
    onChangeProvider(mode);
    if (mode === 'auto') return;
    const providerModels = catalog.filter((m) => m.provider === mode && (!onlyFree || m.tier !== 'paid'));
    const fallback = providerModels[0] ?? catalog.find((m) => m.provider === mode);
    if (fallback && bot.model !== fallback.id && !providerModels.some((m) => m.id === bot.model)) {
      onChangeModel(fallback.id);
    }
  };

  const isPlan = bot.permissionMode === 'plan';

  return (
    <main className="pane pane-center">
      <div className="chat-header">
        <div className="row" style={{ gap: 10, minWidth: 0 }}>
          <div className="bot-avatar" style={{ borderColor: `${bot.color}66` }}>
            {bot.avatarEmoji}
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="row" style={{ gap: 7 }}>
              <strong style={{ color: bot.color }}>{bot.name}</strong>
              <span className="muted mono" style={{ fontSize: 11 }}>@{bot.id}</span>
              <span className={`state-badge ${bot.state}`}>{bot.state}</span>
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              {bot.specialty}
            </div>
          </div>
        </div>

        <div className="row">
          <div className="segmented" title="Režim práce bota: Plan (jen čtení a návrh) vs Agent (plná exekuce)">
            <button
              className={isPlan ? 'active' : ''}
              onClick={() => onChangeMode('plan')}
              style={isPlan ? { color: '#fcd34d', background: 'rgba(245, 158, 11, 0.16)' } : undefined}
            >
              Plan
            </button>
            <button
              className={!isPlan ? 'active free' : ''}
              onClick={() => onChangeMode('full')}
            >
              Agent
            </button>
          </div>
          <span className="pill mono" style={{ fontSize: 10.5 }}>
            via {effectiveRoute}
          </span>
          <button onClick={onClear} title="Vymazat chat & resetovat session">
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      {/* Dedicated Provider -> Model & Pricing Bar */}
      <div className="model-toolbar">
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', minWidth: 0, flex: 1 }}>
          <select
            value={activeProvider}
            onChange={(e) => pickProvider(e.target.value as ProviderMode)}
            title="1. Zvol poskytovatele"
            style={{ fontSize: 11.5, fontWeight: 600, minWidth: 132 }}
          >
            <option value="auto">Všichni (Auto)</option>
            <option value="codex">OpenAI Codex</option>
            <option value="claude-code">Claude Code</option>
            <option value="nvidia">NVIDIA API</option>
            <option value="openrouter">OpenRouter API</option>
            <option value="opencode">OpenCode</option>
            <option value="ollama">Ollama (Local)</option>
          </select>

          <select
            value={bot.model}
            onChange={(e) => onChangeModel(e.target.value)}
            title="2. Zvol model"
            style={{ maxWidth: 320, flex: 1, minWidth: 190, fontSize: 11.5 }}
          >
            {options.map((m) => (
              <option key={m.id} value={m.id}>
                [{m.tier === 'free' ? 'FREE' : m.tier === 'local' ? 'LOCAL' : m.tier === 'dev-free' ? 'NIM' : m.tier === 'subscription' ? 'SUB' : m.pricingLabel}] {m.label}
              </option>
            ))}
          </select>

          <button
            className={`chip ${onlyFree ? 'active' : ''}`}
            style={{
              background: onlyFree ? 'rgba(52, 211, 153, 0.16)' : undefined,
              borderColor: onlyFree ? 'rgba(52, 211, 153, 0.45)' : undefined,
              color: onlyFree ? 'var(--ok)' : undefined,
            }}
            onClick={() => onToggleOnlyFree(!onlyFree)}
            title="Zobrazit pouze bezplatné a předplatné modely ($0 extra)"
          >
            <Sparkles size={11} style={{ marginRight: 3, verticalAlign: -1 }} />
            Jen FREE
          </button>

          <div
            className="segmented"
            title="Výkon / hloubka přemýšlení modelu: Low (2k tokenů), Med (8k), High (16k), Ultra (24k)"
          >
            {(['low', 'medium', 'high', 'ultra'] as const).map((lvl) => (
              <button
                key={lvl}
                className={reasoningEffort === lvl ? 'active' : ''}
                onClick={() => onChangeReasoningEffort(lvl)}
                style={
                  reasoningEffort === lvl && lvl === 'ultra'
                    ? { color: '#f472b6', background: 'rgba(236, 72, 153, 0.2)' }
                    : reasoningEffort === lvl && lvl === 'high'
                      ? { color: '#fcd34d', background: 'rgba(245, 158, 11, 0.18)' }
                      : undefined
                }
              >
                {lvl === 'medium' ? 'Med' : lvl.charAt(0).toUpperCase() + lvl.slice(1)}
              </button>
            ))}
          </div>
        </div>

        <div className="row" style={{ gap: 5 }}>
          {currentInfo && (
            <>
              <span className={`price-badge ${currentInfo.tier}`}>{currentInfo.pricingLabel}</span>
              {currentInfo.capabilities.slice(0, 3).map((cap) => (
                <span key={cap} className="cap-tag">
                  {cap}
                </span>
              ))}
            </>
          )}
        </div>
      </div>

      <div className="chat-messages">
        {messages.length === 0 && (
          <div className="card" style={{ alignSelf: 'stretch', opacity: 0.92 }}>
            <strong style={{ color: bot.color }}>{bot.name}</strong> je připraven na{' '}
            <span className="mono">{currentInfo?.label ?? bot.model}</span>{' '}
            <span className={`price-badge ${currentInfo?.tier ?? 'free'}`} style={{ marginLeft: 4 }}>
              {currentInfo?.pricingLabel ?? 'FREE'}
            </span>
            {currentInfo?.note && <div className="muted" style={{ marginTop: 4 }}>{currentInfo.note}</div>}
            <div className="muted" style={{ marginTop: 6, fontSize: 11 }}>
              Toolsets: <span className="mono">{bot.toolsets.join(', ')}</span> · MCP:{' '}
              <span className="mono">/mcp/studio/{bot.id}</span>
            </div>
          </div>
        )}
        {messages.map((m, idx) => {
          if (m.role === 'tool' && m.toolName === 'Proposal') {
            type ProposalPayload = {
              question?: string;
              context?: string;
              options?: Array<{ label: string; description?: string; recommended?: boolean }>;
            };
            let parsed: ProposalPayload | null = null;
            try {
              parsed = JSON.parse(m.content) as ProposalPayload;
            } catch {
              parsed = null;
            }
            if (parsed?.question && Array.isArray(parsed.options) && parsed.options.length > 0) {
              const picked = pickedProposals[m.id];
              return (
                <div
                  key={m.id}
                  className="card"
                  style={{
                    alignSelf: 'stretch',
                    borderColor: 'rgba(56, 189, 248, 0.45)',
                    background: 'rgba(56, 189, 248, 0.08)',
                    padding: '10px 12px',
                  }}
                >
                  <div className="row" style={{ gap: 6, marginBottom: 4 }}>
                    <Sparkles size={13} style={{ color: 'var(--accent)' }} />
                    <strong style={{ fontSize: 12.5 }}>{parsed.question}</strong>
                  </div>
                  {parsed.context && (
                    <div className="muted" style={{ fontSize: 11, marginBottom: 8 }}>
                      {parsed.context}
                    </div>
                  )}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 6 }}>
                    {parsed.options.map((opt) => {
                      const isPicked = picked === opt.label;
                      return (
                        <button
                          key={opt.label}
                          disabled={Boolean(picked)}
                          onClick={() => {
                            setPickedProposals((prev) => ({ ...prev, [m.id]: opt.label }));
                            onSend(`Vybral jsem variantu: ${opt.label}`);
                          }}
                          style={{
                            textAlign: 'left',
                            padding: '8px 10px',
                            borderRadius: 7,
                            borderColor: isPicked
                              ? 'rgba(52, 211, 153, 0.8)'
                              : opt.recommended
                                ? 'rgba(56, 189, 248, 0.65)'
                                : undefined,
                            background: isPicked
                              ? 'rgba(52, 211, 153, 0.16)'
                              : opt.recommended
                                ? 'rgba(56, 189, 248, 0.14)'
                                : undefined,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 2,
                          }}
                        >
                          <span style={{ fontSize: 11.5, fontWeight: 600 }}>
                            {isPicked ? '✅ ' : ''}
                            {opt.recommended ? '⭐ ' : ''}
                            {opt.label}
                          </span>
                          {opt.description && (
                            <span className="muted" style={{ fontSize: 10.5, fontWeight: 400 }}>
                              {opt.description}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            }
          }
          if (m.role === 'tool' && m.toolName === 'Thinking') {
            const firstLine = m.content.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 90) ?? '';
            const isRecent = idx >= messages.length - 6;
            return (
              <details key={m.id} className="thinking-card" open={isRecent}>
                <summary className="row" style={{ gap: 6, cursor: 'pointer', fontSize: 11.5 }}>
                  <Brain size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  <strong>Thinking</strong>
                  {firstLine && (
                    <span className="muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 320 }}>
                      {firstLine}
                    </span>
                  )}
                  <span className="muted" style={{ marginLeft: 'auto', flexShrink: 0 }}>
                    {m.content.length.toLocaleString()} znaků
                  </span>
                </summary>
                <div className="thinking-body">{m.content}</div>
              </details>
            );
          }
          if (m.role === 'tool') {
            return (
              <div key={m.id} className="msg tool">
                <Wrench size={11} style={{ marginRight: 5, verticalAlign: -2 }} />
                <strong>{m.toolName}</strong> — {m.content}
              </div>
            );
          }
          return (
            <div key={m.id} className={`msg ${m.role}`}>
              <div className="msg-meta">
                <span>{m.role === 'user' ? 'Ty' : m.role === 'assistant' ? `${bot.name}` : 'System'}</span>
                <span>
                  {m.provider ? `${m.provider} · ` : ''}
                  {m.model ? `${m.model.split('/').pop()} · ` : ''}
                  {new Date(m.createdAt).toLocaleTimeString('cs-CZ')}
                </span>
              </div>
              {m.content}
              {m.usage && (
                <div className="msg-usage">
                  <span style={{ color: m.usage.costUsd === 0 ? 'var(--ok)' : 'var(--warn)' }}>
                    {m.usage.costUsd === 0 ? 'FREE ($0.00)' : `$${m.usage.costUsd.toFixed(5)}`}
                  </span>
                  <span>
                    {m.usage.inputTokens.toLocaleString()} in / {m.usage.outputTokens.toLocaleString()} out
                  </span>
                  {m.usage.reasoningTokens ? <span>{m.usage.reasoningTokens} think</span> : null}
                </div>
              )}
            </div>
          );
        })}
        {isWorking && (
          <div className="live-activity-card">
            <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
              <div className="row" style={{ gap: 7, minWidth: 0 }}>
                <Loader2 size={13} className="spin" style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <strong style={{ fontSize: 11.5, color: bot.color }}>{bot.name} pracuje…</strong>
                <span className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {bot.currentIntent || 'Zpracovává požadavek…'}
                </span>
              </div>
              <span className="mono muted" style={{ fontSize: 11, flexShrink: 0 }}>
                {elapsedSec.toFixed(1)}s
              </span>
            </div>
            <div className="live-shimmer-bar" />
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="chat-composer">
        {queue.length > 0 && (
          <div className="card" style={{ padding: '6px 9px', marginBottom: 4, borderColor: 'rgba(245, 158, 11, 0.4)', background: 'rgba(245, 158, 11, 0.08)' }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--warn)' }}>
                Fronta zpráv ({queue.length}) — odešle se automaticky po dokončení běhu
              </span>
              <button onClick={onClearQueue} style={{ fontSize: 10.5, padding: '2px 6px' }}>
                Vymazat
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              {queue.map((q, idx) => (
                <div key={`${idx}-${q.slice(0, 12)}`} className="row" style={{ justifyContent: 'space-between', gap: 6, fontSize: 11 }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {idx + 1}. {q}
                  </span>
                  <button
                    onClick={() => onRemoveQueued(idx)}
                    style={{ border: 'none', background: 'transparent', padding: 2, display: 'grid', placeItems: 'center' }}
                    title="Odebrat z fronty"
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
        {attachments.length > 0 && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {attachments.map((att) => (
              <div
                key={att.id}
                className="pill row"
                style={{
                  gap: 6,
                  padding: '3px 8px',
                  borderColor: att.kind === 'asset' ? 'rgba(56, 189, 248, 0.45)' : 'rgba(167, 139, 250, 0.45)',
                }}
                title={att.value}
              >
                {att.preview ? (
                  <img src={att.preview} alt="" style={{ width: 24, height: 16, objectFit: 'cover', borderRadius: 3 }} />
                ) : (
                  <Box size={11} />
                )}
                <span className="mono" style={{ fontSize: 10.5 }}>{att.label}</span>
                <button
                  onClick={() => onRemoveAttachment(att.id)}
                  style={{ border: 'none', background: 'transparent', padding: 0, display: 'grid', placeItems: 'center' }}
                  title="Odebrat z kontextu"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        {chips.length > 0 && (
          <div className="quick-chips">
            {chips.map((c) => (
              <button key={c} className="chip" onClick={() => setDraft(c)}>
                {c}
              </button>
            ))}
          </div>
        )}
        <div className="composer-row">
          <button
            onClick={onCaptureScreenshot}
            title="Zachytí screenshot z UE 5.9 editoru a rovnou ho přiloží do této zprávy jako kontext"
            style={{ height: 44, padding: '0 10px' }}
          >
            <Camera size={15} />
          </button>
          <textarea
            ref={textareaRef}
            value={draft}
            placeholder={
              isWorking
                ? `Bot pracuje… můžeš psát další zprávu do fronty (Enter = Queue, Esc = Stop)`
                : `Napiš zprávu pro @${bot.id}… (Enter odešle, Shift+Enter nový řádek, ↑ poslední prompt)`
            }
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              } else if (e.key === 'ArrowUp' && !draft.trim()) {
                const lastUser = [...messages].reverse().find((m) => m.role === 'user');
                if (lastUser) {
                  e.preventDefault();
                  setDraft(lastUser.content);
                }
              }
            }}
          />
          {isWorking && (
            <button
              className="danger row"
              onClick={onAbort}
              style={{ height: 44 }}
              title="Zastavit aktuální běh bota (klávesa Esc)"
            >
              <Square size={12} />
              <span>Stop</span>
            </button>
          )}
          <button
            className="primary row"
            onClick={submit}
            disabled={!draft.trim()}
            style={{ height: 44 }}
            title={isWorking ? 'Zařadit zprávu do fronty (odešle se automaticky po dokončení)' : 'Odeslat zprávu (Enter)'}
          >
            {isWorking ? <ListPlus size={14} /> : <Send size={14} />}
            <span>{isWorking ? 'Queue' : 'Send'}</span>
          </button>
        </div>
      </div>
    </main>
  );
}
