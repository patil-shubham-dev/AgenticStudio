# AGENTS.md — rules for working in this repository

Agentic Studio (formerly OpenClaude Desktop): a 1:1 recreation of the Claude Desktop Code interface that drives
AI model cores chosen by the user (DeepSeek built in, Codex, Kimi, Qwen, MiniMax,
Gemini, OpenCode, ZCode, MiMo, or any OpenAI-compatible endpoint). This repo is being
modified — not started from scratch — into a **new, universal harness**: one engine and
window that can use any model available, prioritizing the user's free-tier API keys.

## Document map

| File | Purpose |
|---|---|
| `AGENTS.md` | This file — rules and conventions. |
| `features.md` | Product intent: our own engine + window, running on free keys. |
| `SPEC.md` | Feature-by-feature spec of the Claude app surface, one test per feature, 3-part build plan. |
| `Difference.md` | Gap analysis: SPEC vs what this repo currently implements (missing / extra / improvements). |
| `OpenCode-Integration.md` | Investigation + integration plan for using the locally installed OpenCode (v2.2.6) as a model/provider backend. |
| `REVERSE.md` | Technical reconstruction reference: verified architecture map, IPC/core/design-token inventory, feature status, integrations, roadmap. Update it when behavior it describes changes. |
| `AUDIT.md` | Evidence-based repository audit (2026-11-14): environment/build state, upstream divergence, multi-provider architecture, feature parity, prioritized roadmap. |
| `new-2.42304.0/` | Current app source tree (New UI, recreated from Claude Desktop 2.42304.0). |
| `OpenClaude Desktop-win32-x64/` | Packaged Windows build (gitignored artifact, do not commit). |
| `old-2.31226.0/` | Removed old-UI tree — deletion committed (`0dee8b0`); history retains it. Do not restore. |

## Build & test

- Everything happens inside the version folder you picked (`new-2.42304.0/`).
- App (Electron + React, Vite): `app/` — `npm install`, `npm run build`, `npm start`, `npm test`.
- Harness (backend that drives model cores): `harness/` — `npm install`, `npm test`.
- Packaging: `npm run package` inside `app/` (needs `reference/` assets which are NOT in this repo).
- Node.js 22.19+ required; this machine has Node 26 and Python 3.14.
- Windows note: the original project targets macOS/Apple Silicon. Any packaging or
  path work must be verified on Windows; `%APPDATA%` vs `~/Library/...` differences
  are real bugs waiting to happen.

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
8. **Don't touch app data folders** (`%LOCALAPPDATA%\Claude*`, `~/Library/Application
   Support/...`) — they hold the user's real session data.
9. **Do not restore `old-2.31226.0/`** from git history or copy code from it unless
   the user asks; it's the deprecated old UI.
10. **Repackaging the ASAR is a release action** — never repack or replace the
    packaged build silently; state what will be rebuilt and why.

## Conventions

- Match surrounding code style; plain Node ESM (`.mjs`) in harness, React in app.
- Comments explain why, not what. No dead code, no leftover debug logging.
- Errors are handled explicitly; no empty catch, no swallowed rejections.
- Keep commits scoped and atomic; messages explain reasoning, not the diff.
- Working tree note: the `old-2.31226.0/` removal was committed (`0dee8b0`, user-approved
  2026-11-13); no pending deletions remain.
- Docs (`SPEC.md`, `features.md`, `Difference.md`) are living documents: when you
  change behavior they describe, update them in the same change.

## Local tooling

- Ghidra 12.2 at `C:\Users\SHUBHAM\tools\ghidra_12.2_PUBLIC\` with JDK 25
  (`C:\Users\SHUBHAM\tools\jdk-25.0.5+8\`, `JAVA_HOME` set for the user) — launch
  via `ghidra-run` (GUI) or `ghidra-headless` (analyzeHeadless) on PATH. JDK 21 is
  also installed but Ghidra 12.2 requires 25+. For native analysis of Electron
  binaries; REA (reverse-engineering MCP) available in-session for binary/ASAR
  analysis.
