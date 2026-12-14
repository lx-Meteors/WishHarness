import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  Plus,
  Send,
  Square,
  Settings,
  Sparkles,
  Terminal,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  AlertTriangle,
  Check,
  X,
  PanelRight,
  Layers,
  Loader2,
} from 'lucide-react';
import type {
  AppSettings,
  CapabilityVersion,
  Conversation,
  FileDiffEntry,
  Project,
  ProposalRecord,
  RunEventRecord,
  RunRecord,
  UIMessage,
  WorkspaceFileEntry,
} from '../shared/types.js';
import { api, subscribeConversationStream } from './api.js';
import { CandidateCompareModal, type CapabilityDiffViewItem } from './components/CandidateCompareModal.js';
import { EvolveModal } from './components/EvolveModal.js';
import { MarkdownView } from './components/MarkdownView.js';
import { RightPanel } from './components/RightPanel.js';
import { SettingsModal } from './components/SettingsModal.js';

interface MeterState {
  turn: number;
  maxTurns: number;
  contextTokens: number;
  contextWindow: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  elapsedMs: number;
}

const ToolCard: React.FC<{ msg: UIMessage }> = ({ msg }) => {
  const [open, setOpen] = useState(false);
  const tool = String(msg.meta?.tool || 'shell');
  const command = String(msg.meta?.command || msg.meta?.path || '');
  const exitCode = msg.meta?.exitCode as number | null | undefined;
  const durationMs = msg.meta?.durationMs as number | undefined;
  const skipped = Boolean(msg.meta?.skipped);

  return (
    <div
      className="my-2 rounded-lg border overflow-hidden transition-colors"
      style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-surface)' }}
    >
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs hover:bg-black/[0.03]"
      >
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--wh-ink-muted)' }} />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--wh-ink-muted)' }} />
        )}
        <Terminal className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--wh-teal)' }} />
        <span className="font-mono-code text-[11px] font-medium shrink-0">{tool}</span>
        <span
          className="font-mono-code text-[11px] truncate flex-1"
          style={{ color: 'var(--wh-ink-secondary)' }}
        >
          {command}
        </span>
        {durationMs !== undefined && (
          <span className="text-[10px] font-mono-code" style={{ color: 'var(--wh-ink-muted)' }}>
            {durationMs}ms
          </span>
        )}
        {skipped ? (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/5">skipped</span>
        ) : (
          <span
            className="text-[10px] px-1.5 py-0.5 rounded font-mono-code"
            style={{
              background: exitCode === 0 ? 'var(--wh-green-soft)' : 'var(--wh-red-soft)',
              color: exitCode === 0 ? 'var(--wh-green)' : 'var(--wh-red)',
            }}
          >
            exit {exitCode ?? '?'}
          </span>
        )}
      </button>
      {open && (
        <pre
          className="px-3.5 py-2.5 text-[11px] font-mono-code border-t overflow-x-auto max-h-72 leading-relaxed whitespace-pre-wrap"
          style={{ borderColor: 'var(--wh-border)', background: 'var(--wh-card)' }}
        >
          {msg.content}
        </pre>
      )}
    </div>
  );
};

export const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [claudeDetected, setClaudeDetected] = useState(false);
  const [exampleProjectPath, setExampleProjectPath] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showEvolve, setShowEvolve] = useState(false);
  const [evolving, setEvolving] = useState(false);
  const [runningTrial, setRunningTrial] = useState(false);
  const [inspectingProposal, setInspectingProposal] = useState<{
    proposal: ProposalRecord;
    diff: CapabilityDiffViewItem[];
    trials: import('../shared/types.js').TrialRunRecord[];
  } | null>(null);
  const [showRightPanel, setShowRightPanel] = useState(true);

  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [folderInput, setFolderInput] = useState('');
  const [showFolderPrompt, setShowFolderPrompt] = useState(false);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConv, setActiveConv] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [compactionCount, setCompactionCount] = useState(0);

  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [diffs, setDiffs] = useState<FileDiffEntry[]>([]);
  const [activeVersion, setActiveVersion] = useState<CapabilityVersion | null>(null);
  const [versions, setVersions] = useState<CapabilityVersion[]>([]);
  const [proposals, setProposals] = useState<ProposalRecord[]>([]);

  const [composer, setComposer] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [liveTool, setLiveTool] = useState<{ tool: string; command: string; output: string } | null>(null);
  const [meter, setMeter] = useState<MeterState | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const lastSeqRef = useRef<number>(0);

  const activeRun = runs[0] || null;
  const isRunning = activeRun?.status === 'running' || activeRun?.status === 'queued';

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3500);
  };

  const loadWorkspace = useCallback(async (projectId: string) => {
    try {
      const [fRes, dRes, cRes] = await Promise.all([
        api.listWorkspaceFiles(projectId),
        api.getWorkspaceDiffs(projectId),
        api.getCapabilities(projectId),
      ]);
      setFiles(fRes.files);
      setDiffs(dRes.diffs);
      setActiveVersion(cRes.activeVersion);
      setVersions(cRes.versions);
      setProposals(cRes.proposals);
    } catch {
      // ignore
    }
  }, []);

  const loadConversation = useCallback(async (conversationId: string) => {
    const res = await api.getConversationMessages(conversationId);
    setActiveConv(res.conversation);
    setMessages(res.messages);
    setRuns(res.runs);
    setCompactionCount(res.workingContextMeta.compactionCount);
    setStreamingText('');
    setLiveTool(null);
    if (res.runs[0]) {
      setMeter({
        turn: res.runs[0].turnCount,
        maxTurns: 16,
        contextTokens: res.runs[0].contextTokens,
        contextWindow: 64000,
        inputTokens: res.runs[0].inputTokens,
        outputTokens: res.runs[0].outputTokens,
        costUsd: res.runs[0].costUsd,
        elapsedMs: 0,
      });
    } else {
      setMeter(null);
    }
  }, []);

  const selectProject = useCallback(
    async (project: Project) => {
      setActiveProject(project);
      const [convRes] = await Promise.all([
        api.listConversations(project.id),
        loadWorkspace(project.id),
      ]);
      setConversations(convRes.conversations);
      if (convRes.conversations.length > 0) {
        await loadConversation(convRes.conversations[0].id);
      } else {
        setActiveConv(null);
        setMessages([]);
        setRuns([]);
      }
    },
    [loadConversation, loadWorkspace]
  );

  // Initial boot
  useEffect(() => {
    (async () => {
      const [sRes, pRes] = await Promise.all([api.getSettings(), api.listProjects()]);
      setSettings(sRes.settings);
      setClaudeDetected(sRes.claudeDetected);
      setExampleProjectPath(sRes.exampleProjectPath);
      setProjects(pRes.projects);
      if (pRes.projects.length > 0) {
        await selectProject(pRes.projects[0]);
      }
    })().catch((err) => notify((err as Error).message));
  }, [selectProject]);

  // SSE subscription for active conversation
  useEffect(() => {
    if (!activeConv) return;
    lastSeqRef.current = 0;

    const unsubscribe = subscribeConversationStream(
      activeConv.id,
      0,
      (evt: RunEventRecord) => {
        if (evt.seq > lastSeqRef.current) lastSeqRef.current = evt.seq;
        if (evt.type === 'text_delta') {
          setStreamingText((prev) => prev + String(evt.payload.delta || ''));
        } else if (evt.type === 'assistant_message') {
          setStreamingText('');
          const m = evt.payload.message as UIMessage | undefined;
          if (m) {
            setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
          }
        } else if (evt.type === 'tool_started') {
          setLiveTool({
            tool: String(evt.payload.tool || 'shell'),
            command: String(evt.payload.command || evt.payload.path || ''),
            output: '',
          });
        } else if (evt.type === 'tool_output') {
          setLiveTool((prev) =>
            prev ? { ...prev, output: prev.output + String(evt.payload.chunk || '') } : prev
          );
        } else if (evt.type === 'tool_finished') {
          setLiveTool(null);
          void loadConversation(activeConv.id);
          if (activeProject) void loadWorkspace(activeProject.id);
        } else if (evt.type === 'meter') {
          setMeter(evt.payload as unknown as MeterState);
        } else if (evt.type === 'compaction') {
          setCompactionCount((c) => c + 1);
          notify('Working context compacted (raw history archived safely).');
        } else if (
          evt.type === 'run_finished' ||
          evt.type === 'run_failed' ||
          evt.type === 'run_stopped' ||
          evt.type === 'confirmation_required'
        ) {
          setStreamingText('');
          setLiveTool(null);
          void loadConversation(activeConv.id);
          if (activeProject) {
            void loadWorkspace(activeProject.id);
            void api.listConversations(activeProject.id).then((r) => setConversations(r.conversations));
          }
        }
      }
    );

    return unsubscribe;
  }, [activeConv?.id, activeProject?.id, loadConversation, loadWorkspace]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamingText, liveTool?.output]);

  const handleOpenProject = async (rootPath: string) => {
    try {
      const res = await api.openProject(rootPath.trim());
      const pList = await api.listProjects();
      setProjects(pList.projects);
      setShowFolderPrompt(false);
      setFolderInput('');
      await selectProject(res.project);
      notify(`Opened project "${res.project.name}"`);
    } catch (err) {
      notify((err as Error).message);
    }
  };

  const handleNewConversation = async () => {
    if (!activeProject) return;
    const res = await api.createConversation(activeProject.id);
    const list = await api.listConversations(activeProject.id);
    setConversations(list.conversations);
    await loadConversation(res.conversation.id);
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? composer).trim();
    if (!text || !activeProject) return;
    let targetConv = activeConv;
    if (!targetConv) {
      const created = await api.createConversation(activeProject.id);
      targetConv = created.conversation;
      setActiveConv(targetConv);
      const list = await api.listConversations(activeProject.id);
      setConversations(list.conversations);
    }
    setComposer('');
    setStreamingText('');
    try {
      await api.sendMessage(targetConv.id, text);
      await loadConversation(targetConv.id);
    } catch (err) {
      notify((err as Error).message);
    }
  };

  const handleStop = async () => {
    if (!activeRun) return;
    await api.stopRun(activeRun.id);
    if (activeConv) await loadConversation(activeConv.id);
  };

  const handleResume = async () => {
    if (!activeRun) return;
    await api.resumeRun(activeRun.id);
    if (activeConv) await loadConversation(activeConv.id);
  };

  const handleConfirmWrite = async (decision: 'approve' | 'skip') => {
    if (!activeRun) return;
    await api.confirmWrite(activeRun.id, decision);
    if (activeConv) await loadConversation(activeConv.id);
  };

  const starterWishes = [
    'Inspect runs/ and summarize all experiment metrics into report/comparison.md',
    'List the workspace files and explain the folder layout',
    'Check which experiment has the best accuracy and identify any missing values',
  ];

  return (
    <div className="h-full flex overflow-hidden" style={{ background: 'var(--wh-bg)', color: 'var(--wh-ink)' }}>
      {/* Left Sidebar: Projects & Conversations */}
      <aside
        className="w-64 shrink-0 border-r flex flex-col h-full"
        style={{ background: 'var(--wh-surface)', borderColor: 'var(--wh-border)' }}
      >
        <div className="px-4 py-3.5 border-b" style={{ borderColor: 'var(--wh-border)' }}>
          <div className="flex items-center gap-2">
            <div
              className="w-6 h-6 rounded-md flex items-center justify-center text-white text-xs font-semibold"
              style={{ background: 'var(--wh-teal)' }}
            >
              W
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight leading-none">WishHarness</h1>
              <p className="text-[10px] mt-0.5" style={{ color: 'var(--wh-ink-muted)' }}>
                Make a wish. Teach your AI.
              </p>
            </div>
          </div>
        </div>

        {/* Project Selector */}
        <div className="p-3 border-b space-y-2" style={{ borderColor: 'var(--wh-border)' }}>
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--wh-ink-muted)' }}>
              Project Folder
            </span>
            <button
              onClick={() => setShowFolderPrompt((v) => !v)}
              className="text-[11px] font-medium flex items-center gap-1 hover:underline"
              style={{ color: 'var(--wh-teal)' }}
            >
              <FolderOpen className="w-3 h-3" />
              Open
            </button>
          </div>

          {projects.length > 0 ? (
            <select
              value={activeProject?.id || ''}
              onChange={(e) => {
                const p = projects.find((x) => x.id === e.target.value);
                if (p) void selectProject(p);
              }}
              className="w-full rounded-lg border px-2.5 py-1.5 text-xs bg-white font-medium"
              style={{ borderColor: 'var(--wh-border)' }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          ) : (
            <p className="text-[11px]" style={{ color: 'var(--wh-ink-secondary)' }}>
              No project bound yet.
            </p>
          )}

          {showFolderPrompt && (
            <div className="space-y-1.5 pt-1">
              <input
                value={folderInput}
                onChange={(e) => setFolderInput(e.target.value)}
                placeholder="/absolute/path/to/folder"
                className="w-full rounded-md border px-2 py-1.5 text-xs bg-white font-mono-code"
                style={{ borderColor: 'var(--wh-border)' }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && folderInput.trim()) void handleOpenProject(folderInput);
                }}
              />
              <div className="flex gap-1.5">
                <button
                  onClick={() => folderInput.trim() && void handleOpenProject(folderInput)}
                  className="flex-1 py-1 rounded text-[11px] font-medium text-white"
                  style={{ background: 'var(--wh-teal)' }}
                >
                  Bind Folder
                </button>
                {exampleProjectPath && (
                  <button
                    onClick={() => void handleOpenProject(exampleProjectPath)}
                    className="px-2 py-1 rounded text-[11px] border bg-white"
                    style={{ borderColor: 'var(--wh-border)' }}
                  >
                    Example
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Conversations List */}
        <div className="flex-1 flex flex-col min-h-0">
          <div className="flex items-center justify-between px-3 py-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--wh-ink-muted)' }}>
              Conversations
            </span>
            <button
              onClick={() => void handleNewConversation()}
              disabled={!activeProject}
              className="p-1 rounded hover:bg-black/5 disabled:opacity-40"
              title="New conversation"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
            {conversations.map((c) => {
              const selected = activeConv?.id === c.id;
              return (
                <button
                  key={c.id}
                  onClick={() => void loadConversation(c.id)}
                  className="w-full px-2.5 py-2 rounded-lg text-left transition-colors flex items-center justify-between gap-2"
                  style={{
                    background: selected ? 'var(--wh-card)' : 'transparent',
                    boxShadow: selected ? '0 1px 2px rgba(0,0,0,0.04)' : 'none',
                  }}
                >
                  <span className="text-xs truncate font-medium">{c.title}</span>
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      background:
                        c.lastRunStatus === 'running'
                          ? 'var(--wh-teal)'
                          : c.lastRunStatus === 'failed'
                            ? 'var(--wh-red)'
                            : c.lastRunStatus === 'waiting_confirmation'
                              ? 'var(--wh-amber)'
                              : '#c9c4ba',
                    }}
                  />
                </button>
              );
            })}
          </div>
        </div>

        {/* Bottom Settings Bar */}
        <div
          className="p-2.5 border-t flex items-center justify-between"
          style={{ borderColor: 'var(--wh-border)' }}
        >
          <button
            onClick={() => setShowSettings(true)}
            className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs hover:bg-black/5 transition-colors flex-1"
          >
            <Settings className="w-3.5 h-3.5" style={{ color: 'var(--wh-ink-secondary)' }} />
            <span className="truncate">
              {settings ? `${settings.inner.provider} · ${settings.inner.model}` : 'Settings'}
            </span>
          </button>
        </div>
      </aside>

      {/* Center Workbench */}
      <main className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top Header */}
        <header
          className="h-13 px-5 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ background: 'var(--wh-card)', borderColor: 'var(--wh-border)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 className="text-sm font-semibold truncate">
              {activeConv?.title || activeProject?.name || 'Welcome to WishHarness'}
            </h2>
            {activeVersion && (
              <span
                className="text-[11px] px-2 py-0.5 rounded-full flex items-center gap-1 shrink-0"
                style={{ background: 'var(--wh-teal-soft)', color: 'var(--wh-teal)' }}
              >
                <Layers className="w-3 h-3" />v{activeVersion.versionNum}
              </span>
            )}
            {compactionCount > 0 && (
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-black/5 shrink-0">
                compacted ×{compactionCount}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {meter && (
              <div
                className="hidden md:flex items-center gap-2 px-2.5 py-1 rounded-md text-[11px] font-mono-code border"
                style={{
                  background: 'var(--wh-bg)',
                  borderColor: 'var(--wh-border)',
                  color: 'var(--wh-ink-secondary)',
                }}
              >
                <span>turn {meter.turn}</span>
                <span>|</span>
                <span>ctx {Math.round(meter.contextTokens / 100) / 10}k</span>
                <span>|</span>
                <span>${meter.costUsd.toFixed(4)}</span>
              </div>
            )}

            <button
              onClick={() => setShowEvolve(true)}
              disabled={!activeProject}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white transition-colors disabled:opacity-40"
              style={{ background: 'var(--wh-teal)' }}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Evolve
            </button>

            <button
              onClick={() => setShowRightPanel((v) => !v)}
              className="p-1.5 rounded-lg hover:bg-black/5"
              title="Toggle inspector panel"
            >
              <PanelRight className="w-4 h-4" style={{ color: 'var(--wh-ink-secondary)' }} />
            </button>
          </div>
        </header>

        {/* Chat Stream / Empty State */}
        <div className="flex-1 overflow-y-auto px-6 py-6">
          <div className="max-w-3xl mx-auto">
            {!activeProject ? (
              <div className="py-16 text-center space-y-5">
                <div
                  className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center text-white text-lg font-semibold"
                  style={{ background: 'var(--wh-teal)' }}
                >
                  W
                </div>
                <div className="space-y-2">
                  <h2 className="text-xl font-semibold tracking-tight">Make a wish. Teach your AI something new.</h2>
                  <p className="text-sm max-w-md mx-auto leading-relaxed" style={{ color: 'var(--wh-ink-secondary)' }}>
                    Bind a local project folder to begin. WishHarness runs a quiet Freehand-style executor locally and
                    evolves project-specific rules and skills when you choose.
                  </p>
                </div>
                <div className="flex items-center justify-center gap-3 pt-2">
                  {exampleProjectPath && (
                    <button
                      onClick={() => void handleOpenProject(exampleProjectPath)}
                      className="px-4 py-2.5 rounded-lg text-xs font-medium text-white transition-colors"
                      style={{ background: 'var(--wh-teal)' }}
                    >
                      Open Example Project (exp-analysis)
                    </button>
                  )}
                  <button
                    onClick={() => setShowFolderPrompt(true)}
                    className="px-4 py-2.5 rounded-lg text-xs font-medium border bg-white hover:bg-black/[0.02]"
                    style={{ borderColor: 'var(--wh-border)' }}
                  >
                    Bind Custom Folder
                  </button>
                </div>
              </div>
            ) : messages.length === 0 && !streamingText ? (
              <div className="py-12 space-y-6">
                <div className="space-y-1.5">
                  <p className="text-xs font-mono-code" style={{ color: 'var(--wh-teal)' }}>
                    {activeProject.rootPath}
                  </p>
                  <h2 className="text-lg font-semibold tracking-tight">What would you like to do in {activeProject.name}?</h2>
                  <p className="text-xs" style={{ color: 'var(--wh-ink-secondary)' }}>
                    Start a wish below. Every shell command runs safely inside this project folder with full output history.
                  </p>
                </div>
                <div className="grid gap-2">
                  {starterWishes.map((wish) => (
                    <button
                      key={wish}
                      onClick={() => void handleSend(wish)}
                      className="p-3.5 rounded-xl border text-left text-xs hover:border-[#2d6a6a] transition-colors bg-white"
                      style={{ borderColor: 'var(--wh-border)' }}
                    >
                      {wish}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {messages.map((msg) => {
                  if (msg.role === 'tool') {
                    return <ToolCard key={msg.id} msg={msg} />;
                  }
                  if (msg.role === 'user') {
                    return (
                      <div key={msg.id} className="flex justify-end">
                        <div
                          className="max-w-[82%] px-4 py-3 rounded-2xl rounded-br-sm text-sm leading-relaxed whitespace-pre-wrap"
                          style={{ background: 'var(--wh-teal)', color: '#ffffff' }}
                        >
                          {msg.content}
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div key={msg.id} className="space-y-1">
                      <div
                        className="px-4 py-3.5 rounded-2xl border"
                        style={{ background: 'var(--wh-card)', borderColor: 'var(--wh-border)' }}
                      >
                        <MarkdownView content={msg.content} />
                      </div>
                    </div>
                  );
                })}

                {/* Live Streaming Assistant Delta */}
                {streamingText && (
                  <div
                    className="px-4 py-3.5 rounded-2xl border text-sm leading-relaxed whitespace-pre-wrap"
                    style={{ background: 'var(--wh-card)', borderColor: 'var(--wh-teal)' }}
                  >
                    {streamingText}
                    <span className="inline-block w-1.5 h-4 ml-0.5 align-middle animate-pulse" style={{ background: 'var(--wh-teal)' }} />
                  </div>
                )}

                {/* Live Running Tool */}
                {liveTool && (
                  <div
                    className="rounded-lg border overflow-hidden"
                    style={{ borderColor: 'var(--wh-teal)', background: 'var(--wh-teal-soft)' }}
                  >
                    <div className="px-3 py-2 flex items-center gap-2 text-xs">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--wh-teal)' }} />
                      <span className="font-mono-code font-medium">{liveTool.tool}</span>
                      <span className="font-mono-code truncate flex-1">{liveTool.command}</span>
                    </div>
                    {liveTool.output && (
                      <pre className="px-3 py-2 text-[11px] font-mono-code bg-white/80 max-h-48 overflow-auto whitespace-pre-wrap">
                        {liveTool.output}
                      </pre>
                    )}
                  </div>
                )}

                {/* Write Confirmation Banner */}
                {activeRun?.status === 'waiting_confirmation' && activeRun.pendingAction && (
                  <div
                    className="p-4 rounded-xl border space-y-3"
                    style={{
                      background: 'var(--wh-amber-soft)',
                      borderColor: '#e6cf99',
                      color: 'var(--wh-ink)',
                    }}
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--wh-amber)' }} />
                      <div className="space-y-1 min-w-0 flex-1">
                        <p className="text-xs font-semibold">Confirmation required before running write command</p>
                        <p className="text-xs" style={{ color: 'var(--wh-ink-secondary)' }}>
                          {activeRun.pendingAction.reason}
                        </p>
                        <pre className="p-2 rounded bg-white/80 text-xs font-mono-code overflow-x-auto">
                          {activeRun.pendingAction.command}
                        </pre>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => void handleConfirmWrite('approve')}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-white"
                        style={{ background: 'var(--wh-teal)' }}
                      >
                        <Check className="w-3.5 h-3.5" />
                        Approve & Run
                      </button>
                      <button
                        onClick={() => void handleConfirmWrite('skip')}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border bg-white"
                        style={{ borderColor: 'var(--wh-border)' }}
                      >
                        <X className="w-3.5 h-3.5" />
                        Skip Command
                      </button>
                    </div>
                  </div>
                )}

                {/* Failed / Stopped Banner */}
                {(activeRun?.status === 'failed' || activeRun?.status === 'stopped') && (
                  <div
                    className="px-4 py-3 rounded-xl border flex items-center justify-between gap-3"
                    style={{
                      background: activeRun.status === 'failed' ? 'var(--wh-red-soft)' : 'var(--wh-surface)',
                      borderColor: activeRun.status === 'failed' ? '#e8c4c4' : 'var(--wh-border)',
                    }}
                  >
                    <div className="text-xs space-y-0.5">
                      <p className="font-semibold">
                        {activeRun.status === 'failed' ? 'Run failed' : 'Run stopped'}
                      </p>
                      <p style={{ color: 'var(--wh-ink-secondary)' }}>
                        {activeRun.errorMessage || activeRun.stopReason || 'Interrupted.'}
                      </p>
                    </div>
                    <button
                      onClick={() => void handleResume()}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border bg-white hover:bg-black/[0.03] shrink-0"
                      style={{ borderColor: 'var(--wh-border)' }}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Resume
                    </button>
                  </div>
                )}
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        {/* Composer with @file mention autocomplete */}
        <div
          className="px-6 py-4 border-t shrink-0 relative"
          style={{ background: 'var(--wh-card)', borderColor: 'var(--wh-border)' }}
        >
          {(() => {
            const atMatch = composer.match(/(?:^|\s)@([^\s]*)$/);
            if (!atMatch || !activeProject) return null;
            const query = atMatch[1].toLowerCase();
            const matches = files
              .filter((f) => f.type === 'file' && f.path.toLowerCase().includes(query))
              .slice(0, 6);
            if (matches.length === 0) return null;
            return (
              <div
                className="max-w-3xl mx-auto mb-2 rounded-xl border shadow-md overflow-hidden"
                style={{ background: 'var(--wh-card)', borderColor: 'var(--wh-border)' }}
              >
                <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider border-b" style={{ background: 'var(--wh-surface)', borderColor: 'var(--wh-border)', color: 'var(--wh-ink-muted)' }}>
                  Attach @file reference
                </div>
                {matches.map((m) => (
                  <button
                    key={m.path}
                    type="button"
                    onClick={() => {
                      setComposer((cur) => cur.replace(/@([^\s]*)$/, `@${m.path} `));
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs font-mono-code hover:bg-black/5 flex items-center justify-between"
                  >
                    <span>{m.path}</span>
                    {m.size !== undefined && (
                      <span className="text-[10px]" style={{ color: 'var(--wh-ink-muted)' }}>
                        {m.size} B
                      </span>
                    )}
                  </button>
                ))}
              </div>
            );
          })()}
          <div className="max-w-3xl mx-auto flex items-end gap-2.5">
            <textarea
              value={composer}
              onChange={(e) => setComposer(e.target.value)}
              disabled={!activeProject || isRunning}
              rows={2}
              placeholder={
                activeProject
                  ? 'Make a wish for this project... Type @ to reference workspace files (Enter to send)'
                  : 'Open a project folder first...'
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              className="flex-1 resize-none rounded-xl border px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#2d6a6a] disabled:opacity-50"
              style={{ background: 'var(--wh-bg)', borderColor: 'var(--wh-border)' }}
            />
            {isRunning ? (
              <button
                onClick={() => void handleStop()}
                className="h-10 px-4 rounded-xl text-xs font-medium text-white flex items-center gap-1.5 shrink-0"
                style={{ background: 'var(--wh-red)' }}
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                Stop
              </button>
            ) : (
              <button
                onClick={() => void handleSend()}
                disabled={!activeProject || !composer.trim()}
                className="h-10 px-4 rounded-xl text-xs font-medium text-white flex items-center gap-1.5 shrink-0 disabled:opacity-40 transition-colors"
                style={{ background: 'var(--wh-teal)' }}
              >
                <Send className="w-3.5 h-3.5" />
                Send
              </button>
            )}
          </div>
        </div>
      </main>

      {/* Right Panel */}
      {showRightPanel && (
        <RightPanel
          projectId={activeProject?.id || null}
          files={files}
          diffs={diffs}
          activeVersion={activeVersion}
          versions={versions}
          proposals={proposals}
          onRefreshWorkspace={() => activeProject && void loadWorkspace(activeProject.id)}
          onInspectProposal={async (proposalId) => {
            try {
              const res = await api.getProposal(proposalId);
              setInspectingProposal({ proposal: res.proposal, diff: res.diff, trials: res.trials });
            } catch (err) {
              notify((err as Error).message);
            }
          }}
          onToggleCapability={async (capId, enabled) => {
            await api.toggleCapability(capId, enabled);
            if (activeProject) await loadWorkspace(activeProject.id);
            notify(enabled ? 'Capability enabled' : 'Capability disabled');
          }}
          onRollbackVersion={async (versionId) => {
            if (!activeProject) return;
            await api.rollbackCapabilities(activeProject.id, versionId);
            await loadWorkspace(activeProject.id);
            notify(versionId ? 'Rolled back to selected capability version' : 'Rolled back to v0 baseline');
          }}
        />
      )}

      {/* Evolve Scope Selection Modal */}
      {showEvolve && activeProject && (
        <EvolveModal
          conversations={conversations}
          activeVersion={activeVersion}
          settings={settings}
          running={evolving}
          onStartEvolve={async (selectedIds, goal) => {
            setEvolving(true);
            try {
              const res = await api.evolveProject(activeProject.id, selectedIds, goal || undefined);
              await loadWorkspace(activeProject.id);
              setShowEvolve(false);
              setInspectingProposal({ proposal: res.proposal, diff: res.diff, trials: [] });
            } catch (err) {
              notify((err as Error).message);
            } finally {
              setEvolving(false);
            }
          }}
          onClose={() => setShowEvolve(false)}
        />
      )}

      {/* Candidate Compare Modal */}
      {inspectingProposal && activeProject && (
        <CandidateCompareModal
          proposal={inspectingProposal.proposal}
          diff={inspectingProposal.diff}
          trials={inspectingProposal.trials}
          runningTrial={runningTrial}
          onRunTrial={async (proposalId, customPrompt) => {
            setRunningTrial(true);
            try {
              const res = await api.runProposalTrial(proposalId, customPrompt);
              setInspectingProposal((prev) =>
                prev ? { ...prev, trials: [res.trial, ...prev.trials] } : prev
              );
              notify(`A/B Trial completed: ${res.trial.comparison?.verdict || res.trial.status}`);
            } catch (err) {
              notify((err as Error).message);
            } finally {
              setRunningTrial(false);
            }
          }}
          onApply={async (proposalId) => {
            const res = await api.applyProposal(proposalId);
            await loadWorkspace(activeProject.id);
            setInspectingProposal(null);
            notify(`Applied capability version v${res.version.versionNum}`);
          }}
          onReject={async (proposalId) => {
            await api.rejectProposal(proposalId);
            await loadWorkspace(activeProject.id);
            setInspectingProposal(null);
            notify('Candidate proposal discarded');
          }}
          onJumpConversation={(convId) => {
            setInspectingProposal(null);
            void loadConversation(convId);
          }}
          onClose={() => setInspectingProposal(null)}
        />
      )}

      {/* Settings Modal */}
      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          claudeDetected={claudeDetected}
          onSave={async (patch) => {
            const res = await api.saveSettings(patch);
            setSettings(res.settings);
            notify('Settings saved');
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {/* Quiet Toast */}
      {toast && (
        <div
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg text-xs text-white shadow-lg"
          style={{ background: 'var(--wh-ink)' }}
        >
          {toast}
        </div>
      )}
    </div>
  );
};
