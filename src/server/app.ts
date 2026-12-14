import express, { type Request, type Response } from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { APP_VERSION, detectClaudeBinary, maskSettingsForClient } from './config.js';
import { WishDB } from './db.js';
import {
  applyProposalToProject,
  computeProposalDiff,
  rollbackProjectVersion,
  syncWorkspaceScripts,
} from './evolution/capabilities.js';
import { exportProjectCapabilityPack, importCapabilityPackToProject } from './evolution/packs.js';
import { EvolutionManager } from './evolution/proposer.js';
import { runSandboxedABTrial } from './evolution/trial.js';
import { InnerHarnessManager } from './harness/inner.js';
import { getWorkspaceDiffs, listWorkspaceFiles, readWorkspaceFile } from './harness/workspace.js';

export interface AppContext {
  app: express.Express;
  db: WishDB;
  harness: InnerHarnessManager;
  evolution: EvolutionManager;
  recoveredRuns: number;
}

const openProjectSchema = z.object({
  rootPath: z.string().min(1),
  name: z.string().optional(),
});

const createConversationSchema = z.object({
  title: z.string().optional(),
});

const patchConversationSchema = z.object({
  title: z.string().optional(),
  archived: z.boolean().optional(),
});

const sendMessageSchema = z.object({
  content: z.string().min(1),
});

const confirmWriteSchema = z.object({
  decision: z.enum(['approve', 'skip']),
});

const settingsPatchSchema = z.object({
  inner: z
    .object({
      provider: z.enum(['openai', 'anthropic', 'mock-scripted']).optional(),
      model: z.string().min(1).optional(),
      baseUrl: z.string().min(1).optional(),
      apiKey: z.string().optional(),
      contextWindowTokens: z.number().int().min(4000).max(1_000_000).optional(),
      compactionThresholdTokens: z.number().int().min(1000).max(500_000).optional(),
      maxTurnsPerRun: z.number().int().min(1).max(64).optional(),
      defaultCommandTimeoutSec: z.number().int().min(5).max(300).optional(),
      maxCostUsdPerRun: z.number().min(0).max(100).optional(),
    })
    .optional(),
  proposer: z
    .object({
      mode: z.enum(['claude-cli', 'api-fallback', 'mock-proposer', 'disabled']).optional(),
      claudePath: z.string().optional(),
      model: z.string().optional(),
      baseUrl: z.string().optional(),
      apiKey: z.string().optional(),
      maxBudgetUsd: z.number().min(0).max(50).optional(),
      maxSeconds: z.number().int().min(10).max(600).optional(),
      maxTurns: z.number().int().min(1).max(30).optional(),
    })
    .optional(),
  theme: z.enum(['light', 'dark']).optional(),
});

export function createApp(options?: { dbPath?: string; staticDir?: string }): AppContext {
  const db = new WishDB(options?.dbPath);
  const harness = new InnerHarnessManager(db);
  const evolution = new EvolutionManager(db);
  const recoveredRuns = harness.recoverIncompleteRuns();

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '4mb' }));

  const exampleProjectPath = path.resolve(process.cwd(), 'examples', 'exp-analysis');

  // ---- Health & Settings ----
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      version: APP_VERSION,
      claudeDetected: Boolean(detectClaudeBinary()),
      recoveredRuns,
      exampleProjectPath: fs.existsSync(exampleProjectPath) ? exampleProjectPath : null,
    });
  });

  app.get('/api/settings', (_req, res) => {
    const settings = db.getSettings();
    res.json({
      settings: maskSettingsForClient(settings),
      claudeDetected: Boolean(detectClaudeBinary()),
      exampleProjectPath: fs.existsSync(exampleProjectPath) ? exampleProjectPath : null,
    });
  });

  app.put('/api/settings', (req, res) => {
    const parsed = settingsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid settings payload', details: parsed.error.flatten() });
      return;
    }
    const saved = db.saveSettings(parsed.data as Parameters<WishDB['saveSettings']>[0]);
    res.json({ settings: maskSettingsForClient(saved) });
  });

  app.post('/api/settings/test', async (_req, res) => {
    const settings = db.getSettings();
    const innerResult: { ok: boolean; detail: string } = { ok: false, detail: '' };
    const proposerResult: { ok: boolean; detail: string } = { ok: false, detail: '' };

    // Test inner model config
    if (settings.inner.provider === 'mock-scripted') {
      innerResult.ok = true;
      innerResult.detail = '[TEST MOCK] Offline scripted inner model ready (tests/acceptance only).';
    } else if (!settings.inner.apiKey && !settings.inner.baseUrl.includes('localhost') && !settings.inner.baseUrl.includes('127.0.0.1')) {
      innerResult.ok = false;
      innerResult.detail = `No API key configured for ${settings.inner.provider}.`;
    } else {
      try {
        const probeUrl =
          settings.inner.provider === 'anthropic'
            ? `${settings.inner.baseUrl.replace(/\/+$/, '')}/v1/models`
            : `${settings.inner.baseUrl.replace(/\/+$/, '')}/models`;
        const headers: Record<string, string> =
          settings.inner.provider === 'anthropic'
            ? { 'x-api-key': settings.inner.apiKey, 'anthropic-version': '2023-06-01' }
            : settings.inner.apiKey
              ? { Authorization: `Bearer ${settings.inner.apiKey}` }
              : {};
        const r = await fetch(probeUrl, { headers, signal: AbortSignal.timeout(5000) });
        innerResult.ok = r.ok || r.status === 404; // some compatible gateways don't expose /models
        innerResult.detail = r.ok
          ? `Connected (${r.status}) to ${settings.inner.baseUrl}`
          : `Endpoint responded with HTTP ${r.status}`;
      } catch (err) {
        innerResult.ok = false;
        innerResult.detail = `Connection failed: ${(err as Error).message}`;
      }
    }

    // Test outer proposer config
    if (settings.proposer.mode === 'mock-proposer') {
      proposerResult.ok = true;
      proposerResult.detail = '[TEST MOCK] Offline evolution proposer ready (tests/acceptance only).';
    } else if (settings.proposer.mode === 'disabled') {
      proposerResult.ok = false;
      proposerResult.detail = 'Outer proposer is currently disabled.';
    } else if (settings.proposer.mode === 'claude-cli') {
      const bin = detectClaudeBinary();
      proposerResult.ok = Boolean(bin);
      proposerResult.detail = bin
        ? `Claude Code CLI detected at ${bin}`
        : `Claude Code CLI ("${settings.proposer.claudePath}") not found in PATH.`;
    } else {
      proposerResult.ok = Boolean(settings.proposer.apiKey);
      proposerResult.detail = settings.proposer.apiKey
        ? `API fallback configured (${settings.proposer.model})`
        : 'API fallback key is not configured.';
    }

    res.json({ inner: innerResult, proposer: proposerResult });
  });

  // ---- Projects ----
  app.get('/api/projects', (_req, res) => {
    res.json({ projects: db.listProjects() });
  });

  app.post('/api/projects', (req, res) => {
    const parsed = openProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'rootPath is required' });
      return;
    }
    try {
      const project = db.openOrCreateProject(parsed.data.rootPath, parsed.data.name);
      res.status(201).json({ project });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/projects/:projectId', (req, res) => {
    const project = db.getProject(req.params.projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const conversations = db.listConversations(project.id, true);
    const activeVersion = project.activeCapabilityVersionId
      ? db.getCapabilityVersion(project.activeCapabilityVersionId)
      : null;
    res.json({ project, conversations, activeVersion });
  });

  // ---- Conversations ----
  app.get('/api/projects/:projectId/conversations', (req, res) => {
    const project = db.getProject(req.params.projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const includeArchived = req.query.includeArchived !== 'false';
    res.json({ conversations: db.listConversations(project.id, includeArchived) });
  });

  app.post('/api/projects/:projectId/conversations', (req, res) => {
    const project = db.getProject(req.params.projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const parsed = createConversationSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid conversation payload' });
      return;
    }
    const conversation = db.createConversation(project.id, parsed.data.title);
    res.status(201).json({ conversation });
  });

  app.patch('/api/conversations/:conversationId', (req, res) => {
    const parsed = patchConversationSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid patch payload' });
      return;
    }
    const updated = db.updateConversation(req.params.conversationId, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    res.json({ conversation: updated });
  });

  app.get('/api/conversations/:conversationId/messages', (req, res) => {
    const conversation = db.getConversation(req.params.conversationId);
    if (!conversation) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const messages = db.listMessages(conversation.id);
    const runs = db.listRuns(conversation.id);
    const ctx = db.getWorkingContext(conversation.id);
    res.json({
      conversation,
      messages,
      runs,
      workingContextMeta: {
        messageCount: ctx.messages.length,
        compactionCount: ctx.compactionCount,
        lastCompactedAt: ctx.lastCompactedAt,
      },
    });
  });

  app.post('/api/conversations/:conversationId/messages', async (req, res) => {
    const parsed = sendMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Message content is required' });
      return;
    }
    try {
      const result = await harness.startMessageRun(req.params.conversationId, parsed.data.content);
      res.status(201).json(result);
    } catch (err) {
      const msg = (err as Error).message;
      const code = msg.includes('not found') ? 404 : msg.includes('active run') ? 409 : 400;
      res.status(code).json({ error: msg });
    }
  });

  // ---- SSE Streaming with Last-Event-ID Replay ----
  const setupSSE = (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const headerLastId = req.header('last-event-id');
    const queryAfter = req.query.afterSeq ? Number(req.query.afterSeq) : 0;
    const afterSeq = Number(headerLastId || queryAfter || 0) || 0;

    const sendEvent = (evt: { seq: number; type: string; [k: string]: unknown }) => {
      res.write(`id: ${evt.seq}\n`);
      res.write(`event: ${evt.type}\n`);
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    };

    const heartbeat = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 15_000);

    return { afterSeq, sendEvent, heartbeat };
  };

  app.get('/api/conversations/:conversationId/stream', (req, res) => {
    const conv = db.getConversation(req.params.conversationId);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const { afterSeq, sendEvent, heartbeat } = setupSSE(req, res);
    let lastSentSeq = afterSeq;

    // Replay missed persisted events from SQLite
    const backlog = db.listConversationEvents(conv.id, afterSeq);
    for (const evt of backlog) {
      sendEvent(evt as unknown as { seq: number; type: string });
      if (evt.seq > lastSentSeq) lastSentSeq = evt.seq;
    }

    const unsubscribe = harness.subscribeConversation(conv.id, (evt) => {
      if (evt.seq <= lastSentSeq) return;
      lastSentSeq = evt.seq;
      sendEvent(evt as unknown as { seq: number; type: string });
    });

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  app.get('/api/runs/:runId/stream', (req, res) => {
    const run = db.getRun(req.params.runId);
    if (!run) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    const { afterSeq, sendEvent, heartbeat } = setupSSE(req, res);
    let lastSentSeq = afterSeq;

    const backlog = db.listRunEvents(run.id, afterSeq);
    for (const evt of backlog) {
      sendEvent(evt as unknown as { seq: number; type: string });
      if (evt.seq > lastSentSeq) lastSentSeq = evt.seq;
    }

    const unsubscribe = harness.subscribeRun(run.id, (evt) => {
      if (evt.seq <= lastSentSeq) return;
      lastSentSeq = evt.seq;
      sendEvent(evt as unknown as { seq: number; type: string });
    });

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // ---- Runs Control ----
  app.get('/api/runs/:runId', (req, res) => {
    const run = db.getRun(req.params.runId);
    if (!run) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    const afterSeq = req.query.afterSeq ? Number(req.query.afterSeq) : 0;
    const events = db.listRunEvents(run.id, afterSeq);
    res.json({ run, events });
  });

  app.post('/api/runs/:runId/stop', (req, res) => {
    const run = harness.stopRun(req.params.runId);
    if (!run) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    res.json({ run });
  });

  app.post('/api/runs/:runId/resume', async (req, res) => {
    try {
      const run = await harness.resumeRun(req.params.runId);
      res.json({ run });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/runs/:runId/confirm-write', async (req, res) => {
    const parsed = confirmWriteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'decision must be "approve" or "skip"' });
      return;
    }
    try {
      const run = await harness.confirmWriteOp(req.params.runId, parsed.data.decision);
      res.json({ run });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Workspace Files & Diffs ----
  app.get('/api/projects/:projectId/workspace/files', (req, res) => {
    const project = db.getProject(req.params.projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const relDir = typeof req.query.dir === 'string' ? req.query.dir : '';
    try {
      const files = listWorkspaceFiles(project.rootPath, relDir);
      res.json({ files });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/projects/:projectId/workspace/file', (req, res) => {
    const project = db.getProject(req.params.projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    if (!relPath) {
      res.status(400).json({ error: 'path query parameter is required' });
      return;
    }
    try {
      const file = readWorkspaceFile(project.rootPath, relPath);
      res.json({ file });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/projects/:projectId/workspace/diffs', (req, res) => {
    const project = db.getProject(req.params.projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    try {
      const diffs = getWorkspaceDiffs(project.rootPath);
      res.json({ diffs });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Capabilities & Manual Evolution Loop ----
  app.get('/api/projects/:projectId/capabilities', (req, res) => {
    const project = db.getProject(req.params.projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const activeVersion = project.activeCapabilityVersionId
      ? db.getCapabilityVersion(project.activeCapabilityVersionId)
      : null;
    const versions = db.listCapabilityVersions(project.id);
    const proposals = db.listProposals(project.id);
    res.json({ activeVersion, versions, proposals });
  });

  app.post('/api/projects/:projectId/evolve', async (req, res) => {
    const schema = z.object({
      selectedConversationIds: z.array(z.string()),
      goal: z.string().max(1000).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'selectedConversationIds array is required' });
      return;
    }
    try {
      const proposal = await evolution.startEvolution({
        projectId: req.params.projectId,
        selectedConversationIds: parsed.data.selectedConversationIds,
        goal: parsed.data.goal,
      });
      const baseCaps = proposal.baseVersionId ? db.listCapabilitiesForVersion(proposal.baseVersionId) : [];
      const diff = computeProposalDiff(baseCaps, proposal.changes);
      res.status(201).json({ proposal, diff });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/proposals/:proposalId', (req, res) => {
    const proposal = db.getProposal(req.params.proposalId);
    if (!proposal) {
      res.status(404).json({ error: 'Proposal not found' });
      return;
    }
    const baseCaps = proposal.baseVersionId ? db.listCapabilitiesForVersion(proposal.baseVersionId) : [];
    const diff = computeProposalDiff(baseCaps, proposal.changes);
    const trials = db.listTrialRuns(proposal.id);
    res.json({ proposal, diff, trials });
  });

  app.post('/api/proposals/:proposalId/apply', (req, res) => {
    const proposal = db.getProposal(req.params.proposalId);
    if (!proposal) {
      res.status(404).json({ error: 'Proposal not found' });
      return;
    }
    const allowUnverifiedScripts = Boolean((req.body as Record<string, unknown> | undefined)?.allowUnverifiedScripts);
    try {
      const trials = db.listTrialRuns(proposal.id);
      const verified = trials.some(
        (t) => t.status === 'completed' && (t.comparison?.verdict === 'improved' || t.comparison?.verdict === 'mixed')
      );
      const version = applyProposalToProject(db, proposal, { verified, allowUnverifiedScripts });
      res.json({ version, proposal: db.getProposal(proposal.id) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/proposals/:proposalId/trial', async (req, res) => {
    const schema = z.object({ inputPrompt: z.string().max(4000).optional() });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid trial payload' });
      return;
    }
    try {
      const trial = await runSandboxedABTrial(db, req.params.proposalId, parsed.data.inputPrompt);
      res.status(201).json({ trial });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/proposals/:proposalId/trials', (req, res) => {
    const proposal = db.getProposal(req.params.proposalId);
    if (!proposal) {
      res.status(404).json({ error: 'Proposal not found' });
      return;
    }
    res.json({ trials: db.listTrialRuns(proposal.id) });
  });

  app.post('/api/proposals/:proposalId/reject', (req, res) => {
    const proposal = db.getProposal(req.params.proposalId);
    if (!proposal) {
      res.status(404).json({ error: 'Proposal not found' });
      return;
    }
    const updated = db.updateProposal(proposal.id, { status: 'rejected' });
    res.json({ proposal: updated });
  });

  app.post('/api/proposals/:proposalId/cancel', (req, res) => {
    const updated = evolution.cancelProposal(req.params.proposalId);
    if (!updated) {
      res.status(404).json({ error: 'Proposal not found' });
      return;
    }
    res.json({ proposal: updated });
  });

  app.patch('/api/capabilities/:capabilityId', (req, res) => {
    const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'enabled boolean is required' });
      return;
    }
    const updated = db.toggleCapabilityEnabled(req.params.capabilityId, parsed.data.enabled);
    if (!updated) {
      res.status(404).json({ error: 'Capability not found' });
      return;
    }
    const project = db.getProject(updated.projectId);
    if (project && project.activeCapabilityVersionId === updated.versionId) {
      syncWorkspaceScripts(project.rootPath, db.listCapabilitiesForVersion(updated.versionId));
    }
    res.json({ capability: updated });
  });

  app.get('/api/projects/:projectId/capabilities/export', (req, res) => {
    try {
      const pack = exportProjectCapabilityPack(db, req.params.projectId);
      res.json({ pack });
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  app.post('/api/projects/:projectId/capabilities/import', (req, res) => {
    const body = req.body as { pack?: unknown; mode?: 'merge' | 'replace' };
    try {
      const version = importCapabilityPackToProject(
        db,
        req.params.projectId,
        body.pack ?? body,
        body.mode === 'replace' ? 'replace' : 'merge'
      );
      res.status(201).json({ version });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/projects/:projectId/capabilities/rollback', (req, res) => {
    const parsed = z.object({ versionId: z.string().nullable() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'versionId (string or null) is required' });
      return;
    }
    try {
      const result = rollbackProjectVersion(db, req.params.projectId, parsed.data.versionId);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Serve Built Frontend if present ----
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const staticDir = options?.staticDir || path.resolve(__dirname, '../../dist/web');
  if (fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      const indexHtml = path.join(staticDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        next();
      }
    });
  }

  return { app, db, harness, evolution, recoveredRuns };
}
