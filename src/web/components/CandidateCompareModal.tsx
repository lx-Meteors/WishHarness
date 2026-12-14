import React, { useState } from 'react';
import {
  X,
  Check,
  Trash2,
  AlertTriangle,
  Quote,
  Sparkles,
  FlaskConical,
  Loader2,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import type { ProposalRecord, TrialRunRecord, TrialSideResult } from '../../shared/types.js';

export interface CapabilityDiffViewItem {
  key: string;
  action: 'add' | 'revise' | 'merge' | 'remove';
  name: string;
  type: 'rule' | 'skill' | 'script';
  before: { name: string; applicableWhen: string; content: string; scriptCode?: string | null } | null;
  after: { name: string; applicableWhen: string; content: string; scriptCode?: string | null } | null;
  reason: string;
  evidence: Array<{ conversationId: string; conversationTitle?: string; excerpt: string }>;
}

interface Props {
  proposal: ProposalRecord;
  diff: CapabilityDiffViewItem[];
  trials: TrialRunRecord[];
  runningTrial: boolean;
  onRunTrial: (proposalId: string, customPrompt?: string) => Promise<void>;
  onApply: (proposalId: string) => Promise<void>;
  onReject: (proposalId: string) => Promise<void>;
  onClose: () => void;
  onJumpConversation?: (conversationId: string) => void;
}

const TrialSideCard: React.FC<{ side: TrialSideResult; highlight?: boolean }> = ({ side, highlight }) => (
  <div
    className="p-3.5 rounded-xl border space-y-2.5 text-xs"
    style={{
      borderColor: highlight ? '#cfe1e1' : 'var(--wh-border)',
      background: highlight ? 'var(--wh-teal-soft)' : 'var(--wh-bg)',
    }}
  >
    <div className="flex items-center justify-between gap-2">
      <span className="font-semibold">{side.label}</span>
      <span className="text-[10px] font-mono-code" style={{ color: 'var(--wh-ink-secondary)' }}>
        {side.durationMs}ms · {side.toolCalls} tools · ${side.costUsd.toFixed(4)}
      </span>
    </div>

    <div className="space-y-1">
      {side.checks.map((chk, idx) => (
        <div key={idx} className="flex items-start gap-1.5 text-[11px]">
          {chk.passed ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--wh-green)' }} />
          ) : (
            <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--wh-red)' }} />
          )}
          <div>
            <span className="font-medium">{chk.name}</span>
            <span className="ml-1" style={{ color: 'var(--wh-ink-secondary)' }}>
              — {chk.detail}
            </span>
          </div>
        </div>
      ))}
    </div>

    {side.artifacts.length > 0 && (
      <div className="space-y-1">
        <p className="text-[10px] font-semibold uppercase" style={{ color: 'var(--wh-ink-muted)' }}>
          Artifact Preview ({side.artifacts[0].path})
        </p>
        <pre
          className="p-2 rounded-lg border text-[10px] font-mono-code max-h-36 overflow-auto whitespace-pre-wrap bg-white"
          style={{ borderColor: 'var(--wh-border)' }}
        >
          {side.artifacts[0].preview}
        </pre>
      </div>
    )}
  </div>
);

export const CandidateCompareModal: React.FC<Props> = ({
  proposal,
  diff,
  trials,
  runningTrial,
  onRunTrial,
  onApply,
  onReject,
  onClose,
  onJumpConversation,
}) => {
  const [customPrompt, setCustomPrompt] = useState('');
  const canDecide = proposal.status === 'ready';
  const latestTrial = trials[0] || null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[1px] p-4">
      <div
        className="w-full max-w-5xl rounded-xl border shadow-xl overflow-hidden flex flex-col max-h-[92vh]"
        style={{ background: 'var(--wh-card)', borderColor: 'var(--wh-border)' }}
      >
        {/* Header */}
        <div
          className="px-6 py-4 border-b flex items-center justify-between gap-4"
          style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-surface)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--wh-teal)' }} />
              <h2 className="text-sm font-semibold truncate">Candidate Capability Proposal</h2>
              <span
                className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-medium"
                style={{
                  background:
                    proposal.status === 'ready' || proposal.status === 'applied'
                      ? 'var(--wh-green-soft)'
                      : proposal.status === 'failed' || proposal.status === 'unconfigured'
                        ? 'var(--wh-red-soft)'
                        : 'var(--wh-amber-soft)',
                  color:
                    proposal.status === 'ready' || proposal.status === 'applied'
                      ? 'var(--wh-green)'
                      : proposal.status === 'failed' || proposal.status === 'unconfigured'
                        ? 'var(--wh-red)'
                        : 'var(--wh-amber)',
                }}
              >
                {proposal.status}
              </span>
            </div>
            <p className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--wh-ink-secondary)' }}>
              {proposal.readScopeSummary} · Engine: <span className="font-mono-code">{proposal.proposerEngine}</span>
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-black/5">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {(proposal.status === 'unconfigured' || proposal.status === 'failed' || proposal.status === 'insufficient_history') && (
            <div
              className="p-4 rounded-xl border flex items-start gap-2.5 text-xs"
              style={{
                background: proposal.status === 'insufficient_history' ? 'var(--wh-amber-soft)' : 'var(--wh-red-soft)',
                borderColor: proposal.status === 'insufficient_history' ? '#e6cf99' : '#e8c4c4',
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">
                  {proposal.status === 'unconfigured'
                    ? 'Outer Proposer Not Configured'
                    : proposal.status === 'insufficient_history'
                      ? 'Not Enough History Yet'
                      : 'Proposal Generation Failed'}
                </p>
                <p style={{ color: 'var(--wh-ink-secondary)' }}>
                  {proposal.errorMessage || proposal.problem || 'Unable to generate candidate capabilities.'}
                </p>
              </div>
            </div>
          )}

          {proposal.problem && (
            <div className="grid md:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl border" style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-bg)' }}>
                <p className="text-[10px] font-semibold uppercase tracking-wider mb-1" style={{ color: 'var(--wh-ink-muted)' }}>
                  Observed Pattern / Problem
                </p>
                <p className="text-xs leading-relaxed">{proposal.problem}</p>
              </div>
              <div className="p-3.5 rounded-xl border" style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-bg)' }}>
                <p className="text-[10px] font-semibold uppercase tracking-wider mb-1" style={{ color: 'var(--wh-ink-muted)' }}>
                  Evolution Rationale
                </p>
                <p className="text-xs leading-relaxed">{proposal.rationale}</p>
              </div>
            </div>
          )}

          {/* Sandboxed A/B Trial Runner Section */}
          {diff.length > 0 && (
            <section
              className="p-4 rounded-xl border space-y-3"
              style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-surface)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FlaskConical className="w-4 h-4" style={{ color: 'var(--wh-teal)' }} />
                  <h3 className="text-xs font-semibold">Sandboxed A/B Trial (Isolated Workspace Snapshot)</h3>
                  {latestTrial?.comparison && (
                    <span
                      className="text-[10px] uppercase px-2 py-0.5 rounded-full font-semibold"
                      style={{
                        background:
                          latestTrial.comparison.verdict === 'improved'
                            ? 'var(--wh-green-soft)'
                            : latestTrial.comparison.verdict === 'regressed'
                              ? 'var(--wh-red-soft)'
                              : 'var(--wh-amber-soft)',
                        color:
                          latestTrial.comparison.verdict === 'improved'
                            ? 'var(--wh-green)'
                            : latestTrial.comparison.verdict === 'regressed'
                              ? 'var(--wh-red)'
                              : 'var(--wh-amber)',
                      }}
                    >
                      {latestTrial.comparison.verdict}
                    </span>
                  )}
                  {latestTrial?.isSingleCase && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-black/5">
                      Single-case ({latestTrial.caseSource})
                    </span>
                  )}
                  {!latestTrial && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-black/5">Pending trial</span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <input
                    value={customPrompt}
                    onChange={(e) => setCustomPrompt(e.target.value)}
                    placeholder="Optional custom trial prompt (defaults to holdout)"
                    className="w-64 rounded-lg border px-2.5 py-1.5 text-[11px] bg-white"
                    style={{ borderColor: 'var(--wh-border)' }}
                  />
                  <button
                    onClick={() => void onRunTrial(proposal.id, customPrompt || undefined)}
                    disabled={runningTrial}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50"
                    style={{ background: 'var(--wh-teal)' }}
                  >
                    {runningTrial ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FlaskConical className="w-3.5 h-3.5" />
                    )}
                    {runningTrial ? 'Running Trial...' : 'Run A/B Trial'}
                  </button>
                </div>
              </div>

              {latestTrial && latestTrial.baselineResult && latestTrial.candidateResult ? (
                <div className="space-y-2.5">
                  <p className="text-xs" style={{ color: 'var(--wh-ink-secondary)' }}>
                    <strong>Verdict:</strong> {latestTrial.comparison?.summary} · Prompt:{' '}
                    <span className="italic">“{latestTrial.inputPrompt}”</span>
                  </p>
                  <div className="grid md:grid-cols-2 gap-3">
                    <TrialSideCard side={latestTrial.baselineResult} />
                    <TrialSideCard side={latestTrial.candidateResult} highlight />
                  </div>
                </div>
              ) : (
                <p className="text-[11px]" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Runs Baseline vs Candidate simultaneously in two isolated temp snapshots with scrubbed secrets and blocked network proxy variables. Your live project folder is never modified.
                </p>
              )}
            </section>
          )}

          {/* Capability Diff Cards */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--wh-ink-muted)' }}>
              Proposed Capability Diff ({diff.length})
            </h3>
            {diff.map((item) => (
              <div
                key={`${item.action}_${item.key}`}
                className="rounded-xl border overflow-hidden"
                style={{ borderColor: 'var(--wh-border)' }}
              >
                <div
                  className="px-4 py-2.5 flex items-center justify-between gap-2 border-b"
                  style={{ background: 'var(--wh-surface)', borderColor: 'var(--wh-border)' }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="text-[10px] font-mono-code uppercase px-1.5 py-0.5 rounded font-semibold"
                      style={{
                        background:
                          item.action === 'add'
                            ? 'var(--wh-green-soft)'
                            : item.action === 'remove'
                              ? 'var(--wh-red-soft)'
                              : 'var(--wh-amber-soft)',
                        color:
                          item.action === 'add'
                            ? 'var(--wh-green)'
                            : item.action === 'remove'
                              ? 'var(--wh-red)'
                              : 'var(--wh-amber)',
                      }}
                    >
                      {item.action}
                    </span>
                    <span className="text-xs font-semibold truncate">{item.name}</span>
                    <span className="text-[11px] font-mono-code" style={{ color: 'var(--wh-ink-muted)' }}>
                      {item.key}
                    </span>
                  </div>
                  <span
                    className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded"
                    style={{ background: 'var(--wh-teal-soft)', color: 'var(--wh-teal)' }}
                  >
                    {item.type}
                  </span>
                </div>

                <div className="p-4 space-y-3 bg-white">
                  <div className="grid md:grid-cols-2 gap-3">
                    <div
                      className="p-3 rounded-lg border text-xs space-y-1"
                      style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-bg)' }}
                    >
                      <p className="text-[10px] font-semibold uppercase" style={{ color: 'var(--wh-ink-muted)' }}>
                        Before (Current Active)
                      </p>
                      {item.before ? (
                        <p className="leading-relaxed whitespace-pre-wrap">{item.before.content}</p>
                      ) : (
                        <p className="italic" style={{ color: 'var(--wh-ink-muted)' }}>
                          (New capability — not present in active version)
                        </p>
                      )}
                    </div>
                    <div
                      className="p-3 rounded-lg border text-xs space-y-1"
                      style={{ borderColor: '#cfe1e1', background: 'var(--wh-teal-soft)' }}
                    >
                      <p className="text-[10px] font-semibold uppercase" style={{ color: 'var(--wh-teal)' }}>
                        After (Candidate)
                      </p>
                      {item.after ? (
                        <>
                          <p className="text-[11px]" style={{ color: 'var(--wh-ink-secondary)' }}>
                            <strong>When:</strong> {item.after.applicableWhen}
                          </p>
                          <p className="leading-relaxed whitespace-pre-wrap">{item.after.content}</p>
                          {item.after.scriptCode && (
                            <pre className="mt-2 p-2 rounded bg-white text-[10px] font-mono-code overflow-x-auto max-h-40">
                              {item.after.scriptCode}
                            </pre>
                          )}
                        </>
                      ) : (
                        <p className="italic" style={{ color: 'var(--wh-red)' }}>
                          (Removed)
                        </p>
                      )}
                    </div>
                  </div>

                  {item.evidence.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <p className="text-[10px] font-semibold uppercase flex items-center gap-1" style={{ color: 'var(--wh-ink-muted)' }}>
                        <Quote className="w-3 h-3" /> Evidence Citations
                      </p>
                      <div className="space-y-1">
                        {item.evidence.map((ev, i) => (
                          <button
                            key={i}
                            onClick={() => onJumpConversation?.(ev.conversationId)}
                            className="w-full text-left px-3 py-1.5 rounded-lg border text-[11px] hover:border-[#2d6a6a] transition-colors flex items-baseline gap-2"
                            style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-bg)' }}
                          >
                            <span className="font-mono-code text-[10px] shrink-0" style={{ color: 'var(--wh-teal)' }}>
                              {ev.conversationTitle || ev.conversationId}
                            </span>
                            <span className="truncate" style={{ color: 'var(--wh-ink-secondary)' }}>
                              “{ev.excerpt}”
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer Actions */}
        <div
          className="px-6 py-3.5 border-t flex items-center justify-between"
          style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-surface)' }}
        >
          <span className="text-[11px] font-mono-code" style={{ color: 'var(--wh-ink-muted)' }}>
            {proposal.usage?.durationMs ? `${proposal.usage.durationMs}ms` : ''}
            {proposal.usage?.costUsd !== undefined ? ` · $${proposal.usage.costUsd.toFixed(4)}` : ''}
          </span>
          <div className="flex items-center gap-2">
            {canDecide && (
              <>
                <button
                  onClick={() => void onReject(proposal.id)}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium border bg-white hover:bg-black/[0.03] flex items-center gap-1.5"
                  style={{ borderColor: 'var(--wh-border)', color: 'var(--wh-red)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Discard
                </button>
                <button
                  onClick={() => void onApply(proposal.id)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-white flex items-center gap-1.5"
                  style={{ background: 'var(--wh-teal)' }}
                >
                  <Check className="w-3.5 h-3.5" />
                  Apply as New Version
                </button>
              </>
            )}
            {!canDecide && (
              <button
                onClick={onClose}
                className="px-4 py-2 rounded-lg text-xs font-medium border bg-white"
                style={{ borderColor: 'var(--wh-border)' }}
              >
                Close
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
