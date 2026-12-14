import React, { useState } from 'react';
import { X, Cpu, Sparkles, ShieldAlert, Activity, CheckCircle2, XCircle } from 'lucide-react';
import type { AppSettings, LLMProvider, ProposerMode } from '../../shared/types.js';
import { api } from '../api.js';

interface Props {
  settings: AppSettings;
  claudeDetected: boolean;
  onSave: (patch: Partial<AppSettings>) => Promise<void>;
  onClose: () => void;
}

export const SettingsModal: React.FC<Props> = ({ settings, claudeDetected, onSave, onClose }) => {
  const [inner, setInner] = useState({ ...settings.inner });
  const [proposer, setProposer] = useState({ ...settings.proposer });
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [diag, setDiag] = useState<{
    inner: { ok: boolean; detail: string };
    proposer: { ok: boolean; detail: string };
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const handleTest = async () => {
    setTesting(true);
    setErr(null);
    try {
      await onSave({ inner, proposer });
      const res = await api.testSettings();
      setDiag(res);
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      await onSave({ inner, proposer });
      onClose();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[1px] p-4">
      <div
        className="w-full max-w-2xl rounded-xl border shadow-xl overflow-hidden flex flex-col max-h-[90vh]"
        style={{ background: 'var(--wh-card)', borderColor: 'var(--wh-border)' }}
      >
        <div
          className="flex items-center justify-between px-6 py-4 border-b"
          style={{ borderColor: 'var(--wh-border)' }}
        >
          <div>
            <h2 className="text-base font-semibold tracking-tight">Model & Harness Settings</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--wh-ink-secondary)' }}>
              Two independent engines: Inner Freehand executor and Outer Claude Code proposer.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-black/5 transition-colors"
            aria-label="Close settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-6 space-y-6">
          {err && (
            <div
              className="px-3.5 py-2.5 rounded-lg text-xs border"
              style={{
                background: 'var(--wh-red-soft)',
                color: 'var(--wh-red)',
                borderColor: '#e8c4c4',
              }}
            >
              {err}
            </div>
          )}

          {/* Inner Executor */}
          <section className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Cpu className="w-4 h-4" style={{ color: 'var(--wh-teal)' }} />
              <span>Inner Executor (Freehand Harness)</span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs">
                <span className="block mb-1 font-medium" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Provider
                </span>
                <select
                  value={inner.provider}
                  onChange={(e) => {
                    const p = e.target.value as LLMProvider;
                    setInner((prev) => ({
                      ...prev,
                      provider: p,
                      baseUrl:
                        p === 'anthropic'
                          ? 'https://api.anthropic.com'
                          : p === 'mock-scripted'
                            ? 'local://test-mock'
                            : 'https://api.openai.com/v1',
                      model:
                        p === 'anthropic'
                          ? 'claude-3-5-sonnet-latest'
                          : p === 'mock-scripted'
                            ? 'mock-scripted-v1'
                            : 'gpt-4o-mini',
                    }));
                  }}
                  className="w-full rounded-lg border px-3 py-2 text-xs bg-white"
                  style={{ borderColor: 'var(--wh-border)' }}
                >
                  <option value="openai">OpenAI-compatible API</option>
                  <option value="anthropic">Anthropic Messages API</option>
                  <option value="mock-scripted">[TEST MOCK] Scripted Offline Model</option>
                </select>
              </label>

              <label className="block text-xs">
                <span className="block mb-1 font-medium" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Model Name
                </span>
                <input
                  value={inner.model}
                  onChange={(e) => setInner({ ...inner, model: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 text-xs bg-white"
                  style={{ borderColor: 'var(--wh-border)' }}
                  placeholder="gpt-4o-mini / claude-3-5-sonnet-latest"
                />
              </label>

              <label className="block text-xs">
                <span className="block mb-1 font-medium" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Base URL
                </span>
                <input
                  value={inner.baseUrl}
                  onChange={(e) => setInner({ ...inner, baseUrl: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 text-xs bg-white font-mono-code"
                  style={{ borderColor: 'var(--wh-border)' }}
                />
              </label>

              <label className="block text-xs">
                <span className="block mb-1 font-medium" style={{ color: 'var(--wh-ink-secondary)' }}>
                  API Key
                </span>
                <input
                  type="password"
                  value={inner.apiKey}
                  onChange={(e) => setInner({ ...inner, apiKey: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 text-xs bg-white font-mono-code"
                  style={{ borderColor: 'var(--wh-border)' }}
                  placeholder="sk-..."
                />
              </label>
            </div>

            {inner.provider === 'mock-scripted' && (
              <div
                className="flex items-start gap-2 px-3 py-2 rounded-lg text-xs"
                style={{ background: 'var(--wh-amber-soft)', color: 'var(--wh-amber)' }}
              >
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  <strong>Test-only Mock Mode:</strong> Uses deterministic scripted shell turns for offline testing and
                  acceptance verification. Switch to OpenAI-compatible or Anthropic for real model usage.
                </span>
              </div>
            )}

            <div className="grid grid-cols-4 gap-3 pt-1">
              <label className="block text-xs">
                <span className="block mb-1" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Compaction (tok)
                </span>
                <input
                  type="number"
                  value={inner.compactionThresholdTokens}
                  onChange={(e) => setInner({ ...inner, compactionThresholdTokens: Number(e.target.value) })}
                  className="w-full rounded-lg border px-2.5 py-1.5 text-xs bg-white"
                  style={{ borderColor: 'var(--wh-border)' }}
                />
              </label>
              <label className="block text-xs">
                <span className="block mb-1" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Max Turns
                </span>
                <input
                  type="number"
                  value={inner.maxTurnsPerRun}
                  onChange={(e) => setInner({ ...inner, maxTurnsPerRun: Number(e.target.value) })}
                  className="w-full rounded-lg border px-2.5 py-1.5 text-xs bg-white"
                  style={{ borderColor: 'var(--wh-border)' }}
                />
              </label>
              <label className="block text-xs">
                <span className="block mb-1" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Cmd Timeout (s)
                </span>
                <input
                  type="number"
                  value={inner.defaultCommandTimeoutSec}
                  onChange={(e) => setInner({ ...inner, defaultCommandTimeoutSec: Number(e.target.value) })}
                  className="w-full rounded-lg border px-2.5 py-1.5 text-xs bg-white"
                  style={{ borderColor: 'var(--wh-border)' }}
                />
              </label>
              <label className="block text-xs">
                <span className="block mb-1" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Cost Cap ($)
                </span>
                <input
                  type="number"
                  step="0.1"
                  value={inner.maxCostUsdPerRun}
                  onChange={(e) => setInner({ ...inner, maxCostUsdPerRun: Number(e.target.value) })}
                  className="w-full rounded-lg border px-2.5 py-1.5 text-xs bg-white"
                  style={{ borderColor: 'var(--wh-border)' }}
                />
              </label>
            </div>
          </section>

          <hr style={{ borderColor: 'var(--wh-border)' }} />

          {/* Outer Proposer */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Sparkles className="w-4 h-4" style={{ color: 'var(--wh-teal)' }} />
                <span>Outer Proposer (Evolution Engine)</span>
              </div>
              <span
                className="text-[11px] px-2 py-0.5 rounded-full"
                style={{
                  background: claudeDetected ? 'var(--wh-green-soft)' : 'var(--wh-surface)',
                  color: claudeDetected ? 'var(--wh-green)' : 'var(--wh-ink-secondary)',
                }}
              >
                {claudeDetected ? 'Claude Code CLI detected' : 'Claude CLI not in PATH'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs">
                <span className="block mb-1 font-medium" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Proposer Mode
                </span>
                <select
                  value={proposer.mode}
                  onChange={(e) => setProposer({ ...proposer, mode: e.target.value as ProposerMode })}
                  className="w-full rounded-lg border px-3 py-2 text-xs bg-white"
                  style={{ borderColor: 'var(--wh-border)' }}
                >
                  <option value="claude-cli">Claude Code CLI (headless stream-json)</option>
                  <option value="api-fallback">Direct API Fallback (Anthropic / OpenAI)</option>
                  <option value="mock-proposer">[TEST MOCK] Offline Evolution Proposer</option>
                  <option value="disabled">Disabled</option>
                </select>
              </label>

              <label className="block text-xs">
                <span className="block mb-1 font-medium" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Claude Binary / Model
                </span>
                <input
                  value={proposer.mode === 'claude-cli' ? proposer.claudePath : proposer.model}
                  onChange={(e) =>
                    setProposer(
                      proposer.mode === 'claude-cli'
                        ? { ...proposer, claudePath: e.target.value }
                        : { ...proposer, model: e.target.value }
                    )
                  }
                  className="w-full rounded-lg border px-3 py-2 text-xs bg-white font-mono-code"
                  style={{ borderColor: 'var(--wh-border)' }}
                />
              </label>

              <label className="block text-xs">
                <span className="block mb-1 font-medium" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Proposer Budget ($)
                </span>
                <input
                  type="number"
                  step="0.1"
                  value={proposer.maxBudgetUsd}
                  onChange={(e) => setProposer({ ...proposer, maxBudgetUsd: Number(e.target.value) })}
                  className="w-full rounded-lg border px-3 py-2 text-xs bg-white"
                  style={{ borderColor: 'var(--wh-border)' }}
                />
              </label>

              <label className="block text-xs">
                <span className="block mb-1 font-medium" style={{ color: 'var(--wh-ink-secondary)' }}>
                  Proposer Timeout (s)
                </span>
                <input
                  type="number"
                  value={proposer.maxSeconds}
                  onChange={(e) => setProposer({ ...proposer, maxSeconds: Number(e.target.value) })}
                  className="w-full rounded-lg border px-3 py-2 text-xs bg-white"
                  style={{ borderColor: 'var(--wh-border)' }}
                />
              </label>
            </div>
          </section>

          {diag && (
            <div
              className="p-3.5 rounded-lg border space-y-2 text-xs"
              style={{ background: 'var(--wh-bg)', borderColor: 'var(--wh-border)' }}
            >
              <div className="flex items-start gap-2">
                {diag.inner.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--wh-green)' }} />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--wh-red)' }} />
                )}
                <div>
                  <strong>Inner Executor:</strong> {diag.inner.detail}
                </div>
              </div>
              <div className="flex items-start gap-2">
                {diag.proposer.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--wh-green)' }} />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--wh-red)' }} />
                )}
                <div>
                  <strong>Outer Proposer:</strong> {diag.proposer.detail}
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-2">
            <button
              type="button"
              onClick={() => void handleTest()}
              disabled={testing}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border bg-white hover:bg-black/5 transition-colors disabled:opacity-60"
              style={{ borderColor: 'var(--wh-border)' }}
            >
              <Activity className="w-3.5 h-3.5" style={{ color: 'var(--wh-teal)' }} />
              {testing ? 'Testing Connectivity...' : 'Save & Test Connectivity'}
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg text-xs font-medium border hover:bg-black/5 transition-colors"
                style={{ borderColor: 'var(--wh-border)' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-lg text-xs font-medium text-white transition-colors disabled:opacity-60"
                style={{ background: 'var(--wh-teal)' }}
              >
                {saving ? 'Saving...' : 'Save Settings'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
