export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_confirmation'
  | 'stopped'
  | 'failed'
  | 'completed';

export type CapabilityType = 'rule' | 'skill' | 'script';

export type ProposalStatus =
  | 'running'
  | 'ready'
  | 'insufficient_history'
  | 'applied'
  | 'rejected'
  | 'failed'
  | 'cancelled'
  | 'unconfigured';

export type TrialStatus = 'pending_trial' | 'running' | 'completed' | 'failed';

export type LLMProvider = 'openai' | 'anthropic' | 'mock-scripted';

export type ProposerMode = 'claude-cli' | 'api-fallback' | 'mock-proposer' | 'disabled';

export interface Project {
  id: string;
  name: string;
  rootPath: string;
  activeCapabilityVersionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Conversation {
  id: string;
  projectId: string;
  title: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  lastRunStatus?: RunStatus | null;
  messageCount?: number;
}

export interface UIMessage {
  id: string;
  conversationId: string;
  runId: string | null;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  meta: Record<string, unknown>;
  createdAt: string;
}

export interface PendingConfirmation {
  writeOpId: string;
  command: string;
  reason: string;
  createdAt: string;
}

export interface RunRecord {
  id: string;
  projectId: string;
  conversationId: string;
  status: RunStatus;
  capabilityVersionId: string | null;
  loadedCapabilityIds: string[];
  stopReason: string | null;
  errorMessage: string | null;
  pendingAction: PendingConfirmation | null;
  inputTokens: number;
  outputTokens: number;
  contextTokens: number;
  costUsd: number;
  turnCount: number;
  startedAt: string;
  finishedAt: string | null;
  updatedAt: string;
}

export interface RunEventRecord {
  seq: number;
  id: string;
  runId: string;
  conversationId: string;
  type:
    | 'run_started'
    | 'turn_started'
    | 'text_delta'
    | 'assistant_message'
    | 'tool_started'
    | 'tool_output'
    | 'tool_finished'
    | 'compaction'
    | 'meter'
    | 'confirmation_required'
    | 'run_finished'
    | 'run_failed'
    | 'run_stopped'
    | 'capabilities_loaded';
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface CapabilityEvidence {
  conversationId: string;
  conversationTitle?: string;
  excerpt: string;
}

export interface CapabilityItem {
  id: string;
  projectId: string;
  versionId: string;
  key: string;
  name: string;
  type: CapabilityType;
  applicableWhen: string;
  content: string;
  scriptCode?: string | null;
  evidence: CapabilityEvidence[];
  enabled: boolean;
  verified: boolean;
  createdAt: string;
}

export interface CapabilityVersion {
  id: string;
  projectId: string;
  versionNum: number;
  parentVersionId: string | null;
  sourceProposalId: string | null;
  summary: string;
  createdAt: string;
  capabilities?: CapabilityItem[];
}

export interface ProposedCapabilityChange {
  action: 'add' | 'revise' | 'merge' | 'remove';
  key: string;
  targetKeys?: string[];
  name: string;
  type: CapabilityType;
  applicableWhen: string;
  content: string;
  scriptCode?: string | null;
  reason: string;
  evidence: CapabilityEvidence[];
}

export interface ProposalRecord {
  id: string;
  projectId: string;
  baseVersionId: string | null;
  status: ProposalStatus;
  goal: string | null;
  selectedConversationIds: string[];
  excludedConversationIds: string[];
  readScopeSummary: string;
  proposerEngine: string;
  proposerLog: string;
  problem: string;
  rationale: string;
  changes: ProposedCapabilityChange[];
  stageDir: string | null;
  errorMessage: string | null;
  budget: {
    maxSeconds: number;
    maxTurns: number;
    maxBudgetUsd: number;
  };
  usage: {
    durationMs: number;
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface TrialSideResult {
  versionId: string | null;
  label: string;
  status: 'completed' | 'failed' | 'stopped';
  finalOutput: string;
  artifacts: { path: string; preview: string }[];
  checks: { name: string; passed: boolean; detail: string }[];
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  toolCalls: number;
  loadedCapabilityNames: string[];
}

export interface TrialRunRecord {
  id: string;
  proposalId: string;
  projectId: string;
  caseSource: 'holdout' | 'selected' | 'synthetic' | 'eval_suite' | 'none';
  isSingleCase: boolean;
  inputPrompt: string;
  status: TrialStatus;
  baselineVersionId: string | null;
  baselineResult: TrialSideResult | null;
  candidateResult: TrialSideResult | null;
  comparison: {
    verdict: 'improved' | 'mixed' | 'regressed' | 'inconclusive' | 'pending';
    summary: string;
    baselinePassed: number;
    candidatePassed: number;
    totalChecks: number;
  } | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface InnerModelConfig {
  provider: LLMProvider;
  model: string;
  baseUrl: string;
  apiKey: string;
  contextWindowTokens: number;
  compactionThresholdTokens: number;
  maxTurnsPerRun: number;
  defaultCommandTimeoutSec: number;
  maxCostUsdPerRun: number;
}

export interface ProposerConfig {
  mode: ProposerMode;
  claudePath: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  maxBudgetUsd: number;
  maxSeconds: number;
  maxTurns: number;
}

export interface AppSettings {
  inner: InnerModelConfig;
  proposer: ProposerConfig;
  theme: 'light' | 'dark';
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
  mtime?: string;
}

export interface FileDiffEntry {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  diff: string;
}
