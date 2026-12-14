# WishHarness Roadmap (`v0.1` → `v1.0`)

WishHarness evolves iteratively from a rock-solid local AI workbench into a self-evolving project harness powered by a Freehand-style inner executor and a Claude Code outer proposer.

- [x] **v0.1 — Core Workbench Foundation**
  - Project folder binding, multi-conversation SQLite WAL persistence, real OpenAI-compatible & Anthropic streaming clients, Freehand-style inner executor (`shell`, `read_file`, `write_file`), raw-preserving compaction, SSE `Last-Event-ID` replay, crash/restart recovery, quiet refined 3-pane UI, and `exp-analysis` example + acceptance script.
- [ ] **v0.2 — Manual Evolution Loop & Claude Code Outer Proposer**
  - Real Claude Code headless CLI proposer (`claude -p --output-format stream-json --allowedTools ... --max-budget-usd ...`) + API fallback + `[TEST MOCK]`, manual **Evolve** scope selection modal, prompt-injection framing & secret filtering, isolated staging + Zod validation, candidate diff & evidence citations, immutable version apply / discard / disable / rollback.
- [ ] **v0.3 — Sandboxed A/B Trial Runner & Optimization Memory**
  - Isolated workspace snapshot cloning, scrubbed network-blocked sandbox env, holdout preference & single-case labeling, side-by-side Baseline vs Candidate trial comparison, and feeding prior evolution/trial history into subsequent evolutions.
- [ ] **v0.4 — UI Craft Polish, `@file` Mentions, Artifact Previewers & Live Diagnostics**
  - Markdown/CSV/code/diff previewers, `@file` composer autocomplete, conversation management (rename/archive), live model connectivity tester, and full coverage of all quiet UI states.
- [ ] **v0.5 — P1: Trial-Gated Script Capabilities & Capability Pack Import/Export**
  - Executable project `script` tools materialized into `.wishharness/scripts/` behind A/B verification, plus JSON capability pack export/import across projects.
- [ ] **v0.6 — P1: SQLite FTS5 Global Search (`Cmd/Ctrl+K`), Dark Theme & Keyboard Shortcuts**
  - Instant full-text search across conversations, messages, capabilities, and workspace files; quiet Dark Ink theme; keyboard-first command palette.
- [ ] **v0.7 — Freehand Working Memory & Codex-Style Execution Controls**
  - Model-readable `transcript.json` sync + archive browser + manual compaction, per-project permission modes (`workspace-write`, `read-only`, `confirm-writes`), and structured Run Waterfall timeline.
- [ ] **v0.8 — Harness-RSI Regression Eval Suites & Capability Telemetry**
  - Pinned multi-case regression eval suites per project to prevent continual forgetting, plus capability usage and trial win-rate telemetry.
- [ ] **v0.9 — Security Hardening, Chaos Recovery Tests & CLI (`start`/`doctor`/`accept`)**
  - Symlink escape, prompt-injection, secret-leak, and crash-recovery chaos tests; first-class `wishharness` CLI with `doctor` diagnostics; headless browser UI verification.
- [ ] **v1.0 — Production Release & Complete Documentation**
  - Full `README.md`, `docs/ARCHITECTURE.md`, final `CHANGELOG.md` & `ROADMAP.md`, end-to-end verification, and `v1.0` release tag.
