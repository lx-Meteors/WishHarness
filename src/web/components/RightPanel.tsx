import React, { useState } from 'react';
import {
  FileText,
  Folder,
  GitCompare,
  Sparkles,
  History,
  CheckCircle2,
  RefreshCw,
  Download,
  Upload,
  ShieldCheck,
} from 'lucide-react';
import type {
  CapabilityVersion,
  FileDiffEntry,
  ProposalRecord,
  WorkspaceFileEntry,
} from '../../shared/types.js';
import { api } from '../api.js';
import { ArtifactPreviewModal } from './ArtifactPreviewModal.js';

interface Props {
  projectId: string | null;
  files: WorkspaceFileEntry[];
  diffs: FileDiffEntry[];
  activeVersion: CapabilityVersion | null;
  versions: CapabilityVersion[];
  proposals: ProposalRecord[];
  onRefreshWorkspace: () => void;
  onInspectProposal: (proposalId: string) => void;
  onToggleCapability: (capabilityId: string, enabled: boolean) => Promise<void>;
  onRollbackVersion: (versionId: string | null) => Promise<void>;
}

export const RightPanel: React.FC<Props> = ({
  projectId,
  files,
  diffs,
  activeVersion,
  versions,
  proposals,
  onRefreshWorkspace,
  onInspectProposal,
  onToggleCapability,
  onRollbackVersion,
}) => {
  const [section, setSection] = useState<'capabilities' | 'workspace'>('capabilities');
  const [capTab, setCapTab] = useState<'enabled' | 'candidates' | 'history'>('enabled');
  const [wsTab, setWsTab] = useState<'files' | 'diffs'>('files');
  const [previewFile, setPreviewFile] = useState<{ path: string; content: string; truncated: boolean } | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [importErr, setImportErr] = useState<string | null>(null);

  const handleExport = async () => {
    if (!projectId) return;
    try {
      const { pack } = await api.exportCapabilityPack(projectId);
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `wishharness-pack-${projectId}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  };

  const handleImportSubmit = async () => {
    if (!projectId) return;
    setImportErr(null);
    try {
      const parsed = JSON.parse(importJson);
      await api.importCapabilityPack(projectId, parsed, importMode);
      setShowImport(false);
      setImportJson('');
      onRefreshWorkspace();
    } catch (err) {
      setImportErr((err as Error).message);
    }
  };

  const openFile = async (relPath: string) => {
    if (!projectId) return;
    try {
      const res = await api.readWorkspaceFile(projectId, relPath);
      setPreviewFile(res.file);
    } catch {
      // ignore
    }
  };

  return (
    <aside
      className="w-80 shrink-0 border-l flex flex-col h-full overflow-hidden"
      style={{ background: 'var(--wh-surface)', borderColor: 'var(--wh-border)' }}
    >
      {/* Top Section Switcher */}
      <div className="flex border-b px-2 pt-2 gap-1" style={{ borderColor: 'var(--wh-border)' }}>
        <button
          onClick={() => setSection('capabilities')}
          className="flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-t-lg transition-colors"
          style={{
            background: section === 'capabilities' ? 'var(--wh-card)' : 'transparent',
            color: section === 'capabilities' ? 'var(--wh-ink)' : 'var(--wh-ink-secondary)',
          }}
        >
          <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--wh-teal)' }} />
          Capabilities
        </button>
        <button
          onClick={() => setSection('workspace')}
          className="flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-t-lg transition-colors"
          style={{
            background: section === 'workspace' ? 'var(--wh-card)' : 'transparent',
            color: section === 'workspace' ? 'var(--wh-ink)' : 'var(--wh-ink-secondary)',
          }}
        >
          <Folder className="w-3.5 h-3.5" />
          Workspace
          {diffs.length > 0 && (
            <span
              className="text-[10px] px-1.5 py-0.2 rounded-full"
              style={{ background: 'var(--wh-teal-soft)', color: 'var(--wh-teal)' }}
            >
              {diffs.length}
            </span>
          )}
        </button>
      </div>

      {section === 'capabilities' ? (
        <div className="flex-1 flex flex-col min-h-0" style={{ background: 'var(--wh-card)' }}>
          {/* 3-Tab Capability Sub-nav: Enabled / Candidates / History */}
          <div className="grid grid-cols-3 border-b text-[11px]" style={{ borderColor: 'var(--wh-border)' }}>
            {(
              [
                ['enabled', 'Enabled'],
                ['candidates', `Candidates (${proposals.filter((p) => p.status === 'ready').length})`],
                ['history', `History (${versions.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setCapTab(key)}
                className="py-2 font-medium border-b-2 transition-colors"
                style={{
                  borderColor: capTab === key ? 'var(--wh-teal)' : 'transparent',
                  color: capTab === key ? 'var(--wh-teal)' : 'var(--wh-ink-secondary)',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between px-3 py-1.5 border-b text-[11px]" style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-bg)' }}>
            <span style={{ color: 'var(--wh-ink-muted)' }}>
              {activeVersion ? `Active: v${activeVersion.versionNum}` : 'Active: v0 (Baseline)'}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => void handleExport()}
                disabled={!projectId || !activeVersion?.capabilities?.length}
                className="flex items-center gap-1 px-2 py-0.5 rounded border bg-white hover:bg-black/5 disabled:opacity-40"
                style={{ borderColor: 'var(--wh-border)' }}
                title="Export capability pack JSON"
              >
                <Download className="w-3 h-3" />
                Export
              </button>
              <button
                onClick={() => setShowImport(true)}
                disabled={!projectId}
                className="flex items-center gap-1 px-2 py-0.5 rounded border bg-white hover:bg-black/5 disabled:opacity-40"
                style={{ borderColor: 'var(--wh-border)' }}
                title="Import capability pack JSON"
              >
                <Upload className="w-3 h-3" />
                Import
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {capTab === 'enabled' && (
              <>
                {!activeVersion || !activeVersion.capabilities?.length ? (
                  <div className="p-4 rounded-lg border border-dashed text-center space-y-1.5" style={{ borderColor: 'var(--wh-border)' }}>
                    <CheckCircle2 className="w-5 h-5 mx-auto opacity-40" />
                    <p className="text-xs font-medium">No enabled capabilities yet</p>
                    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--wh-ink-secondary)' }}>
                      Work through a few tasks in this project, then click <strong>Evolve</strong> to distill reusable project rules and skills.
                    </p>
                  </div>
                ) : (
                  activeVersion.capabilities.map((cap) => (
                    <div
                      key={cap.id}
                      className="p-3 rounded-lg border space-y-1.5"
                      style={{
                        borderColor: 'var(--wh-border)',
                        background: 'var(--wh-bg)',
                        opacity: cap.enabled ? 1 : 0.6,
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1 min-w-0">
                          {cap.verified && (
                            <span title="Verified via Sandboxed A/B Trial">
                              <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--wh-green)' }} />
                            </span>
                          )}
                          <span className="text-xs font-semibold truncate">{cap.name}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded"
                            style={{ background: 'var(--wh-teal-soft)', color: 'var(--wh-teal)' }}
                          >
                            {cap.type}
                          </span>
                          <button
                            onClick={() => void onToggleCapability(cap.id, !cap.enabled)}
                            className="text-[10px] px-1.5 py-0.5 rounded border bg-white hover:bg-black/5"
                            style={{ borderColor: 'var(--wh-border)' }}
                          >
                            {cap.enabled ? 'Disable' : 'Enable'}
                          </button>
                        </div>
                      </div>
                      {cap.applicableWhen && (
                        <p className="text-[10px]" style={{ color: 'var(--wh-ink-muted)' }}>
                          When: {cap.applicableWhen}
                        </p>
                      )}
                      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--wh-ink-secondary)' }}>
                        {cap.content}
                      </p>
                    </div>
                  ))
                )}
              </>
            )}

            {capTab === 'candidates' && (
              <>
                {proposals.length === 0 ? (
                  <div className="p-4 rounded-lg border border-dashed text-center space-y-1.5" style={{ borderColor: 'var(--wh-border)' }}>
                    <Sparkles className="w-5 h-5 mx-auto opacity-40" />
                    <p className="text-xs font-medium">No evolution candidates</p>
                    <p className="text-[11px]" style={{ color: 'var(--wh-ink-secondary)' }}>
                      Click <strong>Evolve</strong> to propose project rules and skills with evidence citations.
                    </p>
                  </div>
                ) : (
                  proposals.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => onInspectProposal(p.id)}
                      className="w-full text-left p-3 rounded-lg border space-y-1 hover:border-[#2d6a6a] transition-colors"
                      style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-bg)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium truncate">{p.goal || 'Project evolution'}</span>
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded shrink-0"
                          style={{
                            background: p.status === 'ready' ? 'var(--wh-teal-soft)' : 'rgba(0,0,0,0.05)',
                            color: p.status === 'ready' ? 'var(--wh-teal)' : 'var(--wh-ink-secondary)',
                          }}
                        >
                          {p.status}
                        </span>
                      </div>
                      <p className="text-[11px] line-clamp-2" style={{ color: 'var(--wh-ink-secondary)' }}>
                        {p.problem || p.errorMessage || 'Inspect proposal diff & evidence'}
                      </p>
                    </button>
                  ))
                )}
              </>
            )}

            {capTab === 'history' && (
              <>
                {versions.length === 0 ? (
                  <div className="p-4 rounded-lg border border-dashed text-center space-y-1.5" style={{ borderColor: 'var(--wh-border)' }}>
                    <History className="w-5 h-5 mx-auto opacity-40" />
                    <p className="text-xs font-medium">Baseline (v0)</p>
                    <p className="text-[11px]" style={{ color: 'var(--wh-ink-secondary)' }}>
                      Applied capability versions form a rollback-ready timeline here.
                    </p>
                  </div>
                ) : (
                  <>
                    {versions.map((v) => {
                      const isActive = activeVersion?.id === v.id;
                      return (
                        <div
                          key={v.id}
                          className="p-3 rounded-lg border space-y-1.5"
                          style={{ borderColor: isActive ? 'var(--wh-teal)' : 'var(--wh-border)', background: 'var(--wh-bg)' }}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold">v{v.versionNum}</span>
                            {isActive ? (
                              <span
                                className="text-[10px] px-1.5 py-0.5 rounded"
                                style={{ background: 'var(--wh-green-soft)', color: 'var(--wh-green)' }}
                              >
                                Active
                              </span>
                            ) : (
                              <button
                                onClick={() => void onRollbackVersion(v.id)}
                                className="text-[10px] px-2 py-0.5 rounded border bg-white hover:bg-black/5"
                                style={{ borderColor: 'var(--wh-border)' }}
                              >
                                Rollback
                              </button>
                            )}
                          </div>
                          <p className="text-[11px]" style={{ color: 'var(--wh-ink-secondary)' }}>
                            {v.summary || `${v.capabilities?.length ?? 0} capabilities`}
                          </p>
                        </div>
                      );
                    })}
                    {activeVersion && (
                      <button
                        onClick={() => void onRollbackVersion(null)}
                        className="w-full py-1.5 rounded-lg border text-[11px] hover:bg-black/5"
                        style={{ borderColor: 'var(--wh-border)', color: 'var(--wh-ink-secondary)' }}
                      >
                        Rollback to v0 (Baseline — no capabilities)
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0" style={{ background: 'var(--wh-card)' }}>
          <div className="flex items-center justify-between px-3 py-2 border-b" style={{ borderColor: 'var(--wh-border)' }}>
            <div className="flex gap-1">
              <button
                onClick={() => setWsTab('files')}
                className="px-2 py-1 text-[11px] font-medium rounded"
                style={{
                  background: wsTab === 'files' ? 'var(--wh-teal-soft)' : 'transparent',
                  color: wsTab === 'files' ? 'var(--wh-teal)' : 'var(--wh-ink-secondary)',
                }}
              >
                Files ({files.filter((f) => f.type === 'file').length})
              </button>
              <button
                onClick={() => setWsTab('diffs')}
                className="px-2 py-1 text-[11px] font-medium rounded flex items-center gap-1"
                style={{
                  background: wsTab === 'diffs' ? 'var(--wh-teal-soft)' : 'transparent',
                  color: wsTab === 'diffs' ? 'var(--wh-teal)' : 'var(--wh-ink-secondary)',
                }}
              >
                <GitCompare className="w-3 h-3" />
                Changes ({diffs.length})
              </button>
            </div>
            <button
              onClick={onRefreshWorkspace}
              className="p-1 rounded hover:bg-black/5"
              title="Refresh workspace"
            >
              <RefreshCw className="w-3.5 h-3.5" style={{ color: 'var(--wh-ink-secondary)' }} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5">
            {wsTab === 'files' ? (
              <div className="space-y-0.5">
                {files.length === 0 ? (
                  <p className="text-xs p-3 text-center" style={{ color: 'var(--wh-ink-muted)' }}>
                    Open a project folder to browse files.
                  </p>
                ) : (
                  files.map((entry) => {
                    const depth = entry.path.split('/').length - 1;
                    return (
                      <button
                        key={entry.path}
                        disabled={entry.type === 'dir'}
                        onClick={() => openFile(entry.path)}
                        className="w-full flex items-center gap-1.5 px-2 py-1 rounded text-left text-xs hover:bg-black/5 disabled:hover:bg-transparent disabled:opacity-75 transition-colors"
                        style={{ paddingLeft: `${8 + depth * 12}px` }}
                      >
                        {entry.type === 'dir' ? (
                          <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--wh-teal)' }} />
                        ) : (
                          <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--wh-ink-muted)' }} />
                        )}
                        <span className="truncate">{entry.name}</span>
                      </button>
                    );
                  })
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {diffs.length === 0 ? (
                  <p className="text-xs p-3 text-center" style={{ color: 'var(--wh-ink-muted)' }}>
                    No workspace file changes detected yet.
                  </p>
                ) : (
                  diffs.map((d) => (
                    <div
                      key={d.path}
                      className="rounded-lg border overflow-hidden"
                      style={{ borderColor: 'var(--wh-border)' }}
                    >
                      <div
                        className="px-2.5 py-1.5 text-[11px] font-mono-code font-medium flex items-center justify-between"
                        style={{ background: 'var(--wh-surface)' }}
                      >
                        <span className="truncate">{d.path}</span>
                        <span className="text-[10px] uppercase">{d.status}</span>
                      </div>
                      <pre className="p-2 text-[10px] font-mono-code overflow-x-auto max-h-48 leading-relaxed bg-white">
                        {d.diff}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* File Preview Overlay (Markdown / CSV Table / Code) */}
      {previewFile && (
        <ArtifactPreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />
      )}

      {/* Capability Pack Import Modal */}
      {showImport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
          <div
            className="w-full max-w-lg rounded-xl border shadow-xl p-5 space-y-3"
            style={{ background: 'var(--wh-card)', borderColor: 'var(--wh-border)' }}
          >
            <h3 className="text-sm font-semibold">Import Capability Pack (JSON)</h3>
            {importErr && (
              <p className="text-xs px-3 py-2 rounded-lg" style={{ background: 'var(--wh-red-soft)', color: 'var(--wh-red)' }}>
                {importErr}
              </p>
            )}
            <textarea
              value={importJson}
              onChange={(e) => setImportJson(e.target.value)}
              rows={8}
              placeholder='Paste exported "wishharness-pack/v1" JSON here...'
              className="w-full rounded-lg border p-2.5 text-xs font-mono-code bg-white"
              style={{ borderColor: 'var(--wh-border)' }}
            />
            <div className="flex items-center justify-between">
              <div className="flex gap-3 text-xs">
                <label className="flex items-center gap-1">
                  <input
                    type="radio"
                    checked={importMode === 'merge'}
                    onChange={() => setImportMode('merge')}
                  />
                  Merge with active
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="radio"
                    checked={importMode === 'replace'}
                    onChange={() => setImportMode('replace')}
                  />
                  Replace active
                </label>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setShowImport(false)}
                  className="px-3 py-1.5 rounded-lg text-xs border bg-white"
                  style={{ borderColor: 'var(--wh-border)' }}
                >
                  Cancel
                </button>
                <button
                  onClick={() => void handleImportSubmit()}
                  className="px-3.5 py-1.5 rounded-lg text-xs text-white font-medium"
                  style={{ background: 'var(--wh-teal)' }}
                >
                  Import Pack
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
