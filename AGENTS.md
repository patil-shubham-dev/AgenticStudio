# AGENTS.md — rules for working in this repository

AgenticOS: a universal desktop harness for AI coding agents. It recreates the Claude
Desktop Code interface and drives whichever model the user chooses (DeepSeek built in,
Codex, Kimi, Qwen, MiniMax, Gemini, OpenCode, ZCode, MiMo, OpenRouter, Groq, Mistral,
Cerebras, local Ollama / LM Studio, or any OpenAI-compatible endpoint). One engine and
window that can use any model available, prioritizing the user's free-tier API keys.

## Document map

| File | Purpose |
|---|---|
| `AGENTS.md` | This file — rules and conventions. |
| `README.md` / `README.zh-CN.md` | Project overview, architecture, install, roadmap. |
| `features.md` | Product intent: our own engine + window, running on free keys. |
| `SPEC.md` | Feature-by-feature spec of the Claude app surface, one test per feature. |
| `Difference.md` | Gap analysis: SPEC vs what this repo currently implements. |
| `OpenCode-Integration.md` | Investigation + plan for using the locally installed OpenCode as a provider backend. |
| `REVERSE.md` | Verified architecture map, IPC/core/design-token inventory, feature status, roadmap. Update when described behavior changes. |
| `AUDIT.md` | Evidence-based audit: environment/build state, multi-provider architecture, feature parity, prioritized roadmap. |
| `NOTICE.md` | Third-party attribution. |
| `new-2.42304.0/` | Current source tree (New UI, recreated from Claude Desktop 2.42304.0). |
| `poc/opencode/` | Measurement probes and evidence for the OpenCode integration. |
| `archive-agentcall` (remote branch) | Preserved history of the repository's earlier AgentCall work. Do not delete or rewrite. |

## Build & test

- Everything happens inside the source tree folder (`new-2.42304.0/`).
- App (Electron + React, Vite): `app/` — `npm ci`, `npm run build`, `npm start`, `npm test`.
- Harness (backend that drives model cores): `harness/` — `npm ci`, `npm test`.
- Packaging: `npm run package` (macOS) or `npm run package:win` inside `app/` (needs `reference/` assets which are NOT in this repo).
- Node.js 22.19+ required; this machine has Node 26 and Python 3.14.
- Windows note: the original UI targets macOS/Apple Silicon. Any packaging or path
  work must be verified on Windows; `%APPDATA%` vs `~/Library/...` differences are
  real bugs waiting to happen.

## Hard rules

1. **Never commit API keys, tokens, or credentials** — not in code, not in config,
   not in `profile/` patches. Keys live in OS credential storage or user-supplied
   config files that are gitignored.
2. **Never commit** `node_modules/`, `releases/`, packaged builds, or large binaries.
   `.gitignore` already covers them; keep it that way.
3. **UI components in `app/src/generated/` are sliced from the official Claude app**
   by generators (`app/scripts/extract-*.mjs`). Prefer regenerating over hand-editing;
   if you must hand-edit, say so in the commit message.
4. **Model-agnostic harness principle**: the app layer must not know about specific
   providers. Provider logic (auth, endpoints, model lists, quirks) belongs behind a
   core/bridge adapter. A new provider is a new adapter + catalog entry, never app
   changes.
5. **Free keys first**: default provider wiring must work with free-tier keys.
   Anything that requires a paid account needs a free-tier alternative documented
   in `features.md`.
6. **One feature, one test**: every feature added or carried over ships with at
   least one test that fails without it (`npm test` in `app/` and `harness/`).
7. **Destructive actions need explicit confirmation**: deleting files or branches,
   `git reset --hard`, force-push, deleting migrations/data dirs, overwriting the
   packaged build or `.env`-like files. Never do them silently.
8. **Don't touch app data folders** (`%APPDATA%\AgenticOS`, `%LOCALAPPDATA%\Claude*`,
   `~/Library/Application Support/...`) — they hold the user's real session data.
9. **Do not rewrite published history**: `main` and `archive-agentcall` on the remote
   are append-only from this repo's perspective. Never force-push or delete branches
   without explicit instruction.
10. **Repackaging the ASAR is a release action** — never repack or replace the
    packaged build silently; state what will be rebuilt and why.

## Conventions

- Match surrounding code style; plain Node ESM (`.mjs`) in harness, React in app.
- Comments explain why, not what. No dead code, no leftover debug logging.
- Errors are handled explicitly; no empty catch, no swallowed rejections.
- Keep commits scoped and atomic; messages explain reasoning, not the diff.
- Docs (`README.md`, `SPEC.md`, `features.md`, `Difference.md`, `REVERSE.md`, `AUDIT.md`)
  are living documents: when you change behavior they describe, update them in the
  same change.

## Local tooling

- Ghidra 12.2 at `C:\Users\SHUBHAM\tools\ghidra_12.2_PUBLIC\` with JDK 25
  (`C:\Users\SHUBHAM\tools\jdk-25.0.5+8\`, `JAVA_HOME` set for the user) — launch
  via `ghidra-run` (GUI) or `ghidra-headless` (analyzeHeadless) on PATH. JDK 21 is
  also installed but Ghidra 12.2 requires 25+. For native analysis of Electron
  binaries; REA (reverse-engineering MCP) available in-session for binary/ASAR
  analysis.
