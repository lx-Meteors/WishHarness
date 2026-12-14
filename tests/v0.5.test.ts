import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/app.js';

function createTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-v05-test-'));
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

describe('WishHarness v0.5 Trial-Gated Script Tools & Capability Pack Import/Export', () => {
  let tmpDataDir: string;
  let wsA: string;
  let wsB: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeEach(async () => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-data-v05-'));
    wsA = createTempWorkspace();
    wsB = createTempWorkspace();
    process.env.WISHHARNESS_DATA_DIR = tmpDataDir;
    process.env.WISHHARNESS_INNER_PROVIDER = 'mock-scripted';
    process.env.WISHHARNESS_PROPOSER_MODE = 'mock-proposer';

    const ctx = createApp({ dbPath: path.join(tmpDataDir, 'test.db') });
    const server = ctx.app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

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
    fs.rmSync(wsA, { recursive: true, force: true });
    fs.rmSync(wsB, { recursive: true, force: true });
  });

  it('trial-gates script capabilities, materializes .wishharness/scripts/exp_compare.py, executes it in runs, and exports/imports pack across projects', async () => {
    const { project: projA } = (await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath: wsA, name: 'project-alpha' }),
      })
    ).json()) as { project: { id: string } };

    const { conversation: conv1 } = (await (
      await fetch(`${baseUrl}/api/projects/${projA.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };
    const { run: r1 } = (await (
      await fetch(`${baseUrl}/api/conversations/${conv1.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Inspect runs/ and summarize experiment metrics into report/comparison.md' }),
      })
    ).json()) as { run: { id: string } };
    await waitForRun(baseUrl, r1.id, ['completed']);

    // Evolve asking for a reusable python script tool
    const { proposal } = (await (
      await fetch(`${baseUrl}/api/projects/${projA.id}/evolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          selectedConversationIds: [conv1.id],
          goal: 'Create a reusable python script to normalize experiment runs and flag MISSING values',
        }),
      })
    ).json()) as { proposal: { id: string; changes: Array<{ type: string; key: string }> } };

    expect(proposal.changes.some((c) => c.type === 'script' && c.key === 'exp_compare.py')).toBe(true);

    // Attempting to apply BEFORE trial must be rejected (trial-gated!)
    const blockedApply = await fetch(`${baseUrl}/api/proposals/${proposal.id}/apply`, { method: 'POST' });
    expect(blockedApply.status).toBe(400);

    // Run Sandboxed A/B Trial first -> verifies the script runs cleanly in sandbox
    const trialRes = await fetch(`${baseUrl}/api/proposals/${proposal.id}/trial`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(trialRes.status).toBe(201);

    // Now Apply succeeds and materializes .wishharness/scripts/exp_compare.py!
    const okApply = await fetch(`${baseUrl}/api/proposals/${proposal.id}/apply`, { method: 'POST' });
    expect(okApply.status).toBe(200);
    const scriptPath = path.join(wsA, '.wishharness/scripts/exp_compare.py');
    expect(fs.existsSync(scriptPath)).toBe(true);

    // Run a new conversation that uses the materialized script tool!
    fs.rmSync(path.join(wsA, 'report'), { recursive: true, force: true });
    const { conversation: conv2 } = (await (
      await fetch(`${baseUrl}/api/projects/${projA.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };
    const { run: r2 } = (await (
      await fetch(`${baseUrl}/api/conversations/${conv2.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Compare experiment metrics under runs/ into report/comparison.md' }),
      })
    ).json()) as { run: { id: string } };
    await waitForRun(baseUrl, r2.id, ['completed']);
    expect(fs.readFileSync(path.join(wsA, 'report/comparison.md'), 'utf8')).toContain('MISSING');

    // Export capability pack from Project A and import into Project B!
    const exportRes = await fetch(`${baseUrl}/api/projects/${projA.id}/capabilities/export`);
    expect(exportRes.status).toBe(200);
    const { pack } = (await exportRes.json()) as {
      pack: { schemaVersion: string; capabilities: unknown[] };
    };
    expect(pack.schemaVersion).toBe('wishharness-pack/v1');
    expect(pack.capabilities.length).toBeGreaterThanOrEqual(3);

    const { project: projB } = (await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath: wsB, name: 'project-beta' }),
      })
    ).json()) as { project: { id: string } };

    const importRes = await fetch(`${baseUrl}/api/projects/${projB.id}/capabilities/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pack, mode: 'replace' }),
    });
    expect(importRes.status).toBe(201);
    // Script automatically materialized into Project B too!
    expect(fs.existsSync(path.join(wsB, '.wishharness/scripts/exp_compare.py'))).toBe(true);
  });
});
