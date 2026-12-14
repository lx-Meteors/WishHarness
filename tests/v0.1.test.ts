import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/app.js';
import { compactWorkingContextIfNeeded } from '../src/server/harness/compaction.js';
import {
  buildScrubbedEnv,
  checkWorkspaceConfinement,
  classifyCommand,
  resolveInsideWorkspace,
} from '../src/server/harness/shell.js';
import { redactSecrets } from '../src/server/config.js';

function createTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-v01-test-'));
  fs.cpSync(path.resolve(process.cwd(), 'examples/exp-analysis'), dir, { recursive: true });
  return dir;
}

async function waitForRunStatus(baseUrl: string, runId: string, terminal: string[], timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/runs/${runId}`);
    const data = (await res.json()) as { run: { status: string; [k: string]: unknown }; events: unknown[] };
    if (terminal.includes(data.run.status)) return data;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for run ${runId} to reach ${terminal.join(',')}`);
}

describe('WishHarness v0.1 Core Workbench', () => {
  let tmpDataDir: string;
  let tmpWorkspace: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeEach(async () => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-data-'));
    tmpWorkspace = createTempWorkspace();
    process.env.WISHHARNESS_DATA_DIR = tmpDataDir;
    process.env.WISHHARNESS_INNER_PROVIDER = 'mock-scripted';

    const ctx = createApp({ dbPath: path.join(tmpDataDir, 'test.db') });
    const server = ctx.app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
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

  it('opens a project, runs Freehand shell loop, streams SSE with Last-Event-ID replay, and creates artifacts', async () => {
    // 1. Open project
    const pRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootPath: tmpWorkspace }),
    });
    expect(pRes.status).toBe(201);
    const { project } = (await pRes.json()) as { project: { id: string } };

    // 2. Create conversation
    const cRes = await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(cRes.status).toBe(201);
    const { conversation } = (await cRes.json()) as { conversation: { id: string } };

    // 3. Send message to inspect runs/ and write report/comparison.md
    const mRes = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Inspect runs/ and summarize experiment metrics into report/comparison.md' }),
    });
    expect(mRes.status).toBe(201);
    const { run } = (await mRes.json()) as { run: { id: string } };

    const finalData = await waitForRunStatus(baseUrl, run.id, ['completed', 'failed']);
    expect(finalData.run.status).toBe('completed');
    expect(finalData.events.length).toBeGreaterThan(3);

    // 4. Verify real artifact was created inside workspace
    const reportPath = path.join(tmpWorkspace, 'report/comparison.md');
    expect(fs.existsSync(reportPath)).toBe(true);
    const reportText = fs.readFileSync(reportPath, 'utf8');
    expect(reportText).toContain('run_baseline');

    // 5. Verify SSE replay from afterSeq=0 returns persisted events
    const abort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/runs/${run.id}/stream`, {
      headers: { 'Last-Event-ID': '0' },
      signal: abort.signal,
    });
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const reader = sseRes.body!.getReader();
    const chunk = await reader.read();
    const text = new TextDecoder().decode(chunk.value);
    expect(text).toContain('event: run_started');
    abort.abort();
  });

  it('supports Stop button abort and destructive write-op confirmation pause + skip/approve', async () => {
    const { project } = (await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath: tmpWorkspace }),
      })
    ).json()) as { project: { id: string } };

    // Test Stop on slow run
    const { conversation: c1 } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };

    const { run: slowRun } = (await (
      await fetch(`${baseUrl}/api/conversations/${c1.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '[MOCK:SLOW] run a slow shell sleep' }),
      })
    ).json()) as { run: { id: string } };

    await new Promise((r) => setTimeout(r, 250));
    const stopRes = await fetch(`${baseUrl}/api/runs/${slowRun.id}/stop`, { method: 'POST' });
    expect(stopRes.status).toBe(200);
    const stopped = await waitForRunStatus(baseUrl, slowRun.id, ['stopped']);
    expect(stopped.run.status).toBe('stopped');

    // Test Confirmation Pause on destructive command
    const { conversation: c2 } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };

    const { run: confirmRun } = (await (
      await fetch(`${baseUrl}/api/conversations/${c2.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '[MOCK:CONFIRM_WRITE] clean cache' }),
      })
    ).json()) as { run: { id: string } };

    const paused = await waitForRunStatus(baseUrl, confirmRun.id, ['waiting_confirmation']);
    expect(paused.run.status).toBe('waiting_confirmation');

    const skipRes = await fetch(`${baseUrl}/api/runs/${confirmRun.id}/confirm-write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'skip' }),
    });
    expect(skipRes.status).toBe(200);
    const resumedDone = await waitForRunStatus(baseUrl, confirmRun.id, ['completed']);
    expect(resumedDone.run.status).toBe('completed');
  });

  it('compacts long working context while archiving raw transcript safely', () => {
    const bigMessages = Array.from({ length: 12 }, (_, idx) => ({
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Turn ${idx}: ` + 'experiment metric observation '.repeat(80),
    }));

    const result = compactWorkingContextIfNeeded('conv_compact_test', bigMessages, 500);
    expect(result.compacted).toBe(true);
    expect(result.afterTokens).toBeLessThan(result.beforeTokens);
    expect(result.archivePath).toBeTruthy();
    expect(fs.existsSync(result.archivePath!)).toBe(true);
    const archived = JSON.parse(fs.readFileSync(result.archivePath!, 'utf8'));
    expect(archived.messages.length).toBe(12);
  });

  it('enforces workspace confinement, secret scrubbing, and write-op classification', () => {
    expect(checkWorkspaceConfinement('cd /etc && cat passwd')).toBeTruthy();
    expect(checkWorkspaceConfinement('ls -la runs')).toBeNull();
    expect(() => resolveInsideWorkspace(tmpWorkspace, '../../etc/passwd')).toThrow();
    expect(classifyCommand('rm -rf build').risk).toBe('confirm');
    expect(classifyCommand('cat runs/run_baseline/metrics.csv').risk).toBe('read');
    expect(redactSecrets('token=sk-1234567890abcdefghij')).toContain('[REDACTED_SECRET]');

    process.env.TEST_FAKE_API_KEY = 'super-secret-value';
    const env = buildScrubbedEnv('trial-sandbox');
    expect(env.TEST_FAKE_API_KEY).toBeUndefined();
    expect(env.WISHHARNESS_TRIAL_SANDBOX).toBe('1');
    delete process.env.TEST_FAKE_API_KEY;
  });

  it('recovers interrupted runs on server restart', async () => {
    const dbPath = path.join(tmpDataDir, 'restart.db');
    const first = createApp({ dbPath });
    const proj = first.db.openOrCreateProject(tmpWorkspace);
    const conv = first.db.createConversation(proj.id, 'Restart test');
    const run = first.db.createRun(proj.id, conv.id, null, []);
    first.db.recordWriteOp(run.id, conv.id, 'abc123', 'echo hi > out.txt');
    first.db.close();

    // Simulate restart
    const second = createApp({ dbPath });
    expect(second.recoveredRuns).toBe(1);
    const recovered = second.db.getRun(run.id);
    expect(recovered?.status).toBe('waiting_confirmation');
    expect(recovered?.stopReason).toBe('server_restart_ambiguous_write');
    second.db.close();
  });
});
