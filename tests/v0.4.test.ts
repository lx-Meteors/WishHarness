import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/app.js';

describe('WishHarness v0.4 Diagnostics, Conversation Management & Workspace Preview', () => {
  let tmpDataDir: string;
  let tmpWorkspace: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeEach(async () => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-data-v04-'));
    tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-ws-v04-'));
    fs.cpSync(path.resolve(process.cwd(), 'examples/exp-analysis'), tmpWorkspace, { recursive: true });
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
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  });

  it('tests model & proposer connectivity diagnostics and supports conversation rename/archive + CSV reading', async () => {
    const diagRes = await fetch(`${baseUrl}/api/settings/test`, { method: 'POST' });
    expect(diagRes.status).toBe(200);
    const diag = (await diagRes.json()) as { inner: { ok: boolean }; proposer: { ok: boolean } };
    expect(diag.inner.ok).toBe(true);
    expect(diag.proposer.ok).toBe(true);

    const { project } = (await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath: tmpWorkspace }),
      })
    ).json()) as { project: { id: string } };

    // Read CSV file for previewer
    const csvRes = await fetch(
      `${baseUrl}/api/projects/${project.id}/workspace/file?path=${encodeURIComponent(
        'runs/run_dropout_ablation/eval_scores.csv'
      )}`
    );
    expect(csvRes.status).toBe(200);
    const { file } = (await csvRes.json()) as { file: { content: string } };
    expect(file.content).toContain('ep,acc,val_loss,infer_ms');

    // Rename & archive conversation
    const { conversation } = (await (
      await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, { method: 'POST' })
    ).json()) as { conversation: { id: string } };

    const patchRes = await fetch(`${baseUrl}/api/conversations/${conversation.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Ablation Study', archived: true }),
    });
    expect(patchRes.status).toBe(200);
    const { conversation: updated } = (await patchRes.json()) as {
      conversation: { title: string; archived: boolean };
    };
    expect(updated.title).toBe('Ablation Study');
    expect(updated.archived).toBe(true);
  });
});
