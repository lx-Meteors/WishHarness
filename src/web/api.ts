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

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  health: () =>
    request<{
      ok: boolean;
      version: string;
      claudeDetected: boolean;
      recoveredRuns: number;
      exampleProjectPath: string | null;
    }>('/api/health'),

  getSettings: () =>
    request<{
      settings: AppSettings;
      claudeDetected: boolean;
      exampleProjectPath: string | null;
    }>('/api/settings'),

  saveSettings: (patch: Partial<AppSettings>) =>
    request<{ settings: AppSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  testSettings: () =>
    request<{
      inner: { ok: boolean; detail: string };
      proposer: { ok: boolean; detail: string };
    }>('/api/settings/test', { method: 'POST' }),

  listProjects: () => request<{ projects: Project[] }>('/api/projects'),

  openProject: (rootPath: string, name?: string) =>
    request<{ project: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ rootPath, name }),
    }),

  listConversations: (projectId: string) =>
    request<{ conversations: Conversation[] }>(`/api/projects/${projectId}/conversations`),

  createConversation: (projectId: string, title?: string) =>
    request<{ conversation: Conversation }>(`/api/projects/${projectId}/conversations`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),

  updateConversation: (conversationId: string, patch: { title?: string; archived?: boolean }) =>
    request<{ conversation: Conversation }>(`/api/conversations/${conversationId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  getConversationMessages: (conversationId: string) =>
    request<{
      conversation: Conversation;
      messages: UIMessage[];
      runs: RunRecord[];
      workingContextMeta: {
        messageCount: number;
        compactionCount: number;
        lastCompactedAt: string | null;
      };
    }>(`/api/conversations/${conversationId}/messages`),

  sendMessage: (conversationId: string, content: string) =>
    request<{ run: RunRecord; userMessageId: string }>(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  stopRun: (runId: string) =>
    request<{ run: RunRecord }>(`/api/runs/${runId}/stop`, { method: 'POST' }),

  resumeRun: (runId: string) =>
    request<{ run: RunRecord }>(`/api/runs/${runId}/resume`, { method: 'POST' }),

  confirmWrite: (runId: string, decision: 'approve' | 'skip') =>
    request<{ run: RunRecord }>(`/api/runs/${runId}/confirm-write`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),

  listWorkspaceFiles: (projectId: string) =>
    request<{ files: WorkspaceFileEntry[] }>(`/api/projects/${projectId}/workspace/files`),

  readWorkspaceFile: (projectId: string, filePath: string) =>
    request<{ file: { path: string; content: string; size: number; truncated: boolean } }>(
      `/api/projects/${projectId}/workspace/file?path=${encodeURIComponent(filePath)}`
    ),

  getWorkspaceDiffs: (projectId: string) =>
    request<{ diffs: FileDiffEntry[] }>(`/api/projects/${projectId}/workspace/diffs`),

  getCapabilities: (projectId: string) =>
    request<{
      activeVersion: CapabilityVersion | null;
      versions: CapabilityVersion[];
      proposals: ProposalRecord[];
    }>(`/api/projects/${projectId}/capabilities`),

  evolveProject: (projectId: string, selectedConversationIds: string[], goal?: string) =>
    request<{
      proposal: ProposalRecord;
      diff: import('./components/CandidateCompareModal.js').CapabilityDiffViewItem[];
    }>(`/api/projects/${projectId}/evolve`, {
      method: 'POST',
      body: JSON.stringify({ selectedConversationIds, goal }),
    }),

  getProposal: (proposalId: string) =>
    request<{
      proposal: ProposalRecord;
      diff: import('./components/CandidateCompareModal.js').CapabilityDiffViewItem[];
      trials: import('../shared/types.js').TrialRunRecord[];
    }>(`/api/proposals/${proposalId}`),

  applyProposal: (proposalId: string, allowUnverifiedScripts = false) =>
    request<{ version: CapabilityVersion; proposal: ProposalRecord }>(`/api/proposals/${proposalId}/apply`, {
      method: 'POST',
      body: JSON.stringify({ allowUnverifiedScripts }),
    }),

  rejectProposal: (proposalId: string) =>
    request<{ proposal: ProposalRecord }>(`/api/proposals/${proposalId}/reject`, {
      method: 'POST',
    }),

  runProposalTrial: (proposalId: string, inputPrompt?: string) =>
    request<{ trial: import('../shared/types.js').TrialRunRecord }>(`/api/proposals/${proposalId}/trial`, {
      method: 'POST',
      body: JSON.stringify({ inputPrompt }),
    }),

  toggleCapability: (capabilityId: string, enabled: boolean) =>
    request<{ capability: import('../shared/types.js').CapabilityItem }>(`/api/capabilities/${capabilityId}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),

  rollbackCapabilities: (projectId: string, versionId: string | null) =>
    request<{ activeVersion: CapabilityVersion | null }>(
      `/api/projects/${projectId}/capabilities/rollback`,
      {
        method: 'POST',
        body: JSON.stringify({ versionId }),
      }
    ),

  exportCapabilityPack: (projectId: string) =>
    request<{ pack: Record<string, unknown> }>(`/api/projects/${projectId}/capabilities/export`),

  importCapabilityPack: (projectId: string, pack: unknown, mode: 'merge' | 'replace') =>
    request<{ version: CapabilityVersion }>(`/api/projects/${projectId}/capabilities/import`, {
      method: 'POST',
      body: JSON.stringify({ pack, mode }),
    }),
};

export function subscribeConversationStream(
  conversationId: string,
  afterSeq: number,
  onEvent: (evt: RunEventRecord) => void,
  onError?: () => void
): () => void {
  const url = `/api/conversations/${conversationId}/stream?afterSeq=${afterSeq}`;
  const es = new EventSource(url);
  const eventTypes: RunEventRecord['type'][] = [
    'run_started',
    'turn_started',
    'text_delta',
    'assistant_message',
    'tool_started',
    'tool_output',
    'tool_finished',
    'compaction',
    'meter',
    'confirmation_required',
    'run_finished',
    'run_failed',
    'run_stopped',
    'capabilities_loaded',
  ];

  const handler = (e: MessageEvent) => {
    try {
      const parsed = JSON.parse(e.data) as RunEventRecord;
      onEvent(parsed);
    } catch {
      // ignore parse errors
    }
  };

  for (const t of eventTypes) {
    es.addEventListener(t, handler as EventListener);
  }
  es.onerror = () => {
    onError?.();
  };

  return () => {
    es.close();
  };
}
