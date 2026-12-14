import type { CapabilityItem, InnerModelConfig, Project, RunEventRecord, RunRecord } from '../../shared/types.js';
import type { WishDB } from '../db.js';
import {
  createInnerLLMClient,
  estimateCostUsd,
  estimateMessagesTokens,
  type ChatMessage,
  type ToolDefinition,
} from '../llm/index.js';
import { compactWorkingContextIfNeeded } from './compaction.js';
import { syncWorkspaceScripts } from '../evolution/capabilities.js';
import {
  classifyCommand,
  executeWorkspaceShell,
  hashCommand,
} from './shell.js';
import { readWorkspaceFile, writeWorkspaceFile } from './workspace.js';

export type RunEventListener = (event: RunEventRecord) => void;

const INNER_TOOLS: ToolDefinition[] = [
  {
    name: 'shell',
    description:
      'Execute a bash command inside the project root directory. Use this to inspect files, run scripts, analyze data, and verify outputs.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Bash command to run inside the project workspace.' },
        timeout_s: {
          type: 'number',
          description: 'Optional timeout in seconds (default 30, max 300).',
        },
      },
      required: ['command'],
    },
  },
  {
    name: 'read_file',
    description: 'Read a UTF-8 text file relative to the project root directory.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside the project workspace.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a UTF-8 text file relative to the project root directory.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside the project workspace.' },
        content: { type: 'string', description: 'Full file content to write.' },
      },
      required: ['path', 'content'],
    },
  },
];

export function buildFreehandSystemPrompt(
  project: Project,
  loadedCapabilities: CapabilityItem[]
): string {
  // Concise Freehand-inspired (~200 word) descriptive harness prompt
  const base = [
    `You are WishHarness, a calm, precise local project assistant working inside "${project.name}" (${project.rootPath}).`,
    'You operate through a small, reliable toolkit: `shell` (bash confined to the project folder), `read_file`, and `write_file`.',
    'Inspect real files before concluding; verify artifacts after writing them; report concrete paths, numbers, and any missing or ambiguous data honestly.',
    'Keep outputs concise, structured, and directly useful. Never invent data or hide errors. Stay strictly inside the project directory.',
  ].join('\n');

  if (loadedCapabilities.length === 0) {
    return base;
  }

  const capBlocks = loadedCapabilities.map((cap, idx) => {
    const header = `${idx + 1}. [${cap.type.toUpperCase()}] ${cap.name} (key: ${cap.key})${
      cap.applicableWhen ? ` — Apply when: ${cap.applicableWhen}` : ''
    }`;
    const scriptHint =
      cap.type === 'script' && cap.scriptCode
        ? `\n   Executable script materialized at: .wishharness/scripts/${cap.key}`
        : '';
    return `${header}\n   ${cap.content.replace(/\n/g, '\n   ')}${scriptHint}`;
  });

  return `${base}\n\n## Active Project Capabilities (Pinned for this run)\nFollow these project-specific rules, skills, and scripts whenever applicable:\n\n${capBlocks.join('\n\n')}`;
}

export function selectCapabilitiesForRun(
  allCapabilities: CapabilityItem[],
  userPrompt: string
): CapabilityItem[] {
  const enabled = allCapabilities.filter((c) => c.enabled);
  if (enabled.length <= 6) return enabled;

  // Always include all 'rule' items; rank skills/scripts by lightweight keyword relevance
  const rules = enabled.filter((c) => c.type === 'rule');
  const others = enabled.filter((c) => c.type !== 'rule');
  const promptLower = userPrompt.toLowerCase();
  const tokens = promptLower.split(/[^a-z0-9\u4e00-\u9fa5_]+/).filter((t) => t.length >= 2);

  const scored = others.map((cap) => {
    const hay = `${cap.name} ${cap.key} ${cap.applicableWhen} ${cap.content}`.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (hay.includes(tok)) score += 1;
    }
    if (cap.verified) score += 0.5;
    return { cap, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return [...rules, ...scored.slice(0, 6).map((s) => s.cap)];
}

export class InnerHarnessManager {
  private db: WishDB;
  private activeControllers = new Map<string, AbortController>();
  private listeners = new Map<string, Set<RunEventListener>>();
  private conversationListeners = new Map<string, Set<RunEventListener>>();

  constructor(db: WishDB) {
    this.db = db;
  }

  subscribeRun(runId: string, listener: RunEventListener): () => void {
    let set = this.listeners.get(runId);
    if (!set) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.listeners.delete(runId);
    };
  }

  subscribeConversation(conversationId: string, listener: RunEventListener): () => void {
    let set = this.conversationListeners.get(conversationId);
    if (!set) {
      set = new Set();
      this.conversationListeners.set(conversationId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.conversationListeners.delete(conversationId);
    };
  }

  private emit(
    runId: string,
    conversationId: string,
    type: RunEventRecord['type'],
    payload: Record<string, unknown>
  ): RunEventRecord {
    const evt = this.db.appendRunEvent(runId, conversationId, type, payload);
    const runSet = this.listeners.get(runId);
    if (runSet) {
      for (const fn of runSet) fn(evt);
    }
    const convSet = this.conversationListeners.get(conversationId);
    if (convSet) {
      for (const fn of convSet) fn(evt);
    }
    return evt;
  }

  /**
   * Called on server startup: recovers any runs that were interrupted by a server crash or restart.
   * Marks in-flight write ops as 'ambiguous' so users explicitly confirm before re-running destructive/side-effecting work.
   */
  recoverIncompleteRuns(): number {
    const incomplete = this.db.listIncompleteRuns();
    for (const run of incomplete) {
      const pendingWrites = this.db.listPendingWriteOps(run.id);
      if (pendingWrites.length > 0) {
        const first = pendingWrites[0];
        this.db.updateWriteOp(first.id, 'ambiguous', 'Interrupted before completion due to process restart.');
        const pendingAction = {
          writeOpId: first.id,
          command: first.command,
          reason: 'Process restarted while this write command was in progress. Confirm whether to re-run or skip.',
          createdAt: new Date().toISOString(),
        };
        this.db.updateRun(run.id, {
          status: 'waiting_confirmation',
          stopReason: 'server_restart_ambiguous_write',
          pendingAction,
        });
        this.emit(run.id, run.conversationId, 'confirmation_required', { pendingAction });
      } else {
        this.db.updateRun(run.id, {
          status: 'stopped',
          stopReason: 'server_restart',
          errorMessage: 'Interrupted by server restart. Click Resume to continue.',
          finishedAt: new Date().toISOString(),
        });
        this.emit(run.id, run.conversationId, 'run_stopped', {
          reason: 'server_restart',
          message: 'Interrupted by server restart. You can resume or retry.',
        });
      }
    }
    return incomplete.length;
  }

  stopRun(runId: string): RunRecord | null {
    const controller = this.activeControllers.get(runId);
    if (controller) {
      controller.abort();
    }
    const run = this.db.getRun(runId);
    if (!run) return null;
    if (run.status === 'running' || run.status === 'queued' || run.status === 'waiting_confirmation') {
      const updated = this.db.updateRun(runId, {
        status: 'stopped',
        stopReason: 'user_stopped',
        pendingAction: null,
        finishedAt: new Date().toISOString(),
      });
      this.emit(runId, run.conversationId, 'run_stopped', { reason: 'user_stopped' });
      return updated;
    }
    return run;
  }

  async startMessageRun(
    conversationId: string,
    userContent: string,
    overrideConfig?: Partial<InnerModelConfig>
  ): Promise<{ run: RunRecord; userMessageId: string }> {
    const conv = this.db.getConversation(conversationId);
    if (!conv) throw new Error(`Conversation not found: ${conversationId}`);
    const project = this.db.getProject(conv.projectId);
    if (!project) throw new Error(`Project not found: ${conv.projectId}`);

    // Prevent concurrent running loops in the same conversation
    const existingRuns = this.db.listRuns(conversationId);
    const busy = existingRuns.find((r) => r.status === 'running' || r.status === 'queued');
    if (busy) {
      throw new Error(`Conversation already has an active run (${busy.id}). Stop it first.`);
    }

    // Auto-title conversation on first user message
    if (conv.title === '新对话' || conv.title === 'New conversation') {
      const shortTitle = userContent.trim().replace(/\s+/g, ' ').slice(0, 48);
      if (shortTitle) this.db.updateConversation(conversationId, { title: shortTitle });
    }

    // Record immutable UI user message
    const userMsg = this.db.addMessage(conversationId, 'user', userContent, null, {});

    // Append to model working context
    const ctx = this.db.getWorkingContext(conversationId);
    const workingMessages = (ctx.messages as ChatMessage[]) || [];
    workingMessages.push({ role: 'user', content: userContent });
    this.db.saveWorkingContext(conversationId, workingMessages, false);

    // Pin capability version at launch time
    const versionId = project.activeCapabilityVersionId;
    const allCaps = versionId ? this.db.listCapabilitiesForVersion(versionId) : [];
    const selectedCaps = selectCapabilitiesForRun(allCaps, userContent);

    const run = this.db.createRun(
      project.id,
      conversationId,
      versionId,
      selectedCaps.map((c) => c.id)
    );

    // Launch asynchronously so POST returns immediately and client streams via SSE
    void this.executeRunLoop(run.id, project, selectedCaps, overrideConfig);

    return { run, userMessageId: userMsg.id };
  }

  async resumeRun(runId: string): Promise<RunRecord> {
    const run = this.db.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    if (run.status === 'running') return run;

    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);

    // Re-load the pinned capability version & IDs
    const allCaps = run.capabilityVersionId
      ? this.db.listCapabilitiesForVersion(run.capabilityVersionId)
      : [];
    const selectedCaps = allCaps.filter((c) => run.loadedCapabilityIds.includes(c.id));

    const resumed = this.db.updateRun(runId, {
      status: 'running',
      stopReason: null,
      errorMessage: null,
      pendingAction: null,
      finishedAt: null,
    })!;

    void this.executeRunLoop(runId, project, selectedCaps);
    return resumed;
  }

  async confirmWriteOp(
    runId: string,
    decision: 'approve' | 'skip'
  ): Promise<RunRecord> {
    const run = this.db.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    if (run.status !== 'waiting_confirmation' || !run.pendingAction) {
      throw new Error(`Run ${runId} is not awaiting write confirmation.`);
    }

    const project = this.db.getProject(run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);

    const pending = run.pendingAction;
    const settings = this.db.getSettings();
    const extraSecrets = [settings.inner.apiKey, settings.proposer.apiKey].filter(Boolean);

    const ctx = this.db.getWorkingContext(run.conversationId);
    const workingMessages = (ctx.messages as ChatMessage[]) || [];

    if (decision === 'approve') {
      this.db.updateWriteOp(pending.writeOpId, 'confirmed');
      this.emit(runId, run.conversationId, 'tool_started', {
        tool: 'shell',
        command: pending.command,
        confirmed: true,
      });
      const res = await executeWorkspaceShell({
        command: pending.command,
        cwd: project.rootPath,
        timeoutSec: settings.inner.defaultCommandTimeoutSec,
        extraSecrets,
        onOutputChunk: (chunk) => {
          this.emit(runId, run.conversationId, 'tool_output', { tool: 'shell', chunk });
        },
      });
      this.db.updateWriteOp(pending.writeOpId, 'completed', res.combinedForModel.slice(0, 500));
      this.emit(runId, run.conversationId, 'tool_finished', {
        tool: 'shell',
        command: pending.command,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        output: res.combinedForModel,
        spooledPath: res.spooledPath,
      });
      this.db.addMessage(run.conversationId, 'tool', res.combinedForModel, runId, {
        tool: 'shell',
        command: pending.command,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        confirmed: true,
      });
      // Append tool result for the pending tool_call if needed
      const lastAssistant = [...workingMessages].reverse().find((m) => m.role === 'assistant');
      const lastCallId = lastAssistant?.toolCalls?.[lastAssistant.toolCalls.length - 1]?.id || 'call_confirmed';
      workingMessages.push({
        role: 'tool',
        toolCallId: lastCallId,
        toolName: 'shell',
        content: res.combinedForModel,
      });
    } else {
      this.db.updateWriteOp(pending.writeOpId, 'skipped', 'Skipped by user confirmation.');
      const skipMsg = `User declined execution of command: ${pending.command}. Continue without running it.`;
      this.db.addMessage(run.conversationId, 'tool', skipMsg, runId, {
        tool: 'shell',
        command: pending.command,
        skipped: true,
      });
      const lastAssistant = [...workingMessages].reverse().find((m) => m.role === 'assistant');
      const lastCallId = lastAssistant?.toolCalls?.[lastAssistant.toolCalls.length - 1]?.id || 'call_skipped';
      workingMessages.push({
        role: 'tool',
        toolCallId: lastCallId,
        toolName: 'shell',
        content: skipMsg,
      });
    }

    this.db.saveWorkingContext(run.conversationId, workingMessages, false);
    return this.resumeRun(runId);
  }

  private async executeRunLoop(
    runId: string,
    project: Project,
    loadedCapabilities: CapabilityItem[],
    overrideConfig?: Partial<InnerModelConfig>
  ): Promise<void> {
    const controller = new AbortController();
    this.activeControllers.set(runId, controller);
    const runStartedMs = Date.now();

    const runInitial = this.db.getRun(runId);
    if (!runInitial) return;
    const conversationId = runInitial.conversationId;

    const settings = this.db.getSettings();
    const innerConfig: InnerModelConfig = { ...settings.inner, ...(overrideConfig || {}) };
    const extraSecrets = [innerConfig.apiKey, settings.proposer.apiKey].filter(Boolean);
    const client = createInnerLLMClient(innerConfig);

    let totalInputTokens = runInitial.inputTokens;
    let totalOutputTokens = runInitial.outputTokens;
    let totalCostUsd = runInitial.costUsd;
    let turnCount = runInitial.turnCount;

    try {
      this.emit(runId, conversationId, 'run_started', {
        provider: innerConfig.provider,
        model: innerConfig.model,
        isMock: client.isMock,
        capabilityVersionId: runInitial.capabilityVersionId,
        loadedCapabilities: loadedCapabilities.map((c) => ({ id: c.id, key: c.key, name: c.name, type: c.type })),
      });

      if (loadedCapabilities.length > 0) {
        syncWorkspaceScripts(project.rootPath, loadedCapabilities);
        this.emit(runId, conversationId, 'capabilities_loaded', {
          versionId: runInitial.capabilityVersionId,
          capabilities: loadedCapabilities.map((c) => ({ id: c.id, key: c.key, name: c.name, type: c.type })),
        });
      }

      const systemPrompt = buildFreehandSystemPrompt(project, loadedCapabilities);

      while (turnCount < innerConfig.maxTurnsPerRun) {
        if (controller.signal.aborted) {
          this.db.updateRun(runId, {
            status: 'stopped',
            stopReason: 'user_stopped',
            finishedAt: new Date().toISOString(),
          });
          this.emit(runId, conversationId, 'run_stopped', { reason: 'user_stopped' });
          return;
        }

        if (totalCostUsd >= innerConfig.maxCostUsdPerRun && innerConfig.maxCostUsdPerRun > 0) {
          const msg = `Run stopped: reached cost budget ($${innerConfig.maxCostUsdPerRun.toFixed(2)}).`;
          this.db.updateRun(runId, {
            status: 'stopped',
            stopReason: 'budget_exceeded',
            errorMessage: msg,
            finishedAt: new Date().toISOString(),
          });
          this.emit(runId, conversationId, 'run_stopped', { reason: 'budget_exceeded', message: msg });
          return;
        }

        turnCount += 1;
        this.emit(runId, conversationId, 'turn_started', { turn: turnCount, maxTurns: innerConfig.maxTurnsPerRun });

        // Load working context & compact if threshold exceeded
        const ctxRecord = this.db.getWorkingContext(conversationId);
        let workingMessages = (ctxRecord.messages as ChatMessage[]) || [];

        const compaction = compactWorkingContextIfNeeded(
          conversationId,
          workingMessages,
          innerConfig.compactionThresholdTokens
        );
        if (compaction.compacted) {
          workingMessages = compaction.messages;
          this.db.saveWorkingContext(conversationId, workingMessages, true);
          this.emit(runId, conversationId, 'compaction', {
            beforeTokens: compaction.beforeTokens,
            afterTokens: compaction.afterTokens,
            archivePath: compaction.archivePath,
          });
        }

        const fullMessages: ChatMessage[] = [{ role: 'system', content: systemPrompt }, ...workingMessages];
        const ctxTokens = estimateMessagesTokens(fullMessages);

        const turnResult = await client.completeTurn({
          messages: fullMessages,
          tools: INNER_TOOLS,
          signal: controller.signal,
          callbacks: {
            onTextDelta: (delta) => {
              this.emit(runId, conversationId, 'text_delta', { delta, turn: turnCount });
            },
          },
        });

        totalInputTokens += turnResult.usage.inputTokens;
        totalOutputTokens += turnResult.usage.outputTokens;
        totalCostUsd = Number(
          (
            totalCostUsd +
            estimateCostUsd(innerConfig.model, turnResult.usage.inputTokens, turnResult.usage.outputTokens)
          ).toFixed(6)
        );

        const elapsedMs = Date.now() - runStartedMs;
        this.db.updateRun(runId, {
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          contextTokens: ctxTokens,
          costUsd: totalCostUsd,
          turnCount,
        });

        this.emit(runId, conversationId, 'meter', {
          turn: turnCount,
          maxTurns: innerConfig.maxTurnsPerRun,
          contextTokens: ctxTokens,
          contextWindow: innerConfig.contextWindowTokens,
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          costUsd: totalCostUsd,
          elapsedMs,
        });

        // Append assistant turn to working context
        const assistantCtxMsg: ChatMessage = {
          role: 'assistant',
          content: turnResult.content,
          toolCalls: turnResult.toolCalls.length > 0 ? turnResult.toolCalls : undefined,
        };
        workingMessages.push(assistantCtxMsg);
        this.db.saveWorkingContext(conversationId, workingMessages, false);

        if (turnResult.content.trim()) {
          const uiMsg = this.db.addMessage(conversationId, 'assistant', turnResult.content, runId, {
            turn: turnCount,
            hasToolCalls: turnResult.toolCalls.length > 0,
            isMock: client.isMock,
          });
          this.emit(runId, conversationId, 'assistant_message', { message: uiMsg });
        }

        // If no tool calls, run is complete!
        if (turnResult.toolCalls.length === 0) {
          this.db.updateRun(runId, {
            status: 'completed',
            stopReason: turnResult.finishReason || 'completed',
            finishedAt: new Date().toISOString(),
          });
          this.emit(runId, conversationId, 'run_finished', {
            status: 'completed',
            turnCount,
            inputTokens: totalInputTokens,
            outputTokens: totalOutputTokens,
            costUsd: totalCostUsd,
            elapsedMs: Date.now() - runStartedMs,
          });
          return;
        }

        // Execute tool calls sequentially
        for (const tc of turnResult.toolCalls) {
          if (controller.signal.aborted) {
            this.db.updateRun(runId, {
              status: 'stopped',
              stopReason: 'user_stopped',
              finishedAt: new Date().toISOString(),
            });
            this.emit(runId, conversationId, 'run_stopped', { reason: 'user_stopped' });
            return;
          }

          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(tc.argumentsJson || '{}') as Record<string, unknown>;
          } catch {
            args = {};
          }

          if (tc.name === 'read_file') {
            const relPath = String(args.path || '');
            this.emit(runId, conversationId, 'tool_started', { tool: 'read_file', path: relPath });
            let out = '';
            let ok = true;
            try {
              const fileRes = readWorkspaceFile(project.rootPath, relPath);
              out = fileRes.content + (fileRes.truncated ? '\n[Truncated]' : '');
            } catch (err) {
              ok = false;
              out = `Error reading file: ${(err as Error).message}`;
            }
            this.emit(runId, conversationId, 'tool_finished', {
              tool: 'read_file',
              path: relPath,
              exitCode: ok ? 0 : 1,
              output: out,
            });
            this.db.addMessage(conversationId, 'tool', out, runId, {
              tool: 'read_file',
              path: relPath,
              exitCode: ok ? 0 : 1,
            });
            workingMessages.push({ role: 'tool', toolCallId: tc.id, toolName: 'read_file', content: out });
            this.db.saveWorkingContext(conversationId, workingMessages, false);
            continue;
          }

          if (tc.name === 'write_file') {
            const relPath = String(args.path || '');
            const fileContent = String(args.content ?? '');
            this.emit(runId, conversationId, 'tool_started', { tool: 'write_file', path: relPath });
            let out = '';
            let ok = true;
            try {
              const writeRes = writeWorkspaceFile(project.rootPath, relPath, fileContent);
              out = `Wrote ${writeRes.bytesWritten} bytes to ${writeRes.path}`;
            } catch (err) {
              ok = false;
              out = `Error writing file: ${(err as Error).message}`;
            }
            this.emit(runId, conversationId, 'tool_finished', {
              tool: 'write_file',
              path: relPath,
              exitCode: ok ? 0 : 1,
              output: out,
            });
            this.db.addMessage(conversationId, 'tool', out, runId, {
              tool: 'write_file',
              path: relPath,
              exitCode: ok ? 0 : 1,
            });
            workingMessages.push({ role: 'tool', toolCallId: tc.id, toolName: 'write_file', content: out });
            this.db.saveWorkingContext(conversationId, workingMessages, false);
            continue;
          }

          // Primary Freehand `shell` tool
          const command = String(args.command || '');
          const timeoutSec =
            typeof args.timeout_s === 'number' ? args.timeout_s : innerConfig.defaultCommandTimeoutSec;
          const classification = classifyCommand(command);
          const cmdHash = hashCommand(command);

          // Idempotency check for write ops on resumed runs
          if (classification.risk !== 'read') {
            const alreadyDone = this.db.findCompletedWriteOp(runId, cmdHash);
            if (alreadyDone) {
              const reuseOut = `[Idempotent skip] Command already completed earlier in this run:\n${alreadyDone.outputSummary || '(completed)'}`;
              workingMessages.push({ role: 'tool', toolCallId: tc.id, toolName: 'shell', content: reuseOut });
              this.db.saveWorkingContext(conversationId, workingMessages, false);
              continue;
            }
          }

          // Pause for explicit confirmation on destructive commands
          if (classification.risk === 'confirm') {
            const wop = this.db.recordWriteOp(runId, conversationId, cmdHash, command);
            this.db.updateWriteOp(wop.id, 'ambiguous', classification.reason || 'Confirmation required');
            const pendingAction = {
              writeOpId: wop.id,
              command,
              reason: classification.reason || 'Potentially destructive command requires explicit confirmation.',
              createdAt: new Date().toISOString(),
            };
            this.db.updateRun(runId, {
              status: 'waiting_confirmation',
              stopReason: 'confirmation_required',
              pendingAction,
            });
            this.emit(runId, conversationId, 'confirmation_required', { pendingAction });
            return;
          }

          const writeOp =
            classification.risk === 'write'
              ? this.db.recordWriteOp(runId, conversationId, cmdHash, command)
              : null;

          this.emit(runId, conversationId, 'tool_started', {
            tool: 'shell',
            command,
            risk: classification.risk,
          });

          const shellRes = await executeWorkspaceShell({
            command,
            cwd: project.rootPath,
            timeoutSec,
            signal: controller.signal,
            extraSecrets,
            onOutputChunk: (chunk) => {
              this.emit(runId, conversationId, 'tool_output', { tool: 'shell', chunk });
            },
          });

          if (writeOp) {
            this.db.updateWriteOp(
              writeOp.id,
              shellRes.aborted ? 'ambiguous' : 'completed',
              shellRes.combinedForModel.slice(0, 500)
            );
          }

          this.emit(runId, conversationId, 'tool_finished', {
            tool: 'shell',
            command,
            exitCode: shellRes.exitCode,
            timedOut: shellRes.timedOut,
            aborted: shellRes.aborted,
            durationMs: shellRes.durationMs,
            output: shellRes.combinedForModel,
            spooledPath: shellRes.spooledPath,
          });

          this.db.addMessage(conversationId, 'tool', shellRes.combinedForModel, runId, {
            tool: 'shell',
            command,
            exitCode: shellRes.exitCode,
            durationMs: shellRes.durationMs,
            spooledPath: shellRes.spooledPath,
          });

          workingMessages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: 'shell',
            content: shellRes.combinedForModel,
          });
          this.db.saveWorkingContext(conversationId, workingMessages, false);

          if (shellRes.aborted) {
            this.db.updateRun(runId, {
              status: 'stopped',
              stopReason: 'user_stopped',
              finishedAt: new Date().toISOString(),
            });
            this.emit(runId, conversationId, 'run_stopped', { reason: 'user_stopped' });
            return;
          }
        }
      }

      // Max turns reached
      const msg = `Reached maximum turns (${innerConfig.maxTurnsPerRun}). Click Resume to continue.`;
      this.db.updateRun(runId, {
        status: 'stopped',
        stopReason: 'max_turns',
        errorMessage: msg,
        finishedAt: new Date().toISOString(),
      });
      this.emit(runId, conversationId, 'run_stopped', { reason: 'max_turns', message: msg });
    } catch (err) {
      const error = err as Error;
      if (error.name === 'AbortError' || controller.signal.aborted) {
        this.db.updateRun(runId, {
          status: 'stopped',
          stopReason: 'user_stopped',
          finishedAt: new Date().toISOString(),
        });
        this.emit(runId, conversationId, 'run_stopped', { reason: 'user_stopped' });
      } else {
        this.db.updateRun(runId, {
          status: 'failed',
          stopReason: 'error',
          errorMessage: error.message,
          finishedAt: new Date().toISOString(),
        });
        this.emit(runId, conversationId, 'run_failed', { error: error.message });
      }
    } finally {
      this.activeControllers.delete(runId);
    }
  }
}
