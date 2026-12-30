import { Lock } from 'lucide-react';
import type { BotProfile, ResourceLock } from '../types';

interface BotRosterProps {
  bots: BotProfile[];
  locks: ResourceLock[];
  selectedBotId: string;
  onSelect: (botId: string) => void;
}

export function BotRoster({ bots, locks, selectedBotId, onSelect }: BotRosterProps) {
  return (
    <aside className="pane pane-left">
      <div className="pane-header">
        <span className="pane-title">Virtual Studio ({bots.length})</span>
        <span className="muted mono" style={{ fontSize: 10.5 }}>
          {locks.length} lock{locks.length === 1 ? '' : 's'}
        </span>
      </div>
      <div className="scroll">
        {bots.map((bot) => {
          const botLocks = locks.filter((l) => l.ownerBotId === bot.id);
          const shortModel = bot.model.split('/').pop() ?? bot.model;
          return (
            <div
              key={bot.id}
              className={`bot-card ${selectedBotId === bot.id ? 'active' : ''}`}
              onClick={() => onSelect(bot.id)}
              title={`${bot.name} (@${bot.id}) — ${bot.specialty}\nRežim: ${bot.permissionMode === 'plan' ? 'Plan (jen čtení)' : 'Agent (exekuce)'}\nModel: ${bot.model}\nToolsets: ${bot.toolsets.join(', ')}`}
            >
              <div className="bot-card-top">
                <div className="bot-avatar" style={{ borderColor: `${bot.color}66` }}>
                  {bot.avatarEmoji}
                </div>
                <div className="bot-meta">
                  <div className="bot-name">
                    <span style={{ color: bot.color }}>{bot.name}</span>
                    <span className={`state-badge ${bot.state}`}>{bot.state}</span>
                  </div>
                  <div className="bot-role">{bot.role}</div>
                </div>
              </div>
              <div className="bot-intent" title={bot.currentIntent}>
                {bot.currentIntent}
              </div>
              <div className="bot-tags">
                <span title={bot.model}>@{bot.id} · {shortModel}</span>
                {botLocks.length > 0 && (
                  <span className="row" style={{ color: '#fcd34d', gap: 3 }}>
                    <Lock size={10} />
                    {botLocks.length}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
