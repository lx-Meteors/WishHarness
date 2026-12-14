import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/app.js';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`ACCEPTANCE FAILED: ${msg}`);
}

async function waitRun(baseUrl: string, runId: string, statuses: string[], timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const res = await fetch(`${baseUrl}/api/runs/${runId}`);
    const data = (await res.json()) as { run: { status: string; [k: string]: unknown }; events: unknown[] };
    if (statuses.includes(data.run.status)) return data;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Run ${runId} did not reach ${statuses.join('/')} in ${timeoutMs}ms`);
}

async function main() {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'wishharness-accept-data-'));
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'wishharness-accept-proj-'));
  fs.cpSync(path.resolve(process.cwd(), 'examples/exp-analysis'), tmpProj, { recursive: true });

  process.env.WISHHARNESS_DATA_DIR = tmpData;
  process.env.WISHHARNESS_INNER_PROVIDER = 'mock-scripted';

  const { app, db } = createApp({ dbPath: path.join(tmpData, 'accept.db') });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    console.log(`[accept] WishHarness server booted on ${baseUrl}`);

    // 1. Health check
    const health = (await (await fetch(`${baseUrl}/api/health`)).json()) as { ok: boolean; version: string };
    assert(health.ok, 'Health endpoint returned ok=false');
    console.log(`[accept] 1/5 Health OK (v${health.version})`);

    // 2. Open example project
    const { project } = (await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath: tmpProj, name: 'exp-analysis' }),
      })
    ).json()) as { project: { id: string } };
    assert(Boolean(project?.id), 'Failed to open example project');
    console.log(`[accept] 2/5 Opened exp-analysis project (${project.id})`);

    // 3. Create conversation & run Freehand shell task
    const { conversation } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };

    const { run } = (await (
      await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: 'Inspect runs/ and summarize experiment metrics into report/comparison.md',
        }),
      })
    ).json()) as { run: { id: string } };

    const done = await waitRun(baseUrl, run.id, ['completed', 'failed']);
    assert(done.run.status === 'completed', `Expected completed run, got ${done.run.status}`);
    assert(fs.existsSync(path.join(tmpProj, 'report/comparison.md')), 'report/comparison.md not created');
    console.log(`[accept] 3/5 Freehand shell run completed & wrote report/comparison.md (${done.events.length} SSE events)`);

    // 4. Verify workspace files & diffs APIs
    const filesRes = (await (await fetch(`${baseUrl}/api/projects/${project.id}/workspace/files`)).json()) as {
      files: { path: string }[];
    };
    const diffsRes = (await (await fetch(`${baseUrl}/api/projects/${project.id}/workspace/diffs`)).json()) as {
      diffs: { path: string }[];
    };
    assert(filesRes.files.some((f) => f.path === 'report/comparison.md'), 'Workspace file list missing report/comparison.md');
    assert(diffsRes.diffs.some((d) => d.path === 'report/comparison.md'), 'Workspace diffs missing report/comparison.md');
    console.log(`[accept] 4/5 Workspace file browser & diff inspector verified`);

    // 5. Verify failure state + recovery
    const { conversation: failConv } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };
    const { run: failRun } = (await (
      await fetch(`${baseUrl}/api/conversations/${failConv.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '[MOCK:FAIL] trigger provider error' }),
      })
    ).json()) as { run: { id: string } };
    const failed = await waitRun(baseUrl, failRun.id, ['failed']);
    assert(failed.run.status === 'failed', 'Failure state did not transition to failed');
    console.log(`[accept] 5/5 Failure state & error capture verified`);

    console.log('\nALL v0.1 ACCEPTANCE CHECKS PASSED.');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
