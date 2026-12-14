import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CapabilityItem,
  InnerModelConfig,
  Project,
  ProposalRecord,
  TrialRunRecord,
  TrialSideResult,
} from '../../shared/types.js';
import type { WishDB } from '../db.js';
import {
  createInnerLLMClient,
  estimateCostUsd,
  type ChatMessage,
  type ToolDefinition,
} from '../llm/index.js';
import { buildFreehandSystemPrompt, selectCapabilitiesForRun } from '../harness/inner.js';
import { executeWorkspaceShell } from '../harness/shell.js';
import { listWorkspaceFiles, readWorkspaceFile, writeWorkspaceFile } from '../harness/workspace.js';
import { computeCandidateCapabilities } from './capabilities.js';

const SKIP_COPY_NAMES = new Set(['.git', 'node_modules', 'dist', 'report', '.wishharness']);

const TRIAL_TOOLS: ToolDefinition[] = [
  {
    name: 'shell',
    description: 'Run a bash command inside this isolated trial workspace.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeout_s: { type: 'number' },
      },
      required: ['command'],
    },
  },
  {
    name: 'read_file',
    description: 'Read a file relative to this isolated trial workspace.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Write a file relative to this isolated trial workspace.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
];

function cloneWorkspaceToSnapshot(sourceRoot: string, targetDir: string): void {
  fs.mkdirSync(targetDir, { recursive: true });
  const copyDir = (src: string, dst: string) => {
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (SKIP_COPY_NAMES.has(entry.name)) continue;
      const srcPath = path.join(src, entry.name);
      const dstPath = path.join(dst, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(dstPath, { recursive: true });
        copyDir(srcPath, dstPath);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, dstPath);
      }
    }
  };
  copyDir(sourceRoot, targetDir);
}

export function materializeScriptCapabilities(workspaceRoot: string, capabilities: CapabilityItem[]): string[] {
  const created: string[] = [];
  const scripts = capabilities.filter((c) => c.enabled && c.type === 'script' && c.scriptCode);
  if (scripts.length === 0) return created;

  const scriptsDir = path.join(workspaceRoot, '.wishharness', 'scripts');
  fs.mkdirSync(scriptsDir, { recursive: true });
  for (const s of scripts) {
    const safeName = path.basename(s.key);
    const fullPath = path.join(scriptsDir, safeName);
    fs.writeFileSync(fullPath, s.scriptCode!, { encoding: 'utf8', mode: 0o755 });
    created.push(path.join('.wishharness', 'scripts', safeName));
  }
  return created;
}

function selectTrialPrompt(
  db: WishDB,
  project: Project,
  proposal: ProposalRecord,
  customPrompt?: string
): { prompt: string; caseSource: TrialRunRecord['caseSource']; isSingleCase: boolean } {
  if (customPrompt && customPrompt.trim()) {
    return { prompt: customPrompt.trim(), caseSource: 'synthetic', isSingleCase: true };
  }

  // Prefer a holdout conversation (not in proposal.selectedConversationIds) to prevent overfitting
  const selectedSet = new Set(proposal.selectedConversationIds);
  const allConvs = db.listConversations(project.id, false);

  for (const c of allConvs) {
    if (selectedSet.has(c.id)) continue;
    const msgs = db.listMessages(c.id);
    const firstUser = msgs.find((m) => m.role === 'user' && m.content.trim().length > 10 && !m.content.includes('[MOCK:'));
    if (firstUser) {
      return { prompt: firstUser.content.trim(), caseSource: 'holdout', isSingleCase: true };
    }
  }

  // Fallback to selected conversation prompt
  for (const id of proposal.selectedConversationIds) {
    const msgs = db.listMessages(id);
    const firstUser = msgs.find((m) => m.role === 'user' && m.content.trim().length > 10 && !m.content.includes('[MOCK:'));
    if (firstUser) {
      return { prompt: firstUser.content.trim(), caseSource: 'selected', isSingleCase: true };
    }
  }

  return {
    prompt: 'Inspect runs/ and summarize all experiment metrics into report/comparison.md',
    caseSource: 'synthetic',
    isSingleCase: true,
  };
}

function evaluateTrialChecks(
  status: TrialSideResult['status'],
  finalOutput: string,
  artifacts: Array<{ path: string; preview: string }>,
  hadToolError: boolean,
  proposal: ProposalRecord
): Array<{ name: string; passed: boolean; detail: string }> {
  const combined = [finalOutput, ...artifacts.map((a) => a.preview)].join('\n');
  const checks: Array<{ name: string; passed: boolean; detail: string }> = [
    {
      name: 'Completed cleanly',
      passed: status === 'completed',
      detail: status === 'completed' ? 'Trial run reached terminal completed state.' : `Ended in state: ${status}`,
    },
    {
      name: 'Zero tool errors',
      passed: !hadToolError,
      detail: hadToolError ? 'One or more shell/file tool calls returned non-zero exit code.' : 'All tool invocations exited 0.',
    },
    {
      name: 'Generated workspace artifact',
      passed: artifacts.length > 0,
      detail:
        artifacts.length > 0
          ? `Produced ${artifacts.length} file(s): ${artifacts.map((a) => a.path).join(', ')}`
          : 'No new output artifacts detected in trial workdir.',
    },
    {
      name: 'Structured comparison table',
      passed: /\|.*\|.*\|/.test(combined) && /\|[\s-:|]+\|/.test(combined),
      detail: /\|[\s-:|]+\|/.test(combined)
        ? 'Contains formatted Markdown comparison table.'
        : 'No structured Markdown table detected.',
    },
  ];

  const mentionsMissing = proposal.changes.some((c) => /MISSING|missing/i.test(c.content + ' ' + c.name));
  if (mentionsMissing || /missing|缺失/i.test(proposal.goal || '')) {
    const flagged = /\bMISSING\b/.test(combined);
    checks.push({
      name: 'Explicit MISSING value flagging',
      passed: flagged,
      detail: flagged
        ? 'Explicitly flags missing metric cells with `MISSING`.'
        : 'Missing data cells were not explicitly marked as `MISSING`.',
    });
  }

  return checks;
}

async function executeIsolatedTrialSide(params: {
  label: string;
  versionId: string | null;
  project: Project;
  workDir: string;
  capabilities: CapabilityItem[];
  prompt: string;
  innerConfig: InnerModelConfig;
  extraSecrets: string[];
  proposal: ProposalRecord;
}): Promise<TrialSideResult> {
  const started = Date.now();
  const { label, versionId, project, workDir, capabilities, prompt, innerConfig, extraSecrets, proposal } = params;

  // Materialize any script capabilities inside this isolated trial directory
  materializeScriptCapabilities(workDir, capabilities);

  const selectedCaps = selectCapabilitiesForRun(capabilities, prompt);
  const trialProject: Project = { ...project, rootPath: workDir };
  const systemPrompt = buildFreehandSystemPrompt(trialProject, selectedCaps);
  const client = createInnerLLMClient(innerConfig);

  const beforeFiles = new Set(
    listWorkspaceFiles(workDir, '', 4)
      .filter((f) => f.type === 'file')
      .map((f) => f.path)
  );

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: prompt },
  ];

  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  let toolCalls = 0;
  let hadToolError = false;
  let finalOutput = '';
  let status: TrialSideResult['status'] = 'completed';

  const maxTurns = Math.min(innerConfig.maxTurnsPerRun, 8);

  try {
    for (let turn = 1; turn <= maxTurns; turn++) {
      const res = await client.completeTurn({ messages, tools: TRIAL_TOOLS });
      inputTokens += res.usage.inputTokens;
      outputTokens += res.usage.outputTokens;
      costUsd = Number((costUsd + estimateCostUsd(innerConfig.model, res.usage.inputTokens, res.usage.outputTokens)).toFixed(6));

      messages.push({
        role: 'assistant',
        content: res.content,
        toolCalls: res.toolCalls.length > 0 ? res.toolCalls : undefined,
      });

      if (res.content.trim()) finalOutput = res.content;

      if (res.toolCalls.length === 0) break;

      for (const tc of res.toolCalls) {
        toolCalls += 1;
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.argumentsJson || '{}') as Record<string, unknown>;
        } catch {
          args = {};
        }

        let toolOut = '';
        if (tc.name === 'read_file') {
          try {
            toolOut = readWorkspaceFile(workDir, String(args.path || '')).content;
          } catch (e) {
            hadToolError = true;
            toolOut = `Error: ${(e as Error).message}`;
          }
        } else if (tc.name === 'write_file') {
          try {
            const w = writeWorkspaceFile(workDir, String(args.path || ''), String(args.content ?? ''));
            toolOut = `Wrote ${w.bytesWritten} bytes to ${w.path}`;
          } catch (e) {
            hadToolError = true;
            toolOut = `Error: ${(e as Error).message}`;
          }
        } else {
          const shellRes = await executeWorkspaceShell({
            command: String(args.command || ''),
            cwd: workDir,
            timeoutSec: Math.min(Number(args.timeout_s || 20), 45),
            extraSecrets,
            sandboxMode: 'trial-sandbox',
          });
          if (shellRes.exitCode !== 0 || shellRes.timedOut) hadToolError = true;
          toolOut = shellRes.combinedForModel;
        }

        messages.push({
          role: 'tool',
          toolCallId: tc.id,
          toolName: tc.name,
          content: toolOut,
        });
      }
    }
  } catch (err) {
    status = 'failed';
    finalOutput = `Trial error: ${(err as Error).message}`;
  }

  // Collect newly created artifacts (excluding internal .wishharness scripts)
  const afterFiles = listWorkspaceFiles(workDir, '', 4).filter(
    (f) => f.type === 'file' && !f.path.startsWith('.wishharness/')
  );
  const artifacts: Array<{ path: string; preview: string }> = [];
  for (const f of afterFiles) {
    if (!beforeFiles.has(f.path) || f.path.startsWith('report/')) {
      try {
        const content = readWorkspaceFile(workDir, f.path, 16_000).content;
        artifacts.push({ path: f.path, preview: content.slice(0, 3000) });
      } catch {
        // ignore
      }
    }
  }

  const checks = evaluateTrialChecks(status, finalOutput, artifacts, hadToolError, proposal);

  return {
    versionId,
    label,
    status,
    finalOutput,
    artifacts,
    checks,
    inputTokens,
    outputTokens,
    costUsd,
    durationMs: Date.now() - started,
    toolCalls,
    loadedCapabilityNames: selectedCaps.map((c) => c.name),
  };
}

export async function runSandboxedABTrial(
  db: WishDB,
  proposalId: string,
  customPrompt?: string
): Promise<TrialRunRecord> {
  const proposal = db.getProposal(proposalId);
  if (!proposal) throw new Error(`Proposal not found: ${proposalId}`);
  const project = db.getProject(proposal.projectId);
  if (!project) throw new Error(`Project not found: ${proposal.projectId}`);

  const settings = db.getSettings();
  const extraSecrets = [settings.inner.apiKey, settings.proposer.apiKey].filter(Boolean);

  const baselineVersionId = proposal.baseVersionId;
  const baselineCaps = baselineVersionId ? db.listCapabilitiesForVersion(baselineVersionId) : [];

  const candidateDrafts = computeCandidateCapabilities(baselineCaps, proposal.changes, false);
  const candidateCaps: CapabilityItem[] = candidateDrafts.map((d, idx) => ({
    ...d,
    id: `cand_cap_${idx}`,
    projectId: project.id,
    versionId: 'candidate_preview',
    createdAt: new Date().toISOString(),
  }));

  const { prompt, caseSource, isSingleCase } = selectTrialPrompt(db, project, proposal, customPrompt);

  const trial = db.createTrialRun({
    proposalId: proposal.id,
    projectId: project.id,
    caseSource,
    isSingleCase,
    inputPrompt: prompt,
    baselineVersionId,
  });

  const trialRoot = fs.mkdtempSync(path.join(os.tmpdir(), `wishharness-trial-${trial.id}-`));
  const baselineDir = path.join(trialRoot, 'baseline');
  const candidateDir = path.join(trialRoot, 'candidate');

  try {
    cloneWorkspaceToSnapshot(project.rootPath, baselineDir);
    cloneWorkspaceToSnapshot(project.rootPath, candidateDir);

    const [baselineResult, candidateResult] = await Promise.all([
      executeIsolatedTrialSide({
        label: baselineVersionId ? 'Baseline (Active)' : 'Baseline (v0)',
        versionId: baselineVersionId,
        project,
        workDir: baselineDir,
        capabilities: baselineCaps,
        prompt,
        innerConfig: settings.inner,
        extraSecrets,
        proposal,
      }),
      executeIsolatedTrialSide({
        label: 'Candidate Proposal',
        versionId: 'candidate',
        project,
        workDir: candidateDir,
        capabilities: candidateCaps,
        prompt,
        innerConfig: settings.inner,
        extraSecrets,
        proposal,
      }),
    ]);

    const baselinePassed = baselineResult.checks.filter((c) => c.passed).length;
    const candidatePassed = candidateResult.checks.filter((c) => c.passed).length;
    const totalChecks = Math.max(baselineResult.checks.length, candidateResult.checks.length);

    let verdict: NonNullable<TrialRunRecord['comparison']>['verdict'] = 'inconclusive';
    if (candidatePassed > baselinePassed) verdict = 'improved';
    else if (candidatePassed < baselinePassed) verdict = 'regressed';
    else if (candidatePassed === totalChecks && baselinePassed === totalChecks) verdict = 'mixed';

    const summary =
      verdict === 'improved'
        ? `Candidate passed ${candidatePassed}/${totalChecks} checks vs Baseline ${baselinePassed}/${totalChecks} (+${
            candidatePassed - baselinePassed
          }).`
        : verdict === 'regressed'
          ? `Candidate regressed: ${candidatePassed}/${totalChecks} vs Baseline ${baselinePassed}/${totalChecks}.`
          : `Both sides passed ${candidatePassed}/${totalChecks} checks; inspect output previews for qualitative gains.`;

    return db.updateTrialRun(trial.id, {
      status: 'completed',
      baselineResult,
      candidateResult,
      comparison: {
        verdict,
        summary,
        baselinePassed,
        candidatePassed,
        totalChecks,
      },
      finishedAt: new Date().toISOString(),
    })!;
  } catch (err) {
    return db.updateTrialRun(trial.id, {
      status: 'failed',
      comparison: {
        verdict: 'inconclusive',
        summary: `Trial execution failed: ${(err as Error).message}`,
        baselinePassed: 0,
        candidatePassed: 0,
        totalChecks: 0,
      },
      finishedAt: new Date().toISOString(),
    })!;
  } finally {
    fs.rmSync(trialRoot, { recursive: true, force: true });
  }
}
