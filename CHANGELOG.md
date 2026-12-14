# Changelog

All notable changes to **WishHarness** are documented here across iterations `v0.1` through `v1.0`.

## [v0.5.0] - 2026-12-15
### Added
- **Trial-Gated Executable Script Capabilities (P1)**: Proposals adding or revising executable `script` capabilities are gated behind a Sandboxed A/B Trial before activation (with explicit override option); applied scripts automatically materialize to `.wishharness/scripts/<key>` (`chmod 0755`) and stay synchronized across toggles and rollbacks.
- **Capability Pack Import/Export (P1)**: Portable `wishharness-pack/v1` JSON export (`GET /api/projects/:id/capabilities/export`) and Zod-validated import (`POST /api/projects/:id/capabilities/import`) with `merge` and `replace` modes directly from the Capabilities panel.

## [v0.4.0] - 2026-12-15
### Added
- **Editorial Markdown & Table Renderer (`MarkdownView`)**: Crisp, XSS-safe rendering of assistant responses including headings, fenced code blocks, lists, inline code, and Markdown comparison tables with `MISSING` cells highlighted.
- **Artifact Previewers (`ArtifactPreviewModal`)**: Rich formatted CSV table previewer (with empty cells explicitly highlighted), Markdown rendered/raw switcher, and monospace code viewer inside the Workspace inspector.
- **`@file` Context Autocomplete**: Typing `@` in the composer opens an instant workspace file picker that inserts `@relative/path` references directly into wishes.
- **Live Connectivity Diagnostics (`POST /api/settings/test`)**: One-click inner executor and outer proposer health check directly from the Settings modal.

## [v0.3.0] - 2026-12-15
### Added
- **Sandboxed A/B Trial Runner (`POST /api/proposals/:id/trial`)**: Clones project workspace into two isolated temporary snapshots (Baseline vs Candidate) with scrubbed secrets and blocked network proxy env vars; live workspace is never mutated.
- **Holdout Preference & Honest Labeling**: Automatically selects a non-training holdout conversation prompt when available, labeling `caseSource` (`holdout` / `selected` / `synthetic`), `Single-case trial`, or `Pending trial`.
- **Automated Structural Checks & Side-by-Side Comparison UI**: Evaluates clean completion, zero tool errors, generated workspace artifacts, Markdown comparison tables, and explicit `MISSING` flagging; displays side-by-side Baseline vs Candidate cards with artifact previews, token/cost/duration metrics, and verdict (`improved` / `mixed` / `regressed` / `inconclusive`).
- **Optimization Memory**: Persists all trial verdicts into SQLite and feeds them into `prior_evolution_history.json` so subsequent Proposer cycles learn from prior successes and regressions; applying a trial-improved proposal marks capabilities `verified`.

## [v0.2.0] - 2026-12-15
### Added
- **Manual Evolution Loop (`POST /api/projects/:id/evolve`)**: Explicit conversation scope selector (include/exclude), optional evolution goal, transparent read-scope & budget summary, and isolated staging export (`data/staging/<proposalId>/`).
- **Real Claude Code Outer Proposer**: Headless CLI integration (`claude -p --output-format stream-json --verbose --allowedTools Read,Glob,Grep --max-budget-usd ...`) confined to the isolated staging folder, plus Direct API fallback (Anthropic/OpenAI) and `[TEST MOCK]` offline proposer.
- **Security & Validation**: `<untrusted_conversation_transcript>` prompt-injection boundary tags, regex + configured-key secret redaction before staging, and strict Zod validation of proposed capability changes.
- **Candidate Compare & Version Lifecycle**: Before/after capability diff viewer, clickable evidence citations back to source conversations, one-click Apply (immutable `v1`, `v2`, ...), Discard, per-capability Enable/Disable toggle, Rollback to any version or v0 baseline, and automatic chaining so each evolution builds upon the current active version and sees prior attempts.

## [v0.1.0] - 2026-12-15
### Added
- **Core Local Workbench & SQLite WAL Persistence**: Projects bound to local folders, multiple conversations per project, immutable UI message history separated from model working context, and autoincrement `run_events` table.
- **Dual-Model Configuration & Real LLM Clients**: Native streaming clients for OpenAI-compatible APIs (`/chat/completions`) and Anthropic Messages API (`/v1/messages`), plus a clearly labeled `[TEST MOCK]` scripted provider for offline automated testing.
- **Freehand-Style Inner Execution Harness**: Concise system prompt, workspace-confined `shell` + `read_file` + `write_file` tools, secret env scrubbing, regex output redaction, large-output disk spooling, per-turn resource meter (`turn | ctx | tokens | cost`), and destructive write-op confirmation gating.
- **Raw-Preserving Long-Context Compaction**: Automatic archiving of raw working context transcripts to disk before replacing working context, preserving user wishes and active constraints while keeping UI conversation history immutable.
- **SSE Streaming & Crash Recovery**: `Last-Event-ID` event replay across browser refreshes, live Stop abort, and automatic startup recovery of interrupted runs and ambiguous write operations.
- **Quiet Refined Desktop Web UI**: Warm-white (`#FAF9F6`), ink-grey (`#1E2428`), muted teal (`#2D6A6A`) 3-pane workbench with empty project onboarding, streaming chat, collapsible monospace shell logs, workspace file/diff inspector, capability panel shell (`Enabled / Candidates / History`), and dual-model Settings modal.
- **Example Workspace & Acceptance Suite**: `examples/exp-analysis/` heterogeneous experiment analysis project, Vitest unit/integration tests, and `npm run accept` end-to-end acceptance script.
