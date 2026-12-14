import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { AppSettings, InnerModelConfig, ProposerConfig } from '../shared/types.js';

export const APP_VERSION = '0.5.0';
export const DEFAULT_PORT = Number(process.env.WISHHARNESS_PORT || process.env.PORT || 4318);

export function getDataDir(): string {
  const dir = process.env.WISHHARNESS_DATA_DIR
    ? path.resolve(process.env.WISHHARNESS_DATA_DIR)
    : path.resolve(process.cwd(), 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function detectClaudeBinary(): string | null {
  try {
    const out = execFileSync('which', ['claude'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out || null;
  } catch {
    return null;
  }
}

export function getDefaultSettings(): AppSettings {
  const openaiKey = process.env.OPENAI_API_KEY || process.env.WISHHARNESS_INNER_API_KEY || '';
  const anthropicKey = process.env.ANTHROPIC_API_KEY || '';
  const envProvider = process.env.WISHHARNESS_INNER_PROVIDER as InnerModelConfig['provider'] | undefined;

  let provider: InnerModelConfig['provider'] = 'openai';
  let model = process.env.WISHHARNESS_INNER_MODEL || 'gpt-4o-mini';
  let baseUrl = process.env.WISHHARNESS_INNER_BASE_URL || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
  let apiKey = openaiKey;

  if (envProvider) {
    provider = envProvider;
    if (provider === 'anthropic') {
      model = process.env.WISHHARNESS_INNER_MODEL || 'claude-3-5-sonnet-latest';
      baseUrl = process.env.WISHHARNESS_INNER_BASE_URL || 'https://api.anthropic.com';
      apiKey = process.env.WISHHARNESS_INNER_API_KEY || anthropicKey;
    } else if (provider === 'mock-scripted') {
      model = process.env.WISHHARNESS_INNER_MODEL || 'mock-scripted-v1';
      baseUrl = 'local://test-mock';
      apiKey = '';
    }
  } else if (!openaiKey && anthropicKey) {
    provider = 'anthropic';
    model = process.env.WISHHARNESS_INNER_MODEL || 'claude-3-5-sonnet-latest';
    baseUrl = process.env.WISHHARNESS_INNER_BASE_URL || 'https://api.anthropic.com';
    apiKey = anthropicKey;
  }

  const claudeBin = process.env.WISHHARNESS_CLAUDE_PATH || detectClaudeBinary() || 'claude';
  const envProposerMode = process.env.WISHHARNESS_PROPOSER_MODE as ProposerConfig['mode'] | undefined;

  const proposerMode: ProposerConfig['mode'] =
    envProposerMode ||
    (detectClaudeBinary() ? 'claude-cli' : anthropicKey || openaiKey ? 'api-fallback' : 'disabled');

  return {
    inner: {
      provider,
      model,
      baseUrl,
      apiKey,
      contextWindowTokens: Number(process.env.WISHHARNESS_CONTEXT_WINDOW || 64000),
      compactionThresholdTokens: Number(process.env.WISHHARNESS_COMPACTION_THRESHOLD || 24000),
      maxTurnsPerRun: Number(process.env.WISHHARNESS_MAX_TURNS || 16),
      defaultCommandTimeoutSec: Number(process.env.WISHHARNESS_CMD_TIMEOUT_SEC || 30),
      maxCostUsdPerRun: Number(process.env.WISHHARNESS_MAX_COST_USD || 1.0),
    },
    proposer: {
      mode: proposerMode,
      claudePath: claudeBin,
      model: process.env.WISHHARNESS_PROPOSER_MODEL || 'claude-sonnet-4-5',
      baseUrl: process.env.WISHHARNESS_PROPOSER_BASE_URL || baseUrl,
      apiKey: process.env.WISHHARNESS_PROPOSER_API_KEY || anthropicKey || openaiKey,
      maxBudgetUsd: Number(process.env.WISHHARNESS_PROPOSER_MAX_BUDGET_USD || 0.5),
      maxSeconds: Number(process.env.WISHHARNESS_PROPOSER_MAX_SECONDS || 120),
      maxTurns: Number(process.env.WISHHARNESS_PROPOSER_MAX_TURNS || 8),
    },
    theme: 'light',
  };
}

export const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /sk-ant-[A-Za-z0-9_-]{16,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
  /gho_[A-Za-z0-9]{20,}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
  /(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*['"]?[^\s'"\n]{8,}['"]?/gi,
];

export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED_SECRET]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED_SECRET]');
  }
  return out;
}

export function maskSettingsForClient(settings: AppSettings): AppSettings {
  return {
    ...settings,
    inner: {
      ...settings.inner,
      apiKey: settings.inner.apiKey ? '••••••••' + settings.inner.apiKey.slice(-4) : '',
    },
    proposer: {
      ...settings.proposer,
      apiKey: settings.proposer.apiKey ? '••••••••' + settings.proposer.apiKey.slice(-4) : '',
    },
  };
}
