import React, { useState } from 'react';
import { Sparkles, X, CheckSquare, Square, ShieldCheck, Loader2 } from 'lucide-react';
import type { AppSettings, CapabilityVersion, Conversation } from '../../shared/types.js';

interface Props {
  conversations: Conversation[];
  activeVersion: CapabilityVersion | null;
  settings: AppSettings | null;
  running: boolean;
  onStartEvolve: (selectedIds: string[], goal: string) => Promise<void>;
  onClose: () => void;
}

export const EvolveModal: React.FC<Props> = ({
  conversations,
  activeVersion,
  settings,
  running,
  onStartEvolve,
  onClose,
}) => {
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(conversations.filter((c) => !c.archived && (c.messageCount ?? 0) > 0).map((c) => c.id))
  );
  const [goal, setGoal] = useState('');

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(conversations.map((c) => c.id)));
  const clearAll = () => setSelected(new Set());

  const excludedCount = Math.max(0, conversations.length - selected.size);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[1px] p-4">
      <div
        className="w-full max-w-xl rounded-xl border shadow-xl overflow-hidden flex flex-col max-h-[88vh]"
        style={{ background: 'var(--wh-card)', borderColor: 'var(--wh-border)' }}
      >
        <div
          className="flex items-center justify-between px-6 py-4 border-b"
          style={{ borderColor: 'var(--wh-border)' }}
        >
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4" style={{ color: 'var(--wh-teal)' }} />
            <div>
              <h2 className="text-sm font-semibold">Evolve Project Capabilities</h2>
              <p className="text-[11px]" style={{ color: 'var(--wh-ink-secondary)' }}>
                Select conversations to inspect. Unselected conversations are never exported to the proposer.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-black/5">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-6 space-y-5">
          {/* Conversation Scope Picker */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium">Conversation Scope ({selected.size} selected)</span>
              <div className="flex gap-2 text-[11px]">
                <button onClick={selectAll} className="hover:underline" style={{ color: 'var(--wh-teal)' }}>
                  Select all
                </button>
                <button onClick={clearAll} className="hover:underline" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Clear
                </button>
              </div>
            </div>

            <div
              className="rounded-lg border divide-y max-h-52 overflow-y-auto"
              style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-bg)' }}
            >
              {conversations.length === 0 ? (
                <p className="p-4 text-xs text-center" style={{ color: 'var(--wh-ink-muted)' }}>
                  No conversations in this project yet.
                </p>
              ) : (
                conversations.map((c) => {
                  const isChecked = selected.has(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => toggle(c.id)}
                      className="w-full px-3 py-2.5 flex items-center gap-2.5 text-left hover:bg-black/[0.02]"
                    >
                      {isChecked ? (
                        <CheckSquare className="w-4 h-4 shrink-0" style={{ color: 'var(--wh-teal)' }} />
                      ) : (
                        <Square className="w-4 h-4 shrink-0" style={{ color: 'var(--wh-ink-muted)' }} />
                      )}
                      <span className="text-xs font-medium truncate flex-1">{c.title}</span>
                      <span className="text-[11px] font-mono-code" style={{ color: 'var(--wh-ink-muted)' }}>
                        {c.messageCount ?? 0} msgs
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Optional Goal */}
          <label className="block space-y-1.5">
            <span className="text-xs font-medium">Optional Evolution Goal</span>
            <textarea
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              rows={2}
              placeholder="e.g., Standardize experiment comparison tables and explicitly flag missing values as MISSING"
              className="w-full rounded-lg border px-3 py-2 text-xs bg-white resize-none focus:outline-none focus:border-[#2d6a6a]"
              style={{ borderColor: 'var(--wh-border)' }}
            />
          </label>

          {/* Transparent Read Scope & Budget Card */}
          <div
            className="p-3.5 rounded-lg border text-[11px] space-y-1"
            style={{ background: 'var(--wh-teal-soft)', borderColor: '#cfe1e1', color: 'var(--wh-ink)' }}
          >
            <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--wh-teal)' }}>
              <ShieldCheck className="w-3.5 h-3.5" />
              Isolated Read Scope & Budget
            </div>
            <p>
              Base version: <strong>{activeVersion ? `v${activeVersion.versionNum}` : 'v0 (baseline)'}</strong> ·
              Scope: <strong>{selected.size} included</strong>, {excludedCount} excluded (secrets auto-redacted)
            </p>
            {settings && (
              <p style={{ color: 'var(--wh-ink-secondary)' }}>
                Engine: <span className="font-mono-code">{settings.proposer.mode}</span> · Max budget:{' '}
                <span className="font-mono-code">${settings.proposer.maxBudgetUsd.toFixed(2)}</span> · Timeout:{' '}
                <span className="font-mono-code">{settings.proposer.maxSeconds}s</span>
              </p>
            )}
          </div>
        </div>

        <div
          className="px-6 py-3.5 border-t flex items-center justify-end gap-2"
          style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-surface)' }}
        >
          <button
            onClick={onClose}
            disabled={running}
            className="px-3.5 py-2 rounded-lg text-xs font-medium border bg-white hover:bg-black/[0.03]"
            style={{ borderColor: 'var(--wh-border)' }}
          >
            Cancel
          </button>
          <button
            onClick={() => void onStartEvolve(Array.from(selected), goal)}
            disabled={running || selected.size === 0}
            className="px-4 py-2 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50"
            style={{ background: 'var(--wh-teal)' }}
          >
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {running ? 'Analyzing Conversations...' : 'Generate Candidate Capabilities'}
          </button>
        </div>
      </div>
    </div>
  );
};
