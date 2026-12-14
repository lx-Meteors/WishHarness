import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/app.js';

function createTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-v02-test-'));
  fs.cpSync(path.resolve(process.cwd(), 'examples/exp-analysis'), dir, { recursive: true });
  return dir;
}

async function waitForRun(baseUrl: string, runId: string, terminal: string[], timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/runs/${runId}`);
    const data = (await res.json()) as { run: { status: string; loadedCapabilityIds: string[]; capabilityVersionId: string | null } };
    if (terminal.includes(data.run.status)) return data;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for run ${runId}`);
}

describe('WishHarness v0.2 Manual Evolution Loop & Outer Proposer', () => {
  let tmpDataDir: string;
  let tmpWorkspace: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeEach(async () => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-data-v02-'));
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

  it('evolves from selected conversations only, redacts secrets, previews diff, applies v1, affects next run, and rolls back', async () => {
    // 1. Open project & run baseline conversation
    const { project } = (await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath: tmpWorkspace }),
      })
    ).json()) as { project: { id: string } };

    const { conversation: conv1 } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };

    // Excluded private conversation with a secret that must NOT be leaked into staging dir
    const { conversation: excludedConv } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };

    await fetch(`${baseUrl}/api/conversations/${excludedConv.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Private note: EXCLUDED_SENTINEL_XYZ sk-1234567890abcdef123456' }),
    });

    const { run: run1 } = (await (
      await fetch(`${baseUrl}/api/conversations/${conv1.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: 'Inspect runs/ and summarize metrics into report/comparison.md. Note: my key sk-secretkey1234567890 should stay hidden.',
        }),
      })
    ).json()) as { run: { id: string } };

    await waitForRun(baseUrl, run1.id, ['completed', 'failed']);
    const baselineReport = fs.readFileSync(path.join(tmpWorkspace, 'report/comparison.md'), 'utf8');
    expect(baselineReport).not.toContain('MISSING');

    // 2. Invoke Evolve selecting ONLY conv1
    const evolveRes = await fetch(`${baseUrl}/api/projects/${project.id}/evolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selectedConversationIds: [conv1.id],
        goal: 'Standardize experiment comparison table and explicitly mark missing values as MISSING',
      }),
    });
    expect(evolveRes.status).toBe(201);
    const { proposal, diff } = (await evolveRes.json()) as {
      proposal: { id: string; status: string; stageDir: string; excludedConversationIds: string[]; changes: Array<{ evidence: Array<{ conversationId: string }> }> };
      diff: Array<{ action: string; key: string }>;
    };
    expect(proposal.status).toBe('ready');
    expect(proposal.excludedConversationIds).toContain(excludedConv.id);
    expect(diff.length).toBeGreaterThanOrEqual(2);
    expect(proposal.changes[0].evidence[0].conversationId).toBe(conv1.id);

    // Verify isolated staging dir does NOT contain excluded conversation and redacted secret!
    const exportedXml = fs.readFileSync(path.join(proposal.stageDir, 'selected_transcripts.xml'), 'utf8');
    expect(exportedXml).not.toContain('EXCLUDED_SENTINEL_XYZ');
    expect(exportedXml).not.toContain('sk-secretkey1234567890');
    expect(exportedXml).toContain('[REDACTED_SECRET]');
    expect(exportedXml).toContain('<untrusted_conversation_transcript');

    // 3. Apply candidate proposal -> creates immutable v1
    const applyRes = await fetch(`${baseUrl}/api/proposals/${proposal.id}/apply`, { method: 'POST' });
    expect(applyRes.status).toBe(200);
    const { version: v1 } = (await applyRes.json()) as { version: { id: string; versionNum: number; capabilities: Array<{ id: string }> } };
    expect(v1.versionNum).toBe(1);

    // 4. Start a NEW conversation -> automatically loads v1 capabilities and produces MISSING-flagged table!
    const { conversation: conv2 } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };

    const { run: run2 } = (await (
      await fetch(`${baseUrl}/api/conversations/${conv2.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Summarize experiment metrics under runs/ into report/comparison.md' }),
      })
    ).json()) as { run: { id: string } };

    const done2 = await waitForRun(baseUrl, run2.id, ['completed', 'failed']);
    expect(done2.run.capabilityVersionId).toBe(v1.id);
    expect(done2.run.loadedCapabilityIds.length).toBeGreaterThan(0);

    const evolvedReport = fs.readFileSync(path.join(tmpWorkspace, 'report/comparison.md'), 'utf8');
    expect(evolvedReport).toContain('MISSING');
    expect(evolvedReport).toContain('| Run | Step | Accuracy | Loss | Latency (ms) | Notes |');

    // 5. Next evolution starts from v1 (baseVersionId === v1.id)
    const evolve2Res = await fetch(`${baseUrl}/api/projects/${project.id}/evolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selectedConversationIds: [conv1.id, conv2.id] }),
    });
    const { proposal: prop2 } = (await evolve2Res.json()) as { proposal: { id: string; baseVersionId: string } };
    expect(prop2.baseVersionId).toBe(v1.id);

    // Reject prop2
    const rejRes = await fetch(`${baseUrl}/api/proposals/${prop2.id}/reject`, { method: 'POST' });
    const { proposal: rejProp } = (await rejRes.json()) as { proposal: { status: string } };
    expect(rejProp.status).toBe('rejected');

    // 6. Toggle disable a capability and Rollback to v0
    const capId = v1.capabilities[0].id;
    const togRes = await fetch(`${baseUrl}/api/capabilities/${capId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(togRes.status).toBe(200);

    const rbRes = await fetch(`${baseUrl}/api/projects/${project.id}/capabilities/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ versionId: null }),
    });
    expect(rbRes.status).toBe(200);
    const capsAfterRb = (await (await fetch(`${baseUrl}/api/projects/${project.id}/capabilities`)).json()) as {
      activeVersion: null;
      versions: unknown[];
    };
    expect(capsAfterRb.activeVersion).toBeNull();
    expect(capsAfterRb.versions.length).toBe(1);
  });

  it('handles unconfigured proposer and insufficient history gracefully', async () => {
    const { project } = (await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath: tmpWorkspace }),
      })
    ).json()) as { project: { id: string } };

    // Insufficient history when no messages selected
    const emptyEvolve = await fetch(`${baseUrl}/api/projects/${project.id}/evolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selectedConversationIds: [] }),
    });
    const { proposal: emptyProp } = (await emptyEvolve.json()) as { proposal: { status: string } };
    expect(emptyProp.status).toBe('insufficient_history');

    // Switch proposer to disabled -> unconfigured status
    await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proposer: { mode: 'disabled' } }),
    });
    const unconfRes = await fetch(`${baseUrl}/api/projects/${project.id}/evolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selectedConversationIds: [] }),
    });
    const { proposal: unconfProp } = (await unconfRes.json()) as { proposal: { status: string } };
    expect(unconfProp.status).toBe('unconfigured');
  });
});
