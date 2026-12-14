import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FileDiffEntry, WorkspaceFileEntry } from '../../shared/types.js';
import { resolveInsideWorkspace } from './shell.js';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.next',
  '__pycache__',
  '.venv',
  'venv',
]);

export function listWorkspaceFiles(
  workspaceRoot: string,
  relDir = '',
  maxDepth = 3
): WorkspaceFileEntry[] {
  const targetDir = relDir
    ? resolveInsideWorkspace(workspaceRoot, relDir)
    : fs.realpathSync(workspaceRoot);

  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    return [];
  }

  const rootReal = fs.realpathSync(workspaceRoot);
  const entries: WorkspaceFileEntry[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });

    for (const item of items) {
      if (IGNORED_DIRS.has(item.name)) continue;
      const fullPath = path.join(dir, item.name);
      const relPath = path.relative(rootReal, fullPath).replace(/\\/g, '/');
      try {
        const stat = fs.statSync(fullPath);
        if (item.isDirectory()) {
          entries.push({
            name: item.name,
            path: relPath,
            type: 'dir',
            mtime: stat.mtime.toISOString(),
          });
          walk(fullPath, depth + 1);
        } else {
          entries.push({
            name: item.name,
            path: relPath,
            type: 'file',
            size: stat.size,
            mtime: stat.mtime.toISOString(),
          });
        }
      } catch {
        // Ignore broken symlinks
      }
    }
  };

  walk(targetDir, 1);
  return entries;
}

export function readWorkspaceFile(
  workspaceRoot: string,
  relPath: string,
  maxBytes = 256_000
): { path: string; content: string; size: number; truncated: boolean } {
  const fullPath = resolveInsideWorkspace(workspaceRoot, relPath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new Error(`File not found: ${relPath}`);
  }
  const stat = fs.statSync(fullPath);
  const fd = fs.openSync(fullPath, 'r');
  try {
    const readLen = Math.min(stat.size, maxBytes);
    const buf = Buffer.alloc(readLen);
    fs.readSync(fd, buf, 0, readLen, 0);
    return {
      path: relPath,
      content: buf.toString('utf8'),
      size: stat.size,
      truncated: stat.size > maxBytes,
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function writeWorkspaceFile(
  workspaceRoot: string,
  relPath: string,
  content: string
): { path: string; bytesWritten: number } {
  const fullPath = resolveInsideWorkspace(workspaceRoot, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  return { path: relPath, bytesWritten: Buffer.byteLength(content, 'utf8') };
}

export function getWorkspaceDiffs(workspaceRoot: string): FileDiffEntry[] {
  const rootReal = fs.realpathSync(workspaceRoot);
  const gitDir = path.join(rootReal, '.git');
  if (!fs.existsSync(gitDir)) {
    // Non-git workspace: surface recently modified report/output files cleanly
    const entries = listWorkspaceFiles(rootReal, '', 3).filter((e) => e.type === 'file');
    const recent = entries
      .filter((e) => e.path.startsWith('report/') || e.path.startsWith('.wishharness/'))
      .slice(0, 12);
    return recent.map((e) => {
      const content = readWorkspaceFile(rootReal, e.path, 32_000).content;
      const preview = content
        .split('\n')
        .slice(0, 80)
        .map((l) => `+ ${l}`)
        .join('\n');
      return {
        path: e.path,
        status: 'added' as const,
        diff: `--- /dev/null\n+++ b/${e.path}\n${preview}`,
      };
    });
  }

  try {
    const statusOut = execFileSync('git', ['status', '--porcelain'], {
      cwd: rootReal,
      encoding: 'utf8',
    });
    const results: FileDiffEntry[] = [];
    for (const rawLine of statusOut.split('\n')) {
      if (!rawLine.trim()) continue;
      const code = rawLine.slice(0, 2);
      const filePath = rawLine.slice(3).trim();
      if (!filePath) continue;
      if (code.includes('?')) {
        const fileData = readWorkspaceFile(rootReal, filePath, 32_000);
        const lines = fileData.content
          .split('\n')
          .slice(0, 100)
          .map((l) => `+ ${l}`)
          .join('\n');
        results.push({
          path: filePath,
          status: 'added',
          diff: `--- /dev/null\n+++ b/${filePath}\n${lines}`,
        });
      } else if (code.includes('D')) {
        results.push({
          path: filePath,
          status: 'deleted',
          diff: `--- a/${filePath}\n+++ /dev/null\n(deleted)`,
        });
      } else {
        const diff = execFileSync('git', ['diff', '--', filePath], {
          cwd: rootReal,
          encoding: 'utf8',
        });
        results.push({
          path: filePath,
          status: 'modified',
          diff: diff || '(staged or binary change)',
        });
      }
    }
    return results;
  } catch {
    return [];
  }
}
