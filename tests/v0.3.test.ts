import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/app.js';

function createTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-v03-test-'));
  fs.cpSync(path.resolve(process.cwd(), 'examples/exp-analysis'), dir, { recursive: true });
  return dir;
}

async function waitForRun(baseUrl: string, runId: string, terminal: string[], timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/runs/${runId}`);
    const data = (await res.json()) as { run: { status: string } };
    if (terminal.includes(data.run.status)) return data;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for run ${runId}`);
}

describe('WishHarness v0.3 Sandboxed A/B Trial Runner & Optimization Memory', () => {
  let tmpDataDir: string;
  let tmpWorkspace: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeEach(async () => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-data-v03-'));
    tmpWorkspace = createTempWorkspace();
    process.env.WISHHARNESS_DATA_DIR = tmpDataDir;
    process.env.WISHHARNESS_INNER_PROVIDER = 'mock-scripted';
    process.env.WISHHARNESS_PROPOSER_MODE = 'mock-proposer';

    const ctx = createApp({ dbPath: path.join(tmpDataDir, 'test.db') });
    const server = ctx.app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    closeServer = () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          ctx.db.close();
          resolve();
        });
      });
  });

  afterEach(async () => {
    await closeServer();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  });

  it('runs isolated A/B trial preferring holdout prompt without modifying live workspace, verifies improvement, and feeds history to next evolution', async () => {
    const { project } = (await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath: tmpWorkspace }),
      })
    ).json()) as { project: { id: string } };

    // Selected conversation
    const { conversation: trainConv } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };
    const { run: r1 } = (await (
      await fetch(`${baseUrl}/api/conversations/${trainConv.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Inspect runs/ and summarize experiment metrics into report/comparison.md' }),
      })
    ).json()) as { run: { id: string } };
    await waitForRun(baseUrl, r1.id, ['completed']);

    // Holdout conversation (not selected for evolution)
    const { conversation: holdoutConv } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };
    const { run: r2 } = (await (
      await fetch(`${baseUrl}/api/conversations/${holdoutConv.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Compare all experiment runs under runs/ and write report/comparison.md' }),
      })
    ).json()) as { run: { id: string } };
    await waitForRun(baseUrl, r2.id, ['completed']);

    // Remove live report/comparison.md before trial to prove trial does NOT touch live workspace!
    fs.rmSync(path.join(tmpWorkspace, 'report'), { recursive: true, force: true });

    // Evolve using ONLY trainConv
    const { proposal } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/evolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          selectedConversationIds: [trainConv.id],
          goal: 'Standardize experiment comparison table and flag MISSING values',
        }),
      })
    ).json()) as { proposal: { id: string } };

    // Run Sandboxed A/B Trial
    const trialRes = await fetch(`${baseUrl}/api/proposals/${proposal.id}/trial`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(trialRes.status).toBe(201);
    const { trial } = (await trialRes.json()) as {
      trial: {
        status: string;
        caseSource: string;
        isSingleCase: boolean;
        comparison: { verdict: string; candidatePassed: number; baselinePassed: number };
        candidateResult: { artifacts: Array<{ path: string; preview: string }> };
      };
    };

    expect(trial.status).toBe('completed');
    expect(trial.caseSource).toBe('holdout');
    expect(trial.isSingleCase).toBe(true);
    expect(trial.comparison.verdict).toBe('improved');
    expect(trial.comparison.candidatePassed).toBeGreaterThan(trial.comparison.baselinePassed);
    expect(trial.candidateResult.artifacts[0]?.preview).toContain('MISSING');

    // Live workspace must remain completely untouched by the trial!
    expect(fs.existsSync(path.join(tmpWorkspace, 'report/comparison.md'))).toBe(false);

    // Apply verified proposal -> capabilities marked verified=true
    const { version } = (await (
      await fetch(`${baseUrl}/api/proposals/${proposal.id}/apply`, { method: 'POST' })
    ).json()) as { version: { capabilities: Array<{ verified: boolean }> } };
    expect(version.capabilities.every((c) => c.verified)).toBe(true);

    // Next evolution includes trial history in prior_evolution_history.json
    const { proposal: prop2 } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/evolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selectedConversationIds: [trainConv.id] }),
      })
    ).json()) as { proposal: { stageDir: string } };
    const priorHistory = JSON.parse(
      fs.readFileSync(path.join(prop2.stageDir, 'prior_evolution_history.json'), 'utf8')
    ) as Array<{ trials: Array<{ verdict: string }> }>;
    expect(priorHistory[0].trials[0].verdict).toBe('improved');
  });
});
