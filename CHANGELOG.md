# Changelog

All notable changes to **WishHarness** are documented here across iterations `v0.1` through `v1.0`.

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
