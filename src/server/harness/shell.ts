import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir, redactSecrets } from '../config.js';

export type WriteRiskLevel = 'read' | 'write' | 'confirm';

export interface ShellExecOptions {
  command: string;
  cwd: string;
  timeoutSec?: number;
  signal?: AbortSignal;
  extraSecrets?: string[];
  onOutputChunk?: (chunk: string) => void;
  sandboxMode?: 'normal' | 'trial-sandbox';
}

export interface ShellExecResult {
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  stdout: string;
  stderr: string;
  combinedForModel: string;
  spooledPath: string | null;
  durationMs: number;
}

const MAX_INLINE_OUTPUT_CHARS = 12_000;

const DESTRUCTIVE_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\b/, reason: 'Recursive or forced file deletion (rm -rf / rm -r / rm -f)' },
  { re: /\bgit\s+reset\s+--hard\b/, reason: 'Destructive git reset --hard' },
  { re: /\bgit\s+clean\s+-[a-zA-Z]*f/, reason: 'Destructive git clean -f' },
  { re: /\bmkfs\b|\bdd\s+if=/, reason: 'Low-level disk operation' },
  { re: /\bchmod\s+-R\b|\bchown\s+-R\b/, reason: 'Recursive permission/ownership modification' },
];

const WRITE_PATTERNS: RegExp[] = [
  /(?:^|[^0-9])>>?\s*\S/,
  /\btee\b/,
  /\bmv\b|\bcp\b|\bmkdir\b|\btouch\b|\brm\b|\brmdir\b/,
  /\bsed\s+-i\b/,
  /\bgit\s+(?:add|commit|checkout|switch|merge|rebase|stash|apply)\b/,
  /\bpython3?\b.*(?:open\(|write\(|to_csv|to_markdown|Path\()/,
  /\bnode\b.*(?:writeFile|fs\.)/,
];

const ESCAPE_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /(?:^|[;&|]\s*)cd\s+\/(?!tmp\/wishharness)/, reason: 'Changing directory outside project workspace' },
  { re: /(?:^|\s)\.\.\/\.\.\/\.\./, reason: 'Deep parent directory traversal outside workspace' },
  { re: /~\/\.ssh|\/etc\/passwd|\/etc\/shadow|\/root\//, reason: 'Accessing sensitive host system paths' },
];

export function classifyCommand(command: string): { risk: WriteRiskLevel; reason: string | null } {
  for (const { re, reason } of DESTRUCTIVE_PATTERNS) {
    if (re.test(command)) {
      return { risk: 'confirm', reason };
    }
  }
  for (const re of WRITE_PATTERNS) {
    if (re.test(command)) {
      return { risk: 'write', reason: 'Modifies workspace files' };
    }
  }
  return { risk: 'read', reason: null };
}

export function checkWorkspaceConfinement(command: string): string | null {
  for (const { re, reason } of ESCAPE_PATTERNS) {
    if (re.test(command)) return reason;
  }
  return null;
}

export function hashCommand(command: string): string {
  return crypto.createHash('sha256').update(command.trim()).digest('hex').slice(0, 16);
}

export function buildScrubbedEnv(sandboxMode: 'normal' | 'trial-sandbox' = 'normal'): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  const secretKeyRe = /(KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|AUTH|COOKIE|PRIVATE)/i;
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (secretKeyRe.test(k)) continue;
    clean[k] = v;
  }
  clean.WISHHARNESS_SANDBOX = sandboxMode;
  clean.LC_ALL = clean.LC_ALL || 'C.UTF-8';
  if (sandboxMode === 'trial-sandbox') {
    clean.WISHHARNESS_TRIAL_SANDBOX = '1';
    clean.http_proxy = 'http://127.0.0.1:9';
    clean.https_proxy = 'http://127.0.0.1:9';
    clean.HTTP_PROXY = 'http://127.0.0.1:9';
    clean.HTTPS_PROXY = 'http://127.0.0.1:9';
    clean.NO_PROXY = '';
  }
  return clean;
}

export function resolveInsideWorkspace(workspaceRoot: string, targetPath: string): string {
  const rootReal = fs.realpathSync(workspaceRoot);
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(rootReal, targetPath);

  // If the file already exists, resolve symlinks to prevent symlink escapes
  if (fs.existsSync(candidate)) {
    const targetReal = fs.realpathSync(candidate);
    if (targetReal !== rootReal && !targetReal.startsWith(rootReal + path.sep)) {
      throw new Error(`Path escapes project workspace via symlink: ${targetPath}`);
    }
    return targetReal;
  }

  // For new files, verify nearest existing parent directory is inside rootReal
  let parent = path.dirname(candidate);
  while (!fs.existsSync(parent) && parent !== path.dirname(parent)) {
    parent = path.dirname(parent);
  }
  const parentReal = fs.existsSync(parent) ? fs.realpathSync(parent) : parent;
  if (parentReal !== rootReal && !parentReal.startsWith(rootReal + path.sep)) {
    throw new Error(`Path escapes project workspace: ${targetPath}`);
  }
  if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {
    throw new Error(`Path escapes project workspace: ${targetPath}`);
  }
  return candidate;
}

export async function executeWorkspaceShell(options: ShellExecOptions): Promise<ShellExecResult> {
  const started = Date.now();
  const confinementErr = checkWorkspaceConfinement(options.command);
  if (confinementErr) {
    return {
      exitCode: 126,
      timedOut: false,
      aborted: false,
      stdout: '',
      stderr: `Blocked by workspace confinement: ${confinementErr}`,
      combinedForModel: `Blocked by workspace confinement: ${confinementErr}`,
      spooledPath: null,
      durationMs: Date.now() - started,
    };
  }

  const timeoutMs = Math.max(1, Math.min(options.timeoutSec ?? 30, 300)) * 1000;
  const env = buildScrubbedEnv(options.sandboxMode || 'normal');
  const extraSecrets = options.extraSecrets || [];

  return await new Promise<ShellExecResult>((resolve) => {
    const child = spawn('bash', ['-lc', options.command], {
      cwd: options.cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const killTree = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGTERM');
      } catch {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      setTimeout(() => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // ignore
        }
      }, 600).unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);

    const onAbort = () => {
      aborted = true;
      killTree();
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    child.stdout?.on('data', (buf: Buffer) => {
      const text = redactSecrets(buf.toString('utf8'), extraSecrets);
      stdout += text;
      options.onOutputChunk?.(text);
    });

    child.stderr?.on('data', (buf: Buffer) => {
      const text = redactSecrets(buf.toString('utf8'), extraSecrets);
      stderr += text;
      options.onOutputChunk?.(text);
    });

    const finalize = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);

      const safeStdout = redactSecrets(stdout, extraSecrets);
      const safeStderr = redactSecrets(stderr, extraSecrets);
      let combined = '';
      if (safeStdout) combined += safeStdout;
      if (safeStderr) combined += (combined ? '\n[stderr]\n' : '[stderr]\n') + safeStderr;
      if (!combined) combined = `(no output, exit code ${exitCode ?? 'null'})`;
      if (timedOut) combined += `\n[Timed out after ${Math.round(timeoutMs / 1000)}s]`;
      if (aborted) combined += '\n[Aborted by user]';

      let spooledPath: string | null = null;
      let combinedForModel = combined;
      if (combined.length > MAX_INLINE_OUTPUT_CHARS) {
        const spoolDir = path.join(getDataDir(), 'spool');
        fs.mkdirSync(spoolDir, { recursive: true });
        spooledPath = path.join(spoolDir, `out_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.log`);
        fs.writeFileSync(spooledPath, combined, 'utf8');
        const head = combined.slice(0, 5000);
        const tail = combined.slice(-3000);
        combinedForModel =
          `${head}\n\n... [Truncated ${combined.length - 8000} chars; full output spooled to ${spooledPath}] ...\n\n${tail}`;
      }

      resolve({
        exitCode,
        timedOut,
        aborted,
        stdout: safeStdout,
        stderr: safeStderr,
        combinedForModel,
        spooledPath,
        durationMs: Date.now() - started,
      });
    };

    child.on('error', (err) => {
      stderr += `\nSpawn error: ${err.message}`;
      finalize(1);
    });

    child.on('close', (code) => {
      finalize(code);
    });
  });
}
