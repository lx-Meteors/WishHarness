# WishHarness

> **Make a wish. Teach your AI something new.**

WishHarness is a local, project-scoped AI workbench designed around two independent engines:
1. **Inner Executor (Freehand-style Harness)** — executes your everyday tasks inside a bound project folder via confined `shell`, `read_file`, and `write_file` tools with streaming output, per-turn resource meters, raw-preserving context compaction, and crash recovery.
2. **Outer Proposer (Claude Code Evolution Engine)** — when you explicitly click **Evolve**, inspects selected project conversations, distills reusable project rules, skills, and scripts with evidence citations, verifies candidates via sandboxed A/B trials, and versions them cleanly with one-click rollback.

## Quick Start

### Prerequisites
- Node.js **22+** (uses built-in `node:sqlite` — zero native compilation required)
- `pnpm` or `npm`
- Optional for real models: an OpenAI-compatible API key, Anthropic API key, and/or the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) (`claude` in `PATH`)

### Install & Run

```bash
pnpm install
pnpm build
pnpm start
```

Open **http://127.0.0.1:4318** in your browser.

For hot-reloading development (two terminals):

```bash
pnpm dev:server   # Express + SSE API on http://127.0.0.1:4318
pnpm dev:web      # Vite React UI on http://localhost:5173
```

## Model Configuration

Configure either via environment variables or inside the **Settings** modal in the UI (stored locally in SQLite; API keys are masked in client responses and scrubbed from subprocess environments):

| Environment Variable | Purpose | Default |
| --- | --- | --- |
| `WISHHARNESS_INNER_PROVIDER` | `openai`, `anthropic`, or `mock-scripted` (tests only) | `openai` |
| `WISHHARNESS_INNER_MODEL` | Inner executor model ID | `gpt-4o-mini` |
| `WISHHARNESS_INNER_BASE_URL` | OpenAI-compatible or Anthropic base URL | `https://api.openai.com/v1` |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | Provider API key | *(empty)* |
| `WISHHARNESS_PROPOSER_MODE` | `claude-cli`, `api-fallback`, `mock-proposer`, `disabled` | auto-detected |
| `WISHHARNESS_CLAUDE_PATH` | Path to `claude` binary for headless evolution | `claude` |
| `WISHHARNESS_PORT` | HTTP server port | `4318` |
| `WISHHARNESS_DATA_DIR` | Directory for SQLite DB, raw transcript archives, spools | `./data` |

## Example Project (`examples/exp-analysis`)

WishHarness ships with a ready-to-use ML experiment analysis workspace in `examples/exp-analysis/` containing 3 heterogeneous runs (`run_baseline`, `run_lr_tune`, `run_dropout_ablation`) with inconsistent CSV column names and missing values. Click **Open Example Project (exp-analysis)** on the welcome screen to try it immediately.

## Verification & Acceptance

```bash
pnpm typecheck   # TypeScript strict check (server + web)
pnpm test        # Vitest unit & integration test suite
pnpm accept      # Live end-to-end HTTP/SSE acceptance script
pnpm build       # Production server + Vite web bundle
```

*(Note: Automated tests and `pnpm accept` use the clearly labeled `[TEST MOCK]` provider so they verify the real Express server, SQLite WAL persistence, workspace shell execution, file generation, and SSE streaming deterministically offline.)*
