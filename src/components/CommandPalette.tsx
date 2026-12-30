import { useEffect, useMemo, useRef, useState } from 'react';
import { Command, Search } from 'lucide-react';
import type { BotProfile, ProviderMode } from '../types';

export interface PaletteAction {
  id: string;
  group: string;
  label: string;
  hint?: string;
  run: () => void;
}

interface CommandPaletteProps {
  bots: BotProfile[];
  onlyFree: boolean;
  onSelectBot: (botId: string) => void;
  onChangeProvider: (mode: ProviderMode) => void;
  onToggleOnlyFree: (val: boolean) => void;
  onOpenSettings: () => void;
  onSyncGlobal: () => void;
  onScanProject: () => void;
  onClose: () => void;
}

export function CommandPalette({
  bots,
  onlyFree,
  onSelectBot,
  onChangeProvider,
  onToggleOnlyFree,
  onOpenSettings,
  onSyncGlobal,
  onScanProject,
  onClose,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const actions = useMemo<PaletteAction[]>(() => {
    const botActions: PaletteAction[] = bots.map((b) => ({
      id: `bot:${b.id}`,
      group: 'Tým botů',
      label: `${b.avatarEmoji} ${b.name} (@${b.id})`,
      hint: b.specialty,
      run: () => onSelectBot(b.id),
    }));

    const providerActions: PaletteAction[] = (
      [
        ['auto', 'Auto routing (podle modelu)'],
        ['opencode', 'OpenCode v2 (FREE modely + MCP)'],
        ['nvidia', 'NVIDIA Build NIM (DEV FREE)'],
        ['openrouter', 'OpenRouter (:free modely)'],
        ['ollama', 'Ollama (Lokální offline ∞)'],
        ['claude-code', 'Claude Code (Předplatné Pro/Max)'],
        ['codex', 'OpenAI Codex (Předplatné ChatGPT)'],
      ] as Array<[ProviderMode, string]>
    ).map(([mode, label]) => ({
      id: `prov:${mode}`,
      group: 'Provider',
      label: `Přepnout na: ${label}`,
      run: () => onChangeProvider(mode),
    }));

    const quick: PaletteAction[] = [
      {
        id: 'toggle:free',
        group: 'Akce',
        label: onlyFree ? 'Zobrazit i placené modely' : 'Filtrovat jen FREE / SUB modely',
        run: () => onToggleOnlyFree(!onlyFree),
      },
      { id: 'open:settings', group: 'Akce', label: 'Otevřít Settings', hint: 'API klíče, MCP, Handoff', run: onOpenSettings },
      { id: 'sync:global', group: 'Akce', label: 'Sync ~/.config/opencode/opencode.json', run: onSyncGlobal },
      { id: 'scan:ue', group: 'Akce', label: 'Rescan UE 5.9 projekt', run: onScanProject },
    ];

    return [...botActions, ...quick, ...providerActions];
  }, [bots, onlyFree, onSelectBot, onChangeProvider, onToggleOnlyFree, onOpenSettings, onSyncGlobal, onScanProject]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) => `${a.group} ${a.label} ${a.hint ?? ''}`.toLowerCase().includes(q));
  }, [actions, query]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  const execute = (a: PaletteAction | undefined) => {
    if (!a) return;
    a.run();
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ alignItems: 'start', paddingTop: '12vh' }}>
      <div className="modal" style={{ width: 'min(540px, 92vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', gap: 8 }}>
          <Search size={15} className="muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Hledat bota, providera, akci… (Esc zavře)"
            style={{ flex: 1, border: 'none', background: 'transparent', padding: '4px 0' }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setCursor((c) => Math.min(c + 1, Math.max(0, filtered.length - 1)));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setCursor((c) => Math.max(c - 1, 0));
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                execute(filtered[cursor]);
              }
            }}
          />
          <span className="pill mono" style={{ fontSize: 10 }}>
            <Command size={10} />K
          </span>
        </div>

        <div className="scroll" style={{ maxHeight: 360, padding: 8 }}>
          {filtered.length === 0 ? (
            <div className="muted" style={{ padding: 14, textAlign: 'center' }}>
              Nic nenalezeno.
            </div>
          ) : (
            filtered.map((a, idx) => (
              <div
                key={a.id}
                className="row-between"
                onMouseEnter={() => setCursor(idx)}
                onClick={() => execute(a)}
                style={{
                  padding: '8px 10px',
                  borderRadius: 7,
                  cursor: 'pointer',
                  background: idx === cursor ? 'var(--bg-3)' : 'transparent',
                  border: idx === cursor ? '1px solid var(--border-strong)' : '1px solid transparent',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 12.5 }}>{a.label}</div>
                  {a.hint && (
                    <div className="muted" style={{ fontSize: 10.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {a.hint}
                    </div>
                  )}
                </div>
                <span className="pill" style={{ fontSize: 10 }}>{a.group}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
