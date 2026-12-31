# REVERSE.md — Technical Reconstruction Reference

**Project:** Agentic Studio (renamed from OpenClaude Desktop on 2026-12-01) — a 1:1 recreation of the Claude Desktop Code interface
(source tree `new-2.42304.0/`), being converted into a **universal model-agnostic
harness** that runs on the user's free-tier API keys, with the locally installed
**OpenCode** as an additional zero-key provider backend.

**Last updated:** 2026-12-01 · **Revision:** r6 (Agentic Studio rebrand) · **Revision history:** §11

This file is the project's **technical source of truth**. It records how the codebase
actually works — entry points, IPC surface, state, persistence, design tokens, assets,
integrations, and the reconstruction state of every feature — so future work never has
to re-reverse-engineer the same ground. When code and any document disagree, **verify
the code and runtime behavior first, then fix the document**.

**Sibling docs (preserved, targeted edits only):**

| File | Scope |
|---|---|
| `AGENTS.md` | Working rules for this repo (hard rules, doc map, tooling) |
| `features.md` | Product intent: own engine + window, free keys first |
| `SPEC.md` | Feature-by-feature spec of the Claude app surface, one test per feature, 3-part build plan |
| `Difference.md` | Gap analysis: SPEC vs repo today (missing / extra / improvements / decisions) |
| `OpenCode-Integration.md` | OpenCode v2 investigation + PoC report (Appendix in §7.2) |
| `REVERSE.md` | **This file** — implementation-level reconstruction reference |

---

## 1. Repository architecture

### 1.1 Layout

```
Claude-Desktop-Clone/
├── REVERSE.md                    ← this file
├── AGENTS.md / SPEC.md / features.md / Difference.md / OpenCode-Integration.md
├── poc/opencode/                 ← isolated OpenCode PoC (NOT part of the app build)
├── new-2.42304.0/                ← the application source tree ("New UI")
│   ├── app/                      ← Electron + React desktop app
│   │   ├── electron/             ← main process (CJS), preload, services
│   │   ├── src/                  ← renderer (plain ESM JS + JSX, zero TypeScript)
│   │   ├── src/generated/        ← 1557 files sliced from official Claude Desktop
│   │   ├── scripts/              ← 48 extract-*.mjs generators, prepare-ui.mjs, packaging, 80 *-ui-test.mjs
│   │   ├── tests/                ← 714 *.test.mjs (node --test)
│   │   ├── public/               ← static assets (images/illustrations, third-party fonts license)
│   │   └── native/computer-use/  ← macOS-only SwiftPM package
│   ├── harness/                  ← backend "cores" runtime (ESM)
│   │   ├── bin/codex-app-server.mjs
│   │   ├── packages/             ← 5 packages (see §4)
│   │   ├── vendor-packages/      ← 68 files: 67 deepseek-ai-dsh-* tarballs + workflow-build.json
│   │   ├── tests/                ← 90 *.test.mjs + 14 *-smoke.mjs + 1 fixture = 105 files
│   │   └── profile/              ← cordis.yml template + cordis.patch.yml
│   ├── claude-ext/               ← extension docs
│   ├── scripts|tools/            ← extraction/analysis tooling
│   └── docs/                     ← windows.md, windows-bugs.md (+ images)
├── OpenClaude Desktop-win32-x64/ ← packaged Windows build (gitignored artifact)
└── reference/                    ← ABSENT (see §6.6 — build blocker)
```

Rules already encoded in `AGENTS.md`: never commit secrets / `node_modules/` /
packaged builds; regenerate `src/generated/` instead of hand-editing; provider logic
always behind a core/bridge adapter (app layer stays provider-agnostic); one feature
one test; `old-2.31226.0/` (deprecated old UI) was deleted in commit `0dee8b0` and
must not be restored.

### 1.2 App: Electron main process

Entry: `new-2.42304.0/app/package.json` → `"main": "electron/main.cjs"`
(name `code-desktop-local`, version **0.2.187**, `"type": "module"` — the `.cjs`
extension is what keeps the main process CommonJS). **4698 lines.**

`app/electron/setup-requirements.cjs` enforces Node ≥ 22.19 at runtime via
`MIN_NODE = [22, 19, 0]` (there is **no `engines` field** in package.json).

Startup sequence (in source order):

1. Module load: `app.setName("Agentic Studio")`; `CODE_DESKTOP_DATA` env can
   override `app.getPath("userData")`, which otherwise stays at the pre-rename
   `%APPDATA%\OpenClaude Desktop` (`DATA_DIR_NAME`) so sessions carry over;
   `protocol.registerSchemesAsPrivileged` for `file-preview` and `mcp-app-sandbox`.
2. `app.requestSingleInstanceLock()` (win/linux; macOS uses its own activation path).
3. `app.whenReady()` → `protocol.handle` for both custom schemes; preferences + i18n
   init; computer-use services (glow / cursor / teach / watch-record / side-panel).
4. Config read from `<userData>/preferences.json` (atomic write: tmp + rename).
5. `windowRegistry.read()` → `createMainWindow` per saved window; `openPopout` /
   `openSessionPopout` for popouts (they are real BrowserWindows, not iframes).
6. `CodexClient` created (harness connection, §4.3); desktopSettings service started.
7. Quit-guard + `installShutdownHandler` → `stopAllCodexClients`, terminal teardown,
   preview teardown, monitor/schedule service stops.

`createMainWindow` (~line 2225): hidden titlebar, `sandbox: true`,
`contextIsolation: true`, `nodeIntegration: false`, preload `electron/preload.cjs`.
`loadMainWindow` loads `../dist/index.html` or `CODE_DESKTOP_DEV_URL`.
`window-all-closed` is a no-op on darwin.

### 1.3 Preload & IPC architecture

`app/electron/preload.cjs` (41 lines) exposes `window.desktop`:

```js
call(action, payload)            // → ipcRenderer.invoke("desktop:call", ...)
appearance()                     // → sendSync("desktop:appearance")
setFileEditDirty(dirty)          // → send("desktop:file-edit-dirty")
onFileAutosaveFlush({flush,flushed})
pathForFile(file)                // webUtils
onEvent(handler)                 // → on("desktop:event")
terminal: { call, write, onEvent } // → "terminal:call" / "terminal:write" / "terminal:event"
```

**Multiplexer pattern — only 6 `ipcMain.*` registrations exist** (counted by grep
across `app/electron/`):

| Channel | Type | Registered at |
|---|---|---|
| `desktop:call` | `handle` (invoke) | `main.cjs:3207` |
| `desktop:appearance` | `on` | `main.cjs:1553` |
| `desktop:file-edit-dirty` | `on` | `main.cjs:203` |
| `desktop:file-autosave-flushed` | `on` | `main.cjs:186` |
| `terminal:call` | `handle` | `terminal-service.cjs:922` |
| `terminal:write` | `on` | `terminal-service.cjs:926` |

`desktop:call` dispatches on an action string. **156 distinct `case` labels**
(grep `^\s*case "…":` over `main.cjs`; first `remoteControl/status/read` at line
2925, last `account-auth` at 4612) **plus prefix families** dispatched inside
delegating handlers: `preview-*` (49 actions in `preview-service.cjs`), `mcp-app:*`
(6), `computer-use:*` (8), `watch-record:*` (5), monitor / schedule-state / stop (4).

Representative action names (verbatim, from grep): `remoteControl/status/read`,
`remoteControl/enable`, `remoteControl/pairing/start`, `remoteControl/client/list`,
`remoteControl/client/revoke`, `popout-open`, `window-open`, `session-popout-state`,
`session-popout-pin`, `window-layout`, `window-side-sessions`, `split-menu-state`,
`popout-dock`, `popout-sync`, `init`, `reconnect`, `bypass-carry-clear`, `interrupt`,
`steer`, `session-action`, `btw-session`, `customize`, `codex-features`,
`local-artifacts`, `local-routines`, `local-projects`, `surface-workspace`, `rpc`.

**Renderer→core RPC:** `case "rpc"` (`main.cjs:3545`) is gated by an allowlist of
exact method names (~lines 1226–1293): `thread/start|resume|read|list|turn/start`,
`thread/queue/*`, `thread/goal/*`, `codeDesktop/*`, etc. Methods not in the list are
rejected — this is the security boundary for model-core calls.

**Main→renderer events:** `emit()` → `windowRegistry.dispatch` → `desktop:event`.
**24 distinct `kind:` literals** (grep-verified, complete list): `add-to-prompt`,
`chrome-site`, `code-cleanup-progress`, `computer-use-dock-state`,
`computer-use-emergency-stop`, `computer-use-in-use`, `computer-use-lock`,
`computer-use-teach`, `config-updated`, `connection`, `desktop-navigate`,
`extensions`, `layout-command`, `mcp_tool_call`, `open-file-ref`, `popout-data`,
`popout-docked`, `popouts`, `popout-session-view`, `session-list`, `sidebar-state`,
`stats`, `watch-record-complete`, `window`.

**Terminal:** `terminal:call` exposes 17 ops: `hello, list, create, attach, resize,
detach, rename, restart, close, run, probe, ready, wait, adopt, clear, input, paths`
(backed by `node-pty` 1.2.0-beta.14).

### 1.4 Renderer

- **Zero TypeScript** in `app/src/` (glob: 0 `.ts`/`.tsx`). Plain ESM `.mjs` / `.jsx` / `.js`.
- Entry HTML `app/index.html`: CSP, `<div id="root">`, `<script type="module" src="/src/main.jsx">`,
  fonts/CSS preloaded from `/assets/v1/…`.
- Root component `app/src/main.jsx` — **7640 lines**; renders
  `CdsLabelsContext.Provider → App`; exports `App`, `PopoutApp`, `SessionRailShownScope`.
- Vite config (`app/vite.config.js`): `base: "./"`, react plugin, dev port **4319
  strictPort**, worker `es` format, bundle-budget guards + build-evidence emitters
  (`highlight-build.json`, `response-math-build.json`, `word-diff-build.json`); KaTeX
  must remain a single on-demand chunk.
- Content rendering: `prosemirror-*` 1.42.5 (editor), `react-markdown` 10.1.0,
  `@shikijs/*` 4.4.3 (code highlight), `katex` 0.16.47 (math), `micromark` 4.0.2,
  `@xterm/xterm` 6.0.0 (terminal UI).

### 1.5 State management

No redux / zustand / mobx. **Plain module-singleton stores + `useSyncExternalStore`**
(hooks in `src/main.jsx`).

- Central reducer: `app/src/state.js` — `emptyState` holds `items / active / plans /
  diffs / approvals / usage / turnStats / turnErrors / goals / threads`, …
- **17 `*-store*.mjs` files** (glob count), e.g. `composer-draft-store`,
  `side-chat-store`, `terminal-store`, `tile-layout-store`, `toast-store`,
  `split-view-store`, `customize-store`, `persona-store`.

### 1.6 Persistence (runtime, under Electron `<userData>`)

Overridable via `CODE_DESKTOP_DATA` / `CODE_DESKTOP_DATA_DIR` env.

| Path | Owner | Format / notes |
|---|---|---|
| `<userData>/preferences.json` | `main.cjs` (~line 1774, tmp+rename atomic write) | theme, interfaceFont, windows, … |
| `<userData>/harness/providers.json` | `model-settings.cjs` | `{providers:[{route, displayName, api, baseURL, models}]}` — **no keys** |
| `<userData>/harness/provider-keys.bin` | `model-settings.cjs` + `harness-profile.cjs:265` | Electron **safeStorage**-encrypted keys; applied as managed `llm-pi-ai` row + env `CODE_DESKTOP_PROVIDER_KEY_<route>` |
| `<userData>/harness/overlay.json`, `overlay.patch.yml`, `user.patch.yml`, `last-start.json` | `harness-profile.cjs` | cordis overlay state machine (§4.6) |
| `<userData>/local-environment.bin`, `commands/`, `attachments/`, `downloads/`, `preview-frames/`, `workflows/`, `sessions/`, `workspaces/`, `terminal-shell-integration/`, `terminal-bin/`, window-state files, `open-windows.json`, popouts file | respective services | |
| Managed settings | `/Library/Application Support/OpenClaude Desktop/managed-settings.json` (mac) · `%ProgramData%\OpenClaude Desktop\managed-settings.json` (win) | |

⚠️ Repo `workspace/` dirs are **test scratch**, not user-data persistence.

### 1.7 Build & packaging

- App: `npm run prepare:ui` (copies CDS assets from `reference/`, §2.6) →
  `vite build`; `npm start` = `electron .`; tests `node --test
  --test-concurrency=1 tests/*.test.mjs`.
- `npm run package` (darwin/arm64): `electron-packager` + `bundle-harness` +
  `sign-local`; `--ignore` whitelist keeps a few hand-written models
  (`workflow-progress-model`, `bridge-text-model`, `deliverable-records`,
  `agent-tool-titles`, `thread-history-model`, `turn-error-model`,
  `host-path-model`) and only `node-pty`'s darwin-arm64 prebuilds.
- Windows: `app/scripts/package-win.mjs` — builds `icon.ico`, electron-packager
  win32/x64 with resedit, node-pty win32-x64 ConPTY unpackDir, swaps harness platform
  packages via `npm ci --os=win32 --cpu=x64`, outputs
  `releases/OpenClaude-Desktop-<version>-win32-x64.zip` (portable); validates
  `electron/` imports against a src whitelist.
- Repackaging the shipped ASAR is a **release action** — never done silently
  (`AGENTS.md` rule 10). Shipped build: `OpenClaude Desktop-win32-x64/`
  (Electron 44.4.3, app v0.2.187, `app.asar` + `resources/harness/`), rebuilt
  from this tree on **2026-12-01** with explicit approval; the previous tree is
  kept at `OpenClaude Desktop-win32-x64.bak-20261201`. The build is unsigned
  (no certificate configured).
- **P0 measured (2026-11-14, Windows):** `npm ci` succeeds from the committed
  lockfiles. npm 11.20 gates lifecycle scripts (`allowScripts`), so electron's
  binary needs `node node_modules/electron/install.js` and the harness natives
  need explicit approval + `npm rebuild` (koffi, node-pty, tree-sitter-bash; now
  recorded in `harness/package.json`). `prepare:ui` remains blocked by the absent
  `reference/`, but `vite build` succeeds once `public/` is restored; the Windows
  path-separator bug (lines 25/29 compared `path.relative()` results with POSIX
  module ids, so the `emit-highlight-evidence` worker-graph recorder never
  matched) is fixed in `3aa207b` and `npx vite build` exits 0 on Windows.
  `tests/vite-config-separators.test.mjs` guards the two call sites.

---

## 2. Programming languages & technical accuracy

| Subsystem | Language / format | Runtime | Notes |
|---|---|---|---|
| `app/electron/**` | CommonJS `.cjs` (+ `.mjs` models) | Electron 44.4.3 main | `main.cjs` 4698 lines; window/IPC/permissions |
| `app/src/**` | ESM `.mjs` + `.jsx` (**zero TS**) | Chromium renderer, React **19.3.0** | Vite 8.3.0, `@vitejs/plugin-react` 6.1.1 |
| `app/src/generated/**` | ESM `.mjs` (1029) + `.js` (473) + `.json` (46) + `.cjs` (2) + `.css` (1) + `.webp` (6) = **1557 files** | renderer | generated — never hand-edit (§2.5) |
| `app/tests/**` | `node:test` `.test.mjs` — **714 files** | Node ≥22.19 | `--test-concurrency=1` |
| `app/scripts/**` | `.mjs` generators + 80 `*-ui-test.mjs` Electron suites | Node/Electron | 48 `extract-*.mjs` |
| `app/native/computer-use/` | **Swift 5.9 / SwiftPM** (macOS 14+): `ComputerUseCore` (23 `.swift`), `ComputerUseBridge` (1), `ComputerUseNAPI` (C glue, 0 swift), Tests (12) | macOS N-API addon `build/computer_use.node` | **Windows skips it** (`package-win.mjs`) |
| `harness/**` | ESM `.js`/`.mjs` | Node ≥22.19 | pnpm 11 workspace |
| `poc/opencode/**` | ESM `.mjs` | Node 26 | isolated PoC, not in app build |

Other versions: `@xterm/xterm` 6.0.0, `@shikijs/*` 4.4.3, `prosemirror-*` 1.42.5,
`react-markdown` 10.1.0, `katex` 0.16.47, `node-pty` 1.2.0-beta.14, `micromark`
4.0.2, `yaml` 2.9.1. Machine context: Node 26.13.0, Python 3.14, Windows.

Dead dependency (verified by grep — **0 imports** in `app/src` or `app/electron`):
`@phosphor-icons/react` is declared in `app/package.json` but unused (icons come from
the Anthropicons glyph map, §6.4). Candidate for removal in a cleanup phase.

**Data shapes worth memorizing:**

```jsonc
// <userData>/harness/providers.json — no secrets ever live here
{ "providers": [ { "route": "string", "displayName": "string",
                   "api": "string", "baseURL": "string", "models": ["…"] } ] }

// <userData>/harness/overlay.json — cordis overlay state machine
{ "rows": { "<table>.<id>": { …managed row… } }, "inserts": { "<table>": [ … ] } }
```

```js
// app/electron/preload.cjs — the entire renderer→main surface (6 channels)
desktop.call(action, payload);          // 156+ action labels (§1.3)
desktop.terminal.call(op, payload);     // 17 terminal ops
desktop.onEvent(e => …);                // e.kind ∈ 24 known kinds
```

---

## 3. Generated UI (`app/src/generated/`) — how Claude's UI was sliced

- **1557 files** (Get-ChildItem count): 1029 `.mjs`, 473 `.js`, 46 `.json`, 2 `.cjs`,
  1 `.css`, 6 `.webp`, across 42 subdirs + 4 top-level files.
- Produced by **48 `app/scripts/extract-*.mjs` generators**; each has a paired
  `verify-gen-*.mjs` check executed by `scripts/prepare-ui.mjs`.
- Repo rule (AGENTS.md rule 3): **regenerate over hand-edit**; if forced to hand-edit,
  say so in the commit message.
- Notables: `icons.json` (371 Anthropicons glyphs, §6.4), `code-theme-colors.json`
  (26 code themes), `spark-thinking.json`, `mcp-empty.json`,
  `working-line/manifest.json` (+ webp sprite sheets for the working-line animation).

---

## 4. Harness — the backend "cores" runtime

### 4.1 Packages (5, under `harness/packages/`)

| Package | Purpose | Transport | Entry |
|---|---|---|---|
| `acp-bridge` | Codex protocol over **ACP** for Gemini CLI / Qwen Code / Kimi Code / MiniMax Code | stdio JSON-RPC, both directions | `src/server.js`, `bin/app-server.mjs` |
| `code-desktop-app` | dsh profile bundle | — (cordis patches) | `cordis.patch.yml` |
| `codex-app-server` | **the core runtime**: Cordis plugin serving Codex app-server JSON-RPC on stdio; 47 src files incl. sandbox-fs / shell / approval, transport, projection, workflows | stdio | `src/index.js` via `bin/codex-app-server.mjs` |
| `opencode-bridge` | OpenCode / MiMo via `opencode serve` loopback HTTP port + basic auth + SSE | HTTP + SSE | `src/server.js` (AgentServer/freePort) — **zero deps** |
| `zcode-bridge` | official `zcode app-server --stdio` behind a bridge | stdio | `src/server.js`, `bin/app-server.mjs` |

`harness/vendor-packages/`: **67 `deepseek-ai-dsh-*-0.2.0-rc.2-<hash>.tgz` tarballs**
(+ `workflow-build.json`), wired as `file:` deps — the vendored DeepSeek "dsh" runtime.

### 4.2 Core registry — 9 cores (verified)

`app/electron/core-registry.mjs` line 147: `BUILT_IN = [deepseek, zcode, opencode,
mimo, kimi, qwen, gemini, minimax]` (**8**) **+ Codex** via the bundled Extension
Pack `app/extensions/codex/manifest.json` (kind `"native"`, codex 0.162.1 release
assets incl. win32-x64/arm64) = **9 cores total**. Per-core descriptors in
`app/electron/cores/*.mjs` (9 files). Capabilities via `coreCapabilities()`,
lookup via `coreForEngine()`; selection/download in `core-manager.cjs`.

### 4.3 App ↔ harness connection

`app/electron/codex.cjs` `resolveCore()` decides what to spawn, then Electron main
runs `node <harness>/bin/codex-app-server.mjs app-server --stdio` as a child process.
**Protocol: newline-delimited JSON-RPC (no `jsonrpc` field) over stdio** — the
"universal harness contract" documented in `SPEC.md §1` (requests: `initialize`,
`model/list`, `account/*`, `config/*`, `mcpServerStatus/list`, `skills/*`,
`plugin/*`, `hooks/list`, `thread/*`, `turn/start|steer|interrupt`, `review/start`,
`codeDesktop/*`, …).

`resolveCore()` kinds, in priority order:

1. `CODEX_BINARY` env override
2. chosen core descriptor:
   - `builtin` → the DeepSeek harness script
   - `bridge` → `harness/packages/<bridge>/bin/app-server.mjs` with env
     `CODE_DESKTOP_CORE_ID`, `PROVIDERS_FILE`, `AGENT_BINARY`, `RUNNER`, `VERSION`,
     `BRIDGE_STATE`, `NODE_BINARY`
   - `native` (extension pack) → the pack's agent binary with `foreignCoreEnv`
     blanking DeepSeek/provider keys

### 4.4 Extension packs

`app/electron/extension-packs.cjs`: a folder or `.zip` containing `manifest.json`
`{format: 1, version, core: {…, bridge?: {script}, agent?: {binary, release}}}` +
`bridge/…`. Two-step inspect → install into `<userData>/extensions/<id>/`;
`registerCores()` merges them into the registry; a bundled-pack upgrade path exists
(`installBundled`). Limits: MAX_FILES 5000, MAX_BYTES 200 MB.

### 4.5 providers.json & key management

Runtime files under `<userData>/harness/` (see §1.6). Keys never touch
`providers.json`; they are `safeStorage`-encrypted into `provider-keys.bin` and
injected at core spawn as `CODE_DESKTOP_PROVIDER_KEY_<route>`, plus a managed
`llm-pi-ai` row via `harness-profile.cjs setManagedRow`
(`app/electron/model-settings.cjs` lines 18–21, 88–95; `harness-profile.cjs:265`).

### 4.6 Cordis profile layering (order matters)

```
harness/profile/cordis.yml (empty [])
 → dsh-base cordis.patch.yml
 → packages/code-desktop-app/cordis.patch.yml
 → profile/cordis.patch.yml
 → <userData>/harness/overlay.patch.yml
 → <userData>/harness/user.patch.yml
```

User profile dir `<DSH_HOME>/code-desktop/profile` seeded by `harness/bin/profile.mjs`
`prepareProfile` (template copy, **never** overwrite). Overlays reach the core via
env `CODE_DESKTOP_CORE_PATCHES` (path-delimiter-joined, absolute + existing only);
`CODE_DESKTOP_CORE_SAFE_MODE=1` skips all overlays (`harness/bin/codex-app-server.mjs`
lines 39–50). Overlay state machine lives in `app/electron/harness-profile.cjs`
(`overlay.json {rows, inserts}`; `setManagedRow` / `removeManagedRow` / `setCoreEnv`;
`markPending`; `last-start.json`).

### 4.7 Notable byte-identical files

`harness/packages/{acp-bridge,opencode-bridge,zcode-bridge}/src/win-process.js` —
**3 copies**, all SHA256 `C0A73964…E13CC`, 13,784 bytes each (Windows process
spawn/kill helper). Duplicated by design (each bridge is standalone); any fix must be
applied to all three and kept byte-identical.

### 4.8 Harness tests

`harness/tests/` = **90 `*.test.mjs`** (what `npm test` runs) + **14
`*-smoke.mjs`** (`acp-bridge-smoke`, `opencode-bridge-smoke`, `zcode-bridge-smoke`,
`fake-model-smoke`, `live-smoke`, `hook-context-smoke`, `http-hook-smoke`,
`tool-selector-smoke`, `review-rewind-smoke`, `workflow-child-tools-smoke`,
`opencode-bridge-workflow-agents-smoke`, `zcode-bridge-workflows-smoke`,
`zcode-bridge-instructions-smoke`, `zcode-bridge-session-scope-smoke`) + 1 helper
(`workflow-core-fixture.mjs`) = 105 files.

> Correction history: earlier docs claimed "113 harness suites" (no counting method
> produces 113); the pre-adapter count was **86**; the OpenCode v2 adapter tests
> brought it to **90** as of r2. **P0 baseline (2026-11-14, after `npm ci`):**
> 847 tests / 771 pass / 70 fail / 6 skipped. The 29 files that previously crashed
> at import now run. All 70 failures are environment classes — Windows symlink
> EPERM/ENOENT (10), `spawn EFTYPE` (6), `listen EACCES` (2), macOS
> Seatbelt/POSIX-signal expectations, missing agent CLIs (Gemini/Kimi/Qwen/ZCode),
> and ~30 assertions in those areas — plus `ERR_UNSUPPORTED_ESM_URL_SCHEME` (3, a
> real Windows dynamic-import bug) and one file-level crash
> (`bash-description-fallback.test.mjs`, TypeError line 14). The OpenCode bridge
> surface is green except two POSIX-only cases.
>
> **App baseline (2026-11-14, same machine):** 714 files → 5,963 tests / 4,978
> pass / 908 fail / 13 cancelled / 64 skipped (62.9 min, exit 1). Classes:
> missing `reference/`/`vendor/` inputs (310), the Windows `URL.pathname` test
> bug (232), symlink `EPERM` + CRLF assertions (100), and 278 assorted
> assertions/errors. Full breakdown in AUDIT.md §5.3.
>
> **After P2 (`8d8f226`, targeted only):** provider suites 34 tests / 32 pass;
> the 2 failures are the pre-existing Windows classes (Codex catalog TOML path,
> `main.cjs` CRLF source regex). Related cross suites 33 / 31 / 1 (pre-existing
> path separators) / 1 skipped. `npx vite build` exits 0. The full suite was not
> rerun, so the P0 counts above remain the measured baseline.

Key e2e evidence: `codex-thread-lifecycle.test.mjs` runs the real Harness core
against a scripted Anthropic-Messages loopback model (no key, no network, private
HOME/DSH_HOME); `fake-model-smoke.mjs` drives the app's own `CodexClient` end-to-end
with a `DEEPSEEK_BASE_URL` fake — workflow tool, background terminals, thread/fork.

---

## 5. Feature status map (clone vs original Claude Desktop)

Statuses: **✔ implemented** · **◐ partial** · **✖ missing** · **n/a deliberate deviation**.
"Original" = official Claude Desktop 2.42304.0 surface recovered via the extracted
components and parity tests (SPEC §0). Detailed gap analysis lives in `Difference.md`;
this table is the implementation-verified index.

| Feature | Original behavior | Clone status | Key paths / symbols |
|---|---|---|---|
| Window chrome (hidden titlebar, single instance, saved windows) | same | ✔ | `main.cjs` `createMainWindow` (~2225), `windowRegistry`, single-instance lock |
| Popouts (real child windows, dock/undock, always-on-top, handback) | same | ✔ | actions `popout-*`, `session-popout-*`; `openPopout`, `openSessionPopout` |
| Composer (drafts, attachments, commands, skills) | same | ✔ | `composer-draft-store`, actions `init/reconnect/steer/interrupt` |
| Thread lifecycle (start/resume/read/list/fork/revert/compact/archive) | same | ✔ | `case "rpc"` allowlist `thread/*` → harness `codex-app-server` |
| Turn control (start/steer/interrupt/queue) | same | ✔ | `turn/*` RPC; `interrupt`/`steer` desktop actions |
| Streaming transcript + markdown + math + highlight | same | ✔ | `react-markdown`, `katex` single-chunk, `@shikijs/*`; state `items/turnStats/turnErrors` |
| Code themes | 26 themes | ✔ | `app/electron/code-theme-catalog.mjs` `CODE_THEMES` (2 Claude built-ins + 24 shikijs; defaults `claude-light`/`claude-dark`) |
| Light/dark/system theme | same | ✔ | `preferences.mjs` `DEFAULT_THEME 'system'` → `nativeTheme.themeSource`; `<html data-theme data-mode>` |
| OpenDyslexic interface font | same | ✔ | 4 woff2 faces `/assets/v1`, `interfaceFont: dyslexic` → `data-dyslexic-font` |
| Icons | Anthropicons | ✔ | `src/generated/icons.json` (371 glyphs) rendered via `String.fromCodePoint` in `src/icons.jsx` |
| Working-line / thinking animation | same | ✔ | `spark-thinking.json`, `working-line/manifest.json` + webp sprites |
| Empty-state illustrations | same | ◐ | only **4 SVGs** present (§6.5): session-progress / session-artifacts (+dark) — original has a wider illustration set |
| Terminals (multi-terminal, PTY, shell integration) | same | ✔ | `terminal-service.cjs` (17 ops), `node-pty`, `terminal-store` |
| MCP | support + sandboxed app surfaces | ✔ | channels `mcp-app:*` (6), event `mcp_tool_call`, `mcp-app-sandbox` protocol |
| MCP App widget model context (the widgets a card shared with the model) | `ui/update-model-context` → the next send's `toolStates` → the `<widget_context_hint>` and `read_widget_context` | ✔ (wired 2026-11-15) | `mcp-apps-host.cjs` `hintWidgetContext` / `readWidgetContext`, `agent-tools/widget-context.mjs` (`mcp__code_desktop__read_widget_context`), the hint goes into the text of the next `turn/start` |
| Preview port identity (who holds a port: ours or another program's) | the native module's `listTcpListeners` / `getProcessLineage` | ✔ (lsof/ps; netstat + PowerShell on Windows) | `r3b-preview-host.mjs` `hostProcessInfo` |
| Computer use | native macOS driver | ◐ | `app/native/computer-use/` is **macOS-only SwiftPM**; Windows ships without it; events `computer-use-*` exist; **Part 3 plan: Win32 driver** (features.md) |
| Watch/record | screen observation | ◐/✔ | `watch-record:*` (5 actions), event `watch-record-complete` |
| File previews | secure custom-scheme rendering | ✔ | `file-preview` protocol + `preview-*` (49 actions, `preview-service.cjs`) |
| Provider/model settings UI | per-core | ✔ | `model-settings.cjs`, `customize-store` |
| Local models (Ollama / LM Studio) | not in original | ✔ **presets + keyless overlay (P2, `8d8f226`)** | `provider-presets.mjs` rows `http://127.0.0.1:11434/v1` / `:1234/v1`; `isLocalEndpoint` (shared with `codexLocalEndpoint`) decides keyless server-side; `providerOverlayRow` omits `apiKeyEnv` and adds an inert auth header when no key is stored |
| OpenCode as provider backend | not in original | ✔ **implemented (v2 adapter)** | stages A–D (`0fa83e0`, `a38ae8c`, `7342773`, `c28c5e0`): generation-aware server layer, dynamic 2.x discovery, 2.x turn+stream, attach-first server + 2.x session surface; live E2E `poc/opencode/e2e-stage-d.json`; details §7.2 |
| Free-tier keys | not in original | ✔ **preset rows (P2, `8d8f226`)** | `provider-presets.mjs` ships Groq / Cerebras / Mistral with verified endpoints/models next to Anthropic/OpenAI/Gemini/OpenRouter; OpenRouter notes `:free` ids. GitHub Models retired 2026-07-30 and is not listed. opencode-bridge keeps its own free-tier handling (`flavor.js` `freeProviders`, `models.js` providerRank, 429 retry-after). Live free-key streaming proof still pending (AUDIT.md §6 P2) |

**Deliberate deviations (not gaps):** the visible brand is Agentic Studio, renamed
from OpenClaude Desktop on 2026-12-01 while internal identifiers, `OPENCLAUDE_*`
env vars, `claude://` links (plus the new `agentic-studio://` alias), and the
`%APPDATA%\OpenClaude Desktop` data folder keep their old names so existing
sessions and links survive; old-UI tree (`old-2.31226.0/`) deleted; engine is
universal (model-agnostic cores) instead of Claude-only; original-copyright assets
are regenerated via extract scripts from the local reference snapshot (§6.6)
rather than copied wholesale.

---

## 6. UI/UX design language (preserve, don't redesign)

The product goal is visual parity with the original Claude Desktop. Every substantial
UI change must be evaluated against the reference. **No glassmorphism, no gratuitous
gradients, no generic AI-app patterns.**

### 6.1 Token system

- **CDS tokens (`--cds-*`)** live in **5 extracted design-system stylesheets**
  (`c3fde7009-BH42YUtA.css`, `ce598b86c-CctVJsaN.css`, `c6a992d55-sXiDGMFQ.css`,
  `shared-styles-Bl9zqrv-.css`, `shared-frame-CegduNQ2.css`) copied by
  `app/scripts/prepare-ui.mjs` from the pinned snapshot
  `../reference/installed-2.42304.0-20261017/ion-dist/assets/v1`.
- App-local CSS custom properties: `app/src/style.css` (1169 lines; 12 locals incl.
  `--app-bg`, `--app-ink`, `--app-muted`, `--app-line`, `--cds-font-code`,
  `--cds-page-bg`, `--df-*`, `--win-caption-width`) + 133 src CSS files with
  ~114 distinct custom props.
- Reuse these tokens before introducing any new color/spacing/radius value.

### 6.2 Theming

`theme: 'light' | 'dark' | 'system'` (`DEFAULT_THEME 'system'` in
`preferences.mjs`) → `nativeTheme.themeSource`; `<html>` carries
`data-theme="claude" data-mode="system"`. Code themes: **26** in
`app/electron/code-theme-codelatalog.mjs`→ see §5 table for the exact file
(`code-theme-catalog.mjs`), defaults `claude-light` / `claude-dark`.

### 6.3 Typography

CDS font stack from the extracted stylesheets; `--cds-font-code` for code.
OpenDyslexic faces (4 woff2, license at `app/public/third-party/fonts.txt`) toggled by
`data-dyslexic-font`.

### 6.4 Iconography

Anthropicons **font glyphs** — `src/generated/icons.json` maps names → codepoints
(371 glyphs), rendered with `String.fromCodePoint` in `src/icons.jsx`.
No icon-font swaps, no Phosphor (`@phosphor-icons/react` is dead weight, §2).

### 6.5 Illustrations & visual assets inventory

| Asset | Path | Purpose | State |
|---|---|---|---|
| session-progress (+dark) | `app/public/images/illustrations/session-progress.svg`, `session-progress-dark.svg` | session progress empty/working state | ✔ copied by prepare-ui |
| session-artifacts (+dark) | `app/public/images/illustrations/session-artifacts.svg`, `session-artifacts-dark.svg` | artifacts empty state | ✔ |
| clawd mascot (laptop) | `app/public/reference/clawd-laptop.json` + `lottie-player.js` (copied by prepare-ui) | Lottie animation | ✔ |
| working-line sprites | `src/generated/working-line/public-assets/*.webp` + `manifest.json` | streaming "working" line animation | ✔ (generated) |
| spark thinking | `src/generated/spark-thinking.json` | thinking indicator | ✔ |
| CDS/ion asset tree | `app/public/assets/v1/…` | fonts, CDS css, misc UI assets | **empty in-repo; generated at build from `reference/`** |

The original's full illustration set is larger than the 4 SVGs above; any missing
empty-state/onboarding art is a documented gap (§5), to be sourced only from the
reference snapshot or properly licensed material — never redrawn ad hoc.

### 6.6 The `reference/` blocker

`reference/` (snapshot `installed-2.42304.0-20261017/ion-dist/assets/v1`) is **absent
from the repo** (verified at repo root and under `new-2.42304.0/`). Consequences as
measured during P0 (2026-11-14):

- `prepare:ui` still **cannot run in-repo** until the snapshot is restored.
- The `prepare:ui` outputs the build needs were recovered on this workstation from
  the packaged `OpenClaude Desktop-win32-x64/resources/app.asar` (byte copies):
  `public/assets/v1` (31 files) + `public/reference` (2 files) = 33 files /
  3,142,452 bytes, gitignored. With those present, `vite build` runs (after the
  Windows separator fix, §1.7) and the app launches from `dist/`.
- **308 app tests fail ENOENT** without it — 291 test-level reads plus 17 files
  that crash at import and never run; 2 more files need the gitignored
  `vendor/deepseek-harness` fixture tree. They are not skipped (only
  `turn-plan-generated.test.mjs` has an existence guard). The r1 claim that
  "tests still run without it" was wrong (P0 measurement 2026-11-14,
  AUDIT.md §5.3).
- `node_modules` is now installed in `app/`, `harness/` and `tools/` from the
  committed lockfiles (harness baseline in §4.8).
- Restoring `reference/` remains the prerequisite for a reproducible in-repo
  `npm run build` and packaging (§8 Phase 6). It is NOT in git (asset size;
  gitignored at `new-2.42304.0/.gitignore`); it must come from the original
  Claude Desktop 2.42304.0 install snapshot (`installed-2.42304.0-20261017`) the
  project was created from.

---

## 7. Integrations

### 7.1 Anthropic/Codex app-server contract (primary)

The app speaks **newline-delimited JSON-RPC (no `jsonrpc` field) over stdio** to
whatever core is resolved (`SPEC.md §1` holds the authoritative method list; the
renderer-facing allowlist is in `main.cjs` ~1226–1293). Streaming deltas arrive as
core→app notifications, projected into state by `codex-app-server`'s
projection/workflow modules. Provider routing, approvals, sandbox-fs/shell live in
`harness/packages/codex-app-server` (47 src files).

### 7.2 OpenCode (implemented — v2 adapter, stages A–D)

**Implemented (2026-11-14):** `harness/packages/opencode-bridge` carries the v2
adapter in four committed stages — `0fa83e0` (A: generation-aware server layer,
OpenCode 1.x/2.x), `a38ae8c` (B: dynamic 2.x model discovery), `7342773` (C: 2.x
turn + SSE stream path with mid-stream interrupt), `c28c5e0` (D: attach-first
server — adopts a registered running service via the `serviceRegistration` hook,
else spawns a private one — plus the 2.x session surface: cursor-paged listing,
create, streaming turn, delete, and agent rows where 2.2.6 carries the executable
key as `id` beside display `name`). All 65 stage tests pass; live E2E evidence:
`poc/opencode/e2e-stage-d.json` (sanitized). Test-isolation rule: unit-test
bridges stub `serviceRegistration = () => null` (20 sites across 16 files) so no
test can adopt the host's real running service. Unmeasured so far: v2 listing
default archived behavior, `/api/mcp` row shape, `/api/config` merge order, v2
steer timing. OpenCode/MiMo remain optional backends alongside the other cores.

**Instruction ownership (2026-12-28):** OpenCode is model-engine-only inside
Agentic Studio. The app uses OpenCode's customization seam to replace its native
agent prompt with the clone-owned prompt and project instructions, while keeping
OpenCode's provider/model engine, Agentic Studio tools, permissions, and explicit
workflow instructions. Standalone terminal OpenCode remains fully native and is
not modified by the app.

**In-app verification (P0, 2026-11-14):** the real app UI, launched from a local
`dist/` with `CODE_DESKTOP_CORE=opencode`, attached to the user's running v2.2.6
service, listed its **8 live models** in the Model menu, selected
`opencode/iceman-free`, streamed an assistant turn (62→125 chars), stopped it
mid-turn (output cut at 103 of the requested 1–300), and deleted the session it
created — session-set hash unchanged (17 sessions). A second run against a
loopback fake 2.2.6 service with a scripted 429 (`retryAfterMs=3600000`) rendered
`OpenCode: Free usage limit reached. — the free-tier rate limit renews in 60 min; it recovers on its own.`
and exercised 16 unique v2 routes with Basic auth. Evidence (gitignored):
`analysis/opencode-ui-2026-11-14T10-08-35-490Z/` and
`analysis/opencode-ratelimit-2026-11-14T10-12-31-744Z/`.

Investigation + PoC report: `OpenCode-Integration.md`. Verified facts that matter for
integration (full detail + PoC run results in that file's appendix):

- Installed: OpenCode **v2.2.6**; official client **`@opencode/client@2.2.7`**
  (verified on npm; service API ≈139 HTTP paths).
- Discovery is **fully dynamic**: `provider.list()` / `model.list()` returned
  43 → **44 models** (11 free) across runs — a new free model (`longcat-2.5-free`)
  appeared between runs with zero code changes. Model refs use
  `{providerID, id}` (e.g. `{providerID: "opencode", id: "deepseek-v4.1-flash-free"}`).
- The **fixed managed port** for `opencode serve --service` is **28894** (held by the
  user's service); the official knob is `opencode service set port <port>`, and an
  explicit `--port N` in the spawn command works for a private instance.
- Client `Service.ensure` spawns `{...process.env, ...options.env}` with inherited
  cwd → private, app-owned service: cwd = app dir (project-local `opencode.jsonc`
  defines the minimal `chat` agent: custom system prompt, deny-all permissions,
  steps cap) + `XDG_STATE_HOME` redirected so the registration file is isolated.
- Isolation guarantees (PoC-hashed before/after): user's `~/.config/opencode/`
  and `~/.local/state/opencode/service.json` untouched; only `openclaude-poc-*`
  sessions created and deleted; user's own service keeps running independently.
- A plain `spawn("opencode")` fails on Windows — use the real exe
  `...\npm\node_modules\@opencode\cli\bin\opencode.exe` (npm shim `opencode.cmd`
  wraps it).
- Normalized event contract (validated against real SSE): `session.created /
  execution.started → stream-start`, `session.text.delta → text-delta`,
  `session.reasoning.delta → thinking-delta` (only for reasoning models),
  `session.usage.updated → usage` (v2.2.6 emits this, not `session.usage.recorded`),
  `session.execution.succeeded → stream-complete`,
  `session.step.failed / execution.failed → stream-error`,
  `session.execution.interrupted → stream-cancelled`. Subscribe yields **raw
  `V2Event` objects** (SDK `EventSubscribeOutput = V2Event`): payload on the event
  itself — `data.sessionID`, `data.delta`, `data.error.{type,message,status}`.

**Validated PoC results (2026-11-13 — full report in `OpenCode-Integration.md` §12):**

- **App-owned private service is the validated isolation model**: `Service.ensure` with
  `command: [EXE, "serve", "--service", "--port", <free>]` (the shared-service managed
  port is fixed at 28894 and collides with the user's own service), `env.XDG_STATE_HOME`
  redirected so the registration file is isolated, child cwd = app-owned config dir
  (minimal `chat` agent in project-local `opencode.jsonc`). User's registration files
  hash-verified unchanged in every run.
- **Discovery is fully dynamic**: `provider.list()` / `model.list()` returned 43 → 44
  models (11 free) across runs, with a new free model appearing between runs and zero
  code changes. Model refs are `{providerID, id}`.
- **SSE subscription must be unfiltered** in v2.2.6 — the `types` filter param silently
  dropped everything; unfiltered subscribe delivers `session.created` /
  `session.deleted` plus `*.updated` config-watch events. Normalize client-side.
- **Free-tier quota is gateway-level**: live 429 `ProviderRequestError`
  `{reason: "rate_limit", retryAfterMs: ~4.4h}` on all `*-free` models. Quota handling
  (surface state, honor retryAfterMs, no blind retry, fallback routes) is a
  first-class integration requirement. Live delta capture awaits quota reset
  (`poc/opencode/poc.mjs` is fully automated incl. cleanup).

**Final live-inference validation (2026-11-13 — full report in `OpenCode-Integration.md` §14):**

- **Route findings**: the working interactive route is `{providerID: "opencode",
  id: "glm-5.3-flash-free", variant: "max"}` via the **session path** (`session.create`
  → `session.prompt`, prompt returns the user message in ~25–35 ms, assistant output
  arrives via SSE). Variant lives **inline in the model ref**
  (`{providerID, id, variant}`; catalog: `low/high/max`). The stateless one-shot
  `generate.text` endpoint 429'd all free models/variants all day (one shared
  countdown); the session path still had allowance at 06:37 UTC — a minimal isolated
  probe recorded a real assistant message (`tokens {input: 17375, output: 3,
  reasoning: 11}, cost: 0`) — and was also exhausted by ~07:30 UTC (daily window,
  re-exhausted partly by the interactive conversation itself).
- **Private-service credential gap (integration-critical)**: a spawned private service
  with isolated `XDG_STATE_HOME` runs **without the gateway credential context** (no
  `auth.json` exists at any standard path; it likely lives in the user service's own
  state/db) and gets `provider.free-limit` 429 even on the validated glm/max session
  route (3 runs of evidence). It also resolves `location` to the user's home dir, not
  the spawn cwd, so the project-local `opencode.jsonc` (`chat` agent) is not picked up.
  Harness consequence: free-model inference requires either adopting the user's
  authenticated service or provisioning its own credential inside the private
  service's state (env key / `opencode auth login`).
- **Event stream is broadcast, not scoped**: the shared service delivers **all**
  sessions' events (all projects, delta text included) to any client holding the
  service password — harness must filter client-side by sessionID.
- **Readiness race**: freshly spawned private service 503s plugin-scoped catalog calls
  (`provider/model/agent.list`) with `Location plugins did not finish activating`
  until location plugins activate; session APIs respond immediately. `poc.mjs` retries
  bounded (20 s).

**Harness seam (now the implementation):** `harness/packages/opencode-bridge/`
speaks to `opencode serve` over loopback HTTP + basic auth + SSE with zero deps and
serves the app's Codex app-server surface; the v2 adapter above is the current
implementation. OpenCode stays one optional backend among nine — never the only
provider.

**Critical-fix pass (2026-11-28, live-verified against service v2.3.2):**

- **Workspace isolation** — no invented default folder and no home fallback. A fresh
  profile starts with `cwd: ""`; a saved-but-invalid folder is kept and reported as
  `workspaceError` (renderer banner) and refused by the bridge. `normalizeCwd()`
  requires an absolute, existing, readable directory and returns its realpath.
  `workspace-paths.cjs` keys every recorded workspace for `main.cjs`: Windows paths
  match case-insensitively (either separator, trailing separator ignored), and a
  `..` segment — or a link before one — is resolved through realpath on both sides
  before a known root is trusted, so a junction/symlink cannot walk outside it.
- **Old sessions** — the source bridge pages by cursor only; OpenCode 2.3.2 rejects
  `?order=asc` with `InvalidCursorError`. Old-session failures came from the stale
  packaged harness, not the source (§9 item 4).
- **Image attachments** — `pathUrl()` uses `pathToFileURL()`; the old
  `'file://' + encodeURI('C:\…')` form produced an invalid URI on Windows and the
  model never received the image.
- **Attached-service agent tools** — `client-mcp.js` hosts the app's MCP server over
  `GET /api/experimental/client-mcp` and scopes it with the deepObject key
  **`location[directory]`** (sending `directory` alone attaches to the service's
  default location, so workspace sessions never see the tools). `thread/read` now
  also calls `ensureClientMcp` for restored sessions. The generated overlay sets
  `tools.browser: false` (OpenCode's own desktop browser namespace is disconnected
  here); the native browser is the Preview pane. Live: the model found
  `tools.code_desktop.navigate`, called it through Code Mode, the app raised the real
  site-permission prompt, and the Preview pane loaded `https://example.com`.

### 7.3 Other integrations

| Integration | Status | Path | Notes |
|---|---|---|---|
| ACP agents (Gemini CLI / Qwen / Kimi / MiniMax) | ✔ via bridge | `harness/packages/acp-bridge` | stdio JSON-RPC |
| ZCode | ✔ via bridge | `harness/packages/zcode-bridge` | wraps `zcode app-server --stdio` |
| OpenCode/MiMo (legacy bridge path) | ✔ via bridge | `harness/packages/opencode-bridge` | loopback HTTP + basic auth + SSE, zero deps |
| DeepSeek dsh runtime | ✔ built-in | `harness/vendor-packages` (67 tarballs) | default `builtin` core |
| Codex (native) | ✔ via ext pack | `app/extensions/codex/manifest.json` | release assets, kind `native` |
| MCP servers | ✔ | `mcp-app:*`, `mcp_tool_call` | sandboxed app surfaces via `mcp-app-sandbox` protocol |
| Ollama / LM Studio | **planned Part 1** | OpenAI-compatible adapter (features.md) | free, local |

---

## 8. Roadmap (dependency-aware phases)

Priority order follows `features.md`. Each phase lists affected modules,
dependencies, risks, and acceptance criteria. Adjust based on verified findings;
don't implement checklist items that add no user value.

### Phase 0 — Repository & reconstruction baseline *(this task)*
- Scope: REVERSE.md (this file), PoC for OpenCode, doc reconciliation.
- Acceptance: REVERSE.md committed; PoC artifacts isolated under `poc/` and
  committed; docs (Difference/features/OpenCode-Integration) updated in the same
  change; no app-code changes.
- **Status: complete** (REVERSE.md committed r1→r2; PoC + adapter evidence under
  `poc/` and `harness/`; docs reconciled).

### Phase 1 — OpenCode service integration
- Modules: `app/electron/core-registry.mjs` (+ `cores/*.mjs` descriptor),
  `harness/packages/opencode-bridge`.
- Work: detect local OpenCode install + version verify; app-owned private service
  (cwd = app data dir, isolated `XDG_STATE_HOME`, explicit free port); connection
  lifecycle (spawn, health, orphan-free shutdown); fallback to user's shared service
  in read-limited mode only if a private instance is impossible.
- Dependencies: none beyond Phase 0. Reuses the verified PoC pattern (`Service.ensure`
  with `command: [EXE, "serve", "--service", "--port", N]`, `env.XDG_STATE_HOME`).
- Risks: port collision (mitigate: free-port probe + retry); service.json growth in
  app data (mitigate: keep registration in app-data subtree); Windows exe path
  resolution (use real exe path from npm global or bundle strategy).
- Acceptance: app can start/stop a private OpenCode service with zero changes to the
  user's global OpenCode state (hash-verified); tests: service lifecycle test +
  isolation test (NEW, in `harness/tests/`).
- **Status: implemented via stages A/D** (`0fa83e0`, `c28c5e0`) — attach-first
  (adopt the registered running service) with private spawn fallback; isolation
  hash-verified in the PoC and again in-app (E2E #1, §7.2). The private-spawn
  lifecycle has not been exercised in-app yet.

### Phase 2 — Dynamic provider & model discovery
- Modules: `opencode-bridge`, core descriptor `model/list` projection.
- Work: `provider.list`/`model.list` → core `model/list` projection (no hardcoding);
  capability/limit/free metadata mapping; refresh on config change.
- Risks: catalog drift (44→45 models) — discovery must be schema-tolerant;
  eligibility/quotas are provider-side (never assume "free" beyond metadata).
- Acceptance: a renamed/added/removed model appears/disappears without app changes
  (test: fixture-driven catalog change test).
- **Status: done — stage B** (`a38ae8c`), 2.x reshape included (`providersFromV2`).

### Phase 3 — Chat & streaming
- Modules: `opencode-bridge` (SSE consumer → core notifications), app unchanged.
- Work: session-based prompt + normalized event projection onto the existing
  `thread/*`/turn notification stream (§7.2 contract map); cancellation per session
  (`session.interrupt`); concurrency isolation; SSE reconnect with resume.
- Dependencies: Phase 1–2.
- Risks: event-shape drift across OpenCode versions (pin compatibility check at
  connect: `server.info().version` must match supported range).
- Acceptance: streaming text renders in the existing transcript; cancelling one
  conversation never touches another (tests: streaming, cancel-isolation, dual-session).
- **Status: done — stage C** (`7342773`); mid-stream interrupt covered by the E2E.

### Phase 4 — UI integration (existing selector/chat only)
- Modules: `model-settings.cjs` UI path, core descriptor lists; **no UI redesign**.
- Work: OpenCode models appear in the existing model picker with their display
  names; free-tier badge from metadata; per-conversation model switch.
- Dependencies: Phase 3. Preserve §6 design rules (reuse `--cds-*` tokens, icons).
- Acceptance: picker + streaming + cancel verified via one `*-ui-test.mjs` Electron
  suite; visual diff against reference screenshots.
- **Status: verified in-app** — model discovery, selection, streaming and
  mid-turn stop were exercised in the real app against the live service (E2E #1,
  §7.2); the rate-limit notice was verified with a scripted 429 (E2E #2). Visual
  diff against reference screenshots is still blocked by `reference/` (§6.6).

### Phase 5 — Reliability & compatibility
- Modules: harness tests, app tests.
- Work: version-compat matrix, SSE failure/recovery tests, duplicate/out-of-order
  event handling, abandoned-stream cleanup, memory checks, bundle-budget guards.
- Acceptance: `npm test` green in `app/` + `harness/`; new suites for every failure
  mode listed in SPEC §14.
- **Status: baselines established and reliability fixes ported** — harness
  847/771/70/6 (§4.8); app 5,963/4,978/908/13/64 across 714 files (62.9 min;
  breakdown in AUDIT.md §5.3). The 7 upstream reliability fixes from
  `claude/dazzling-ritchie-00f3le` are now in `main` (`bcfa34d`…`e5c58e7`, mapping
  in AUDIT.md §3) with their tests. Remaining failures are Windows/platform
  classes (missing `reference/`/`vendor/` inputs, `URL.pathname`, symlinks, ESM
  URL scheme, `listen EACCES`, Seatbelt/POSIX signals, missing agent CLIs),
  tracked as P3 in AUDIT.md §6.

### Phase 6 — Reconstruction improvements
- Modules: per `Difference.md` priorities.
- Work: remaining original-parity gaps (illustrations set, computer-use Win32 driver
  per features.md Part 3, dead-dependency cleanup `@phosphor-icons/react`,
  `reference/` restoration for in-repo builds).
- Acceptance: each gap closed has its SPEC test; visual changes screenshot-diffed
  against the original.
- **Status: partially done** — the Windows `vite.config.js` separator fix
  (`3aa207b`), the 7 upstream reliability ports (`bcfa34d`…`e5c58e7`) and the P2
  provider questions (presets + keyless rows, `8d8f226`) are done. Remaining:
  the Windows packaging fix (`ditto` → native zip step, icon pipeline, AUDIT.md
  §6 P3), a live free-key streaming proof (AUDIT.md §6 P2), and the deeper
  provider work (N1/N9/N10/N11).

**Test requirements across all phases** (SPEC §14): unit + discovery + integration +
streaming + cancellation + multi-conversation + IPC + UI regression + startup +
build/package; both success and failure paths; record actual results.

---

## 9. Code reuse & change management rules

Priority order when adding anything: **(1)** reuse an existing implementation,
**(2)** extend it, **(3)** refactor it, **(4)** only then introduce a new module
(clear architectural reason required). Concretely:

- Search `app/src/` stores + `app/electron/` services + `harness/packages/` before
  writing anything new. If two implementations of one behavior exist, unify.
- Before changing shared modules, enumerate consumers (grep imports); keep interfaces
  backward-compatible; add regression tests; verify affected workflows.
- Never delete "unused-looking" code without reference-checking (e.g. the
  `--ignore` whitelist in `package` script proves some odd-looking files ship).
- The 3 byte-identical `win-process.js` copies are intentional duplication: fix all
  three atomically or extract deliberately (with a test), never edit just one.
- `src/generated/` is regenerate-only (§3); hand-edits need commit-message
  justification per AGENTS.md rule 3.

---

## 10. Known limitations & open risks

1. **`reference/` absent** → `prepare:ui` / `npm run build` cannot run in a fresh
   checkout (§6.6), and **308 app tests fail ENOENT** without it (not skipped:
   291 test-level reads + 17 files that crash at import and never run). Two more
   files need the gitignored `vendor/deepseek-harness` fixture tree. On this
   workstation the `prepare:ui` outputs were recovered from the packaged
   `app.asar`, so `vite build` and the UI E2E suites run; that local repair is
   not a substitute for the snapshot.
2. **npm 11 install-scripts gate**: `npm ci` skips electron's binary download and
   the harness natives unless `allowScripts` approves them (harness approvals are
   recorded in `harness/package.json`; `app/package.json` still needs an entry, or
   a documented post-install step).
3. **Windows `vite build` bug — fixed** in `3aa207b`: `vite.config.js` lines
   25/29 now normalize `path.relative()` results before comparing them with
   POSIX module ids, and `tests/vite-config-separators.test.mjs` guards both
   call sites. `npx vite build` exits 0 on Windows.
4. **Packaged build refreshed 2026-12-01**: `npm run package:win` rebuilt
   `releases/` (unpacked tree, NSIS setup, zip) and the repo-root
   `OpenClaude Desktop-win32-x64/` from this tree. It now includes the v0.4.0
   sync, the windows-beta sync, the OpenCode v2 adapter, and the 2026-11-28 /
   2026-12-01 critical fixes (workspace isolation, cursor paging,
   `pathToFileURL` attachments, client-mcp `location[directory]`). Artifacts are
   unsigned; `package:win:signed` needs a certificate.
5. **`package:win` is Windows-native**: `scripts/package-win.mjs` builds
   `build/icon.ico` from `build/icon.iconset` (present in-repo), packs win32/x64
   with electron-packager, swaps the harness platform packages, compiles the NSIS
   setup and zips with `tar.exe`; there is no macOS `ditto` call. NSIS 3 is
   installed on this machine; no Authenticode certificate is configured, so
   artifacts are unsigned. Output goes to `new-2.42304.0/releases/`; the packaged
   tree at the repo root is a separate copy this script does not touch.
6. **macOS-only computer use** (`native/computer-use/`); Windows packaging skips it.
   Win32 driver is the Part-3 plan (features.md).
7. **No auto-updater** (verified: zero `autoUpdater`/`electron-updater` references
   in `electron/`; Settings ships "Check for updates" copy with nothing behind it).
8. Test-count drift: harness is now **90** npm-test suites (+14 smokes = 105 files);
   SPEC.md §0's 86/101 and 40-generators figures are stale (targeted edits pending).
9. **Upstream divergence**: `ui-next`/`feat/windows` are content-identical to our
   tree (nothing to port); `ui-v3` is upstream's unmerged next-gen UI (3.6556.2);
   `claude/dazzling-ritchie-00f3le`'s **7 reliability fixes** (~870 insertions on
   our side, tests included) are ported to `main` (`bcfa34d`…`e5c58e7`, mapping in
   AUDIT.md §3).
10. OpenCode managed port 28894 is fixed for *shared* services — app-owned instances
   must pass explicit `--port` (§7.2).
11. Packaging requires the platform-specific harness swap (`npm ci --os --cpu`) —
   builds are not trivially cross-platform.
12. Node ≥22.19 enforced at runtime only (no `engines` field) — dev machines on
   older Node fail late.
13. **App-suite Windows test-harness bug**: test helpers build spawned paths with
    `new URL('../electron/agent-tools-server.mjs', import.meta.url).pathname`
    (`/C:/…` on Windows), so `spawn(process.execPath, ['/C:/…'])` starts Node
    against a nonexistent entry and the MCP reply promise never settles — the
    guarded suite reports these as 60/120 s timeouts (`agent-tools-cancel`,
    `agent-tools-host`, `agent-tools-session-scope`, `agent-tools-preview`, …).
    `TOOLS_DIR` built the same way makes `createAgentToolsHost` find no modules.
    The same `/C:/…` value is used as Vite's `root` by 13 test files (173 SSR
    failures), and `.cjs` fixtures are spawned directly (44 `spawn EFTYPE`);
    **232 suite failures in total**. Product code uses `path.join(__dirname, …)`;
    this is test-only. Fix: `fileURLToPath`/`path.resolve`, and run JS fixtures
    through `process.execPath` (AUDIT.md §6 P3 item 9).
14. **Line-ending drift**: `core.autocrlf=true` checks `.cjs`/`.mjs`/`.jsx` out
    with CRLF while source-text assertions match `\n`, so tests that inspect
    `main.cjs` (e.g. `activity.test.mjs`'s stats case,
    `routine-approvals.test.mjs`) fail on Windows but pass on macOS.
    `.gitattributes` `eol=lf` or test-side normalization removes this class
    (AUDIT.md §6 P3 item 10).

---

## 11. Maintenance rules & revision history

**Keeping this file accurate (user-facing contract):** update REVERSE.md whenever a
meaningful change lands in architecture, components, functions, classes, APIs,
interfaces, data flow, dependencies, UI behavior, design tokens, feature status,
integrations, or decisions. For each change record: what changed, why, affected
files, modified interfaces, what was tested, what remains incomplete, and the commit
reference. When code and docs disagree → verify code → correct docs. Keep it
structured and navigable; reference exact paths instead of pasting whole files.

### Revision history

| Rev | Date | Change | Author context |
|---|---|---|---|
| r1 | 2026-11-13 | Initial baseline: full architecture map (§1–§4), feature status (§5), design language (§6), integrations incl. OpenCode PoC findings (§7), roadmap (§8), limitations (§10). Corrections applied: harness test counts 86/101 (not 113); `reference/` absence documented; `@phosphor-icons/react` flagged dead. | Phase 0 of the universal-harness conversion (user-approved task: OpenCode PoC + REVERSE.md) |
| r2 | 2026-11-14 | Audit refresh (full evidence in `AUDIT.md`): OpenCode v2 adapter stages A–D flip planned→implemented (§5, §7.2, §8) with commit refs; counts corrected (harness 90 npm-test suites/105 files, 48 extract generators, 80 ui-test scripts, `main.cjs` 4698); `reference/` blast radius corrected — 164 app test files fail ENOENT without it, not skipped (§6.6); `node_modules` absence documented as the top blocker (§6.6, §10.2); packaged-build staleness, `package:win` `ditto` blocker, no-updater, and upstream divergence incl. 7 unmerged reliability fixes recorded (§10); roadmap statuses updated (§8). | Audit task (user-approved; no app code changed) |
| r3 | 2026-11-14 | P0 measured baselines and Windows findings: harness 847/771/70/6; app **5,963/4,978/908/13/64** across 714 files (62.9 min, exit 1), classes — missing `reference/`/`vendor/` inputs 310, `URL.pathname` test bug 232 (173 Vite + 15 timeouts + 44 `spawn EFTYPE`), symlink `EPERM` + CRLF 100, remaining 278. `reference/` impact corrected to **308 tests** (291 test-level + 17 file-level import crashes) plus 2 vendor-fixture files. Windows `vite.config.js` separator bug diagnosed; a temporary normalized config built a complete `dist/` and the app launched. | P0 completion (user-approved docs update) |
| r4 | 2026-11-14 | P1 complete: Windows Vite worker-graph separator fix (`3aa207b`) with regression test, build exit 0; all 7 `claude/dazzling-ritchie-00f3le` reliability fixes ported to `main` (`bcfa34d`, `da0c92f`, `b44d4ca`, `b5c14dc`, `7d9232f`, `9e5c7b8`, `e5c58e7`), mapping and targeted test evidence in AUDIT.md §3/§6. §1.7, §8 Phase 5/6 and §10 items 3/9 updated. | P1 completion (user-approved task) |
| r5 | 2026-11-14 | P2 provider layer (`8d8f226`): Groq/Cerebras/Mistral presets and keyless Ollama/LM Studio rows; `isLocalEndpoint` unified as the loopback rule; `providerOverlayRow` takes the key map and emits an inert auth header instead of `apiKeyEnv` for a keyless route; `provider-save`/probes enforce the key rule server-side; renderer copy and zh-CN strings updated. GitHub Models documented as retired (2026-07-30), not added. §4.8 targeted evidence, §5 local-model/free-tier rows, §8 Phase 6 and AUDIT.md §6 P2 updated. Live free-key streaming proof still pending. | P2 implementation (user-approved task) |
| r6 | 2026-12-01 | Agentic Studio rebrand (uncommitted): visible name, icon, window titles, Codex provider label and extension description changed; installer file name, markers, shortcuts and Add/Remove Programs identity now Agentic Studio; `agentic-studio://` added beside `claude://`; data folder pinned to the pre-rename `%APPDATA%\OpenClaude Desktop` via `DATA_DIR_NAME` so sessions and the uninstaller keep working. §1 startup, §5 deviation note and top-level docs updated. Tests: focused brand/installer/protocol/deep-link 20/20; `npm run build` exit 0. Remaining: packaged artifacts and signing not rebuilt. | Rebrand task (user-approved; no commit) |

*Next revision triggers (expected):* environment bring-up (`npm install`,
`reference/` restoration) → §6.6/§10.1–2 resolved and real app-suite baselines
recorded; P2 live free-key proof → the §5 free-tier row notes verified streaming;
provider-layer N1/N9–N11 work → shared registry/fallback/pricing recorded;
computer-use Win32 driver → §5/§10.5.
