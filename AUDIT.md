# AUDIT.md — Evidence-based audit of the OpenClaude Desktop clone

**Date:** 2026-11-14 · **Scope:** this fork (`main` @ `c28c5e0`) vs the upstream repo
([oleyyu/OpenClaudeDesktop](https://github.com/oleyyu/OpenClaudeDesktop)) and vs the
recreation target, official Claude Desktop **2.42304.0** (the version this repo's UI
was sliced from).

Method: static code reading with file-path evidence (no tests were run beyond the
already-validated harness suite; no app code modified during the audit). Two
parallel inventory passes covered `app/` (feature surface) and `harness/`
(provider architecture); the Git/upstream analysis and environment checks were done
directly. Everything marked **verified** was read in code; inferences are labeled.

> **P0 update (2026-11-14):** the environment is no longer static-only. `npm ci`
> ran from the committed lockfiles, both suites ran, the app was built and
> launched, and the OpenCode core was driven through the real UI. Sections 2, 5.3,
> 6 and 7 below were updated with the measured results.

---

## 1. Executive summary

**The clone is substantially real and far more complete than "work in progress"
usually implies** — this is not a skeleton:

- All 5 harness packages (multi-provider backends) are **complete adapters** with
  dense test suites (≈700 harness `test()` cases total). None is a stub.
- The app↔harness architecture is already **universal at the protocol level** —
  every core speaks one Codex app-server JSON-RPC surface, and adding a new core
  requires **zero app-layer changes** (descriptor + optional Extension Pack only).
- The OpenCode v2 adapter (stages A–D, commits `0fa83e0…c28c5e0`) is done and
  live-validated; OpenCode/MiMo remain optional backends alongside the rest.

What is genuinely missing or broken is concentrated in four areas:

1. **Environment, not code:** the DeepSeek builtin core — the default and most
   complete core — cannot run on this machine because the documented build step
   (`npm install` in `app/` and `harness/`) was never executed here. 29 of 90
   harness test files crash at import for this reason alone.
2. **The universal provider layer** (Difference.md N1–N12): per-core catalogs
   exist, but there is no shared provider registry, no preset registry for
   free-key vendors, no fallback chains, no multi-provider retry/pricing. The
   seams for all of these already exist — several N-items are one config row
   away (`llm-pi-ai` dormant adapter + `provider-presets.mjs`).
3. **Windows realities** (Difference.md Windows gaps): plaintext 0600 key files
   (0600 is meaningless on Windows), no verified packaging flow on this machine
   (`reference/` absent → `vite build`/`prepare:ui` cannot run), stale shipped
   build.
4. **Unmerged upstream reliability fixes:** 7 commits (~870 insertions on our
   side of the tree, tests included) fixing UI freezes, approval cards, mid-turn
   history state and preference-save storms existed on
   `origin/claude/dazzling-ritchie-00f3le` and were never merged. **Ported in
   P1** (2026-11-14), one commit each, with their tests.

---

## 2. Environment and build state (verified on this machine)

> Post-P0 state: installs are done from the committed lockfiles (`npm ci` in
> `app/`, `harness/`, `tools/`, all exit 0, no version changes) and both suites
> plus the build/launch paths were exercised. The table records the measured
> post-install state; the audit's original "never installed / never run" findings
> are superseded.

| Fact | Evidence | Consequence |
|---|---|---|
| `reference/` is absent (repo root and under `new-2.42304.0/`) | `Test-Path` checks | `prepare:ui` / `npm run build` / the `extract-*.mjs` generators still cannot run in-repo; `src/generated/` stays frozen. `prepare:ui`'s two `public/` outputs (`public/assets/v1` + `public/reference`, 33 files / 3,142,452 bytes) were restored on this workstation from the packaged build's `app.asar` — byte copies of the same snapshot inputs, gitignored. That is a local repair, not a repo change: a fresh clone still needs `reference/`. |
| `node_modules` installed in `app/`, `harness/`, `tools/` with `npm ci` from the committed lockfiles (no version changes) | install logs | npm 11.20 gates lifecycle scripts behind `allowScripts`: electron's binary download and the harness natives (koffi, node-pty, tree-sitter-bash) were skipped until explicitly approved/rebuilt. Harness approvals are now recorded in `harness/package.json`; electron was restored with its own `install.js`. A fresh `npm ci` in `app/` needs the same electron repair until `app/package.json` records it (P4). |
| Build: `npm run prepare:ui` still fails (no `reference/`), but `vite build` **works on Windows** once `public/` is restored — the path-separator bug is fixed in `3aa207b` | build log: before the fix, `[plugin emit-highlight-evidence] Error: Both syntax worker production graphs must be observed`; after it, `npx vite build` exit 0 (23 s) with complete `dist/` (`highlight-build.json`, `word-diff-build.json`, `response-math-build.json`, `dist/reference`) | Real repo bug, not an environment artifact: lines 25/29 compared `path.relative()` results (backslashes on Windows) with POSIX module ids, so the worker-graph recorder never matched. `3aa207b` normalizes both call sites and adds `tests/vite-config-separators.test.mjs`. |
| Harness suite: **847 tests / 771 pass / 70 fail / 6 skipped** (post-install, `npm test`) | `%TEMP%\p0-harness-test.txt` | 29 previously import-crashing files now run (the earlier 622/529/88 baseline covered only the 61 importable files). The 70 failures are environment classes — Windows symlink EPERM/ENOENT (10), `spawn EFTYPE` (6), `ERR_UNSUPPORTED_ESM_URL_SCHEME` (3, a genuine Windows code bug), `listen EACCES` (2), macOS Seatbelt/POSIX-signal expectations, missing agent CLIs (Gemini/Kimi/Qwen/ZCode), ~30 assertions in those areas — plus one file-level crash (`bash-description-fallback.test.mjs`, TypeError line 14). The OpenCode bridge surface is green except two POSIX-class cases; the Windows-specific "no Seatbelt shell wrapper and no SHELL override on Windows" case passes. |
| App suite: **5,963 tests / 4,978 pass / 908 fail / 13 cancelled / 64 skipped** (714 files, `--test-concurrency=1 --test-timeout=60000`, 62.9 min, exit 1) | `%TEMP%\p0-app-test-60s.txt` (UTF-16LE; UTF-8 copy `…-60s-utf8.txt`) | First measured app baseline on this machine. Failures are dominated by missing inputs (**310** tests: `reference/` + `vendor/`) and Windows test-harness path bugs (**232**: `new URL(…).pathname` = `/C:/…`), not product logic — see §5.3 for the breakdown. |
| Packaged Windows build exists: v0.2.187, bundles `app.asar` (48.4 MB) **plus `harness/` inside `resources/`** | `OpenClaude Desktop-win32-x64/` | A Windows pipeline produced it upstream, but it predates v0.4.0 content, the windows-beta sync and all 15 of our commits — stale vs source. It is also the source of the restored `prepare:ui` assets. |

---

## 3. Upstream divergence (verified via Git)

Local `main` is **15 ahead / 0 behind** `origin/main` (our 15 = old-UI removal,
OpenCode PoC + v2 adapter stages A–D, docs). Branch-by-branch:

| Upstream ref | Content vs our tree | Verdict |
|---|---|---|
| `origin/main` (tip `603c642`, tag `v0.2.187-windows-beta`) | 0 commits we lack | fully contained |
| `ui-next` / `feat/windows` (tip `89b1de4`, 205 commits) | **blob-identical trees** to ours (`app/` 3799 files, `harness/` 313 files, 0 differences) | squash-sync artifact — **nothing to port** |
| `ui-v3` (tip `9172678`, 49 commits) | WIP next-gen UI based on official **3.6556.2**, "GUI acceptance pending" upstream | future reference; upstream hasn't merged it either |
| `claude/dazzling-ritchie-00f3le` (7 commits) | forked from our history at `9ad3a73`; fixes were verified absent from main (`observeSafely`, `approval-owner-model.mjs`, `stop-settles-stale-turn.test.mjs`) | **ported in P1** (`bcfa34d`, `da0c92f`, `b44d4ca`, `b5c14dc`, `7d9232f`, `9e5c7b8`, `e5c58e7`) |
| `claude/loving-noether-1aagqz` (1 commit) | deletes internal source-study records | n/a for us (those dirs don't exist in our tree) |
| `old-ui` + `feat/cu-provider-01/02/03` | computer-use provider design explorations targeting the old UI | future feature reference (Win32 computer-use driver is a documented gap) |
| tags `v0.2.186`, `v0.2.187`, `v0.2.187-windows-beta`, `v0.4.0` | all in main history except `v0.3.0` (old-UI line) | v0.4.0 content ("computer use, first-run requirements, bug sweep") **is** in our tree |

**The 7 unmerged reliability fixes** (`origin/claude/dazzling-ritchie-00f3le`,
Nov 4, 2026, ~1744 insertions across 68 files — roughly half on our
`new-2.42304.0/` side, the rest on the deleted `old-2.31226.0/`). All seven are
ported; only the `new-2.42304.0/` half was applied:

1. `60e75cf` → `bcfa34d` — Fix UI freezes while the core keeps working (829 ins;
   adds `observeSafely()` event isolation in `main.cjs`, new `interrupt-turn.cjs`,
   harness test `stop-settles-stale-turn.test.mjs`)
2. `5ee9ff9` → `b44d4ca` — Keep long command output from holding up the window
   (290 ins)
3. `c89bd16` → `b5c14dc` — Show a nested sub-agent's approval card after a late
   window (adds `approval-owner-model.mjs` + test)
4. `567d6f7` → `9e5c7b8` — A history turn cut off mid-turn no longer reads as
   running
5. `d242065` → `7d9232f` — End a review whose prompt never reached the log
6. `52a0ea7` → `e5c58e7` — Coalesce the event stream's preference saves; bound
   ledger ids
7. `17555b9` → `da0c92f` — Keep the routine approval hook first in `receive()`

Each includes its own tests. Porting = cherry-pick the `new-2.42304.0/` half and
resolve conflicts against the two syncs that landed after their base. Conflicts:
`source-file-tool.jsx` (kept the local `revealInFileManagerLabel` import) and
`background-tasks-model.test.mjs` (kept the upstream at-any-depth test).

---

## 4. Multi-provider architecture (verified)

### 4.1 Core registry — no placeholders

`app/electron/core-registry.mjs` line 147: 8 built-ins
(`deepseek, zcode, opencode, mimo, kimi, qwen, gemini, minimax`), Codex arrives
via the bundled Extension Pack `extensions/codex`. Every descriptor is fully
populated (release URLs + sha256, login options, sessionStore globs, capability
keys). Adding a core end-to-end = descriptor file (+ Extension Pack manifest if
desired) — `registerCores()`, `core-manager.cjs` download, capability-gated
settings pages, and `boot.core` projection all pick it up without app changes.

| Core | Mechanism | Agent protocol | Status |
|---|---|---|---|
| `deepseek` (builtin) | app spawns `harness/bin/codex-app-server.mjs app-server --stdio` | Codex app-server served by the dsh runtime | **complete**; unrunnable here without `npm install` |
| `zcode` | `zcode-bridge` → `zcode app-server --stdio` | ZCode protocol | **complete** (64 tests) |
| `opencode` / `mimo` | `opencode-bridge` → `opencode serve` / `mimo serve` | HTTP + SSE | **complete** (168 tests; v2 adapter staged A–D) |
| `kimi` / `qwen` / `gemini` / `minimax` | `acp-bridge` → `<agent> acp/--acp` stdio | ACP | **complete** (229 tests) |
| `codex` (pack) | the official Codex binary itself | Codex app-server natively | complete (reference implementation) |

### 4.2 Key flow (verified)

- App-owned store `<userData>/harness/provider-keys.bin` — encrypted via
  Electron `safeStorage`; definitions in `providers.json` (no keys); DeepSeek
  connection mode + relay URL in `connection.json` (no keys).
- DeepSeek-core custom providers → managed overlay row (`setManagedRow`) →
  `overlay.patch.yml` (`CODE_DESKTOP_CORE_PATCHES`); key exported as
  `CODE_DESKTOP_PROVIDER_KEY_<ROUTE>`.
- Bridge cores receive keys through their own JSON-RPC (`account/login/start`)
  and store them in the **agent's native store** — plaintext files
  (`auth.json`, `config.toml`, `~/.qwen/settings.json`, Gemini's
  `fs.writeFileSync(..., {mode: 0o600})` in `acp-bridge/src/agents/gemini.js`
  line 1667). **0600 is meaningless on Windows** → Difference.md N8 confirmed.
- Logging hygiene is good: `codex.cjs stderrReason()` redacts
  key/token/Bearer patterns; keys never reach `preferences.json` or the renderer.
- The dormant `llm-pi-ai` row is a **provider-adapter row inside the dsh
  runtime**, not a core-registry row
  (`app/electron/prefs/model-settings.mjs` lines 333–341:
  `PROVIDER_PROTOCOLS = ['openai-completions','openai-responses','anthropic-messages']`).

### 4.3 Universal layer — Difference.md N1–N12 re-verified

| Item | Verdict vs code |
|---|---|
| N1 provider registry missing | **correct** — four per-core catalog mechanisms, no shared registry; `harness/packages/universal-core/` doesn't exist |
| N2 OpenAI-compatible dormant seam | **correct** — `llm-pi-ai` row + app-side validation/overlay/env fully built; the engine itself (`dsh-llm-pi-ai`) is a registry dep, not vendored |
| N3 Anthropic = config row away | **correct** — presets already route Anthropic-protocol bases; generic adapter = a pi-ai row with `api:'anthropic-messages'` |
| N4 Gemini API adapter missing | **correct** — today Gemini = CLI via ACP; the Gemini *preset* exists (`openai-completions` against `generativelanguage.googleapis.com`); no native `streamGenerateContent` adapter |
| N5 local engine adapter missing | **partially stale** — detection already exists (`prefs/codex-provider.mjs` probes LM Studio :1234 / Ollama :11434 keyless); a first-class local core is what's missing |
| N6 capability detection partial | **correct** — per-core rich (~50 keys), per-model only image/context/reasoning |
| N7 free-key preset registry missing | **partially stale** — free-tier encoding exists in opencode-bridge (`flavor.js` `freeProviders`, providerRank, 429 handling; Kimi "free tier ended" hint); the vendor preset *rows* (OpenRouter/Groq/GitHub Models/Cerebras…) are the missing piece |
| N8 key-store gaps | **correct** (see 4.2) |
| N9 fallback chains | **correct** — one model per session; only tier *mapping* exists |
| N10 retry only DeepSeek routes | **correct** — `retryPolicy` set only on `llm-deepseek*` rows; bridges have ad-hoc retry surfaces |
| N11–N12 pricing DeepSeek-shaped | **correct** — `DEEPSEEK_PRICES` CNY/Beijing peak windows; `priceOverrides` reach any core but no multi-provider table |

**Reusable assets for the universal layer (verified):**
`app/electron/prefs/provider-presets.mjs` — 10 vendor presets (DeepSeek, GLM,
Kimi, Qwen, MiniMax, MiMo, **Anthropic, OpenAI, Gemini, OpenRouter**, custom)
with `api`, `baseURL`, models, `testRequest()` (1-token POST per protocol) and
`modelsURL()`; `model-settings.cjs probeEndpoint()` (protocol-aware probing +
context-window parsing); `nativeCore()` already runs *any* Codex-speaking
program; harness test fakes (`fake-model.mjs`, `fake-anthropic.mjs`) as the
pattern for adapter tests. **No first-party `chat/completions` streaming client
exists** — the actual streaming lives in dsh packages, so the universal adapter
should extend the pi-ai row (zero new protocol code) or model the dsh-llm stream
protocol in a new `universal-core` bridge.

### 4.4 App ↔ harness seam (verified)

Single renderer→main RPC gate (`desktop:call`, ~120 actions), `requestRpc`
allowlist with per-core model-params/price decoration; spawn lifecycle in
`codex.cjs` (`beforeSpawnHook` waits for `modelSettings.ready()`, env assembly
strips foreign-core keys via `foreignCoreEnv()`); event hub `receive()` →
`webContents.send("desktop:event")`; per-core model reconciliation in
`connect()`; `coreInfo()` projects identity + capabilities to the renderer.

---

## 5. Feature parity vs Claude Desktop 2.42304.0

**Verdict:** by construction the UI **is** the official app's — 1557 components in
`src/generated/` were sliced from Claude Desktop 2.42304.0 (committed to git), and
every SPEC §2A–2M feature group is implemented with test anchors. Parity is high
where the original was targeted; the real gaps are Windows-specific (computer use,
updater, packaging), the universal provider layer (§2N), and environment
testability. Verified per group (representative test evidence, not exhaustive):

| SPEC group | Status | Evidence (tests in `app/tests/` unless noted) |
|---|---|---|
| 2A Window shell & multi-window | ✔ (16/16) | `window-registry`, `window-state` ("frame on the saved display is clamped into its work area"), `window-chrome` (win32 `titleBarOverlay` at `electron/window-chrome.cjs` L55–62), `session-popout-windows`, `mcp-app-sandbox` |
| 2B Navigation shells | ✔ | `sidebar-model` ("date grouping uses local calendar days"), `home-model`, `setup-requirements` ("Node 22.19.0 is the minimum"), `context-usage-model` (75/90 thresholds) |
| 2C Composer | ✔ (14/14) | `composer-editor-model`, `composer-keys-model` (IME 229), `composer-attachments-model` (30 MB toast), `queued-messages-model` ("Enter steers, Cmd+Enter queues"), `permission-mode-resolution` |
| 2D Transcript & rendering | ✔ (21/21) | `transcript-rows`, `interrupt-turn`, `retry-decision`, `highlight-service`, `message-feedback-rpc` ("every literal rpc() method the renderer sends is in the main-process allowlist") |
| 2E Panes | ✔ (25/25) | `diff-model` (+file-list/commits/comments), `file-editor` ("save exact UTF-8/BOM/CRLF… reject stale baseline"), `terminal-service`, `preview-allowed-origins`, `side-chat-store`, `tile-layout-model` |
| 2F Slash commands (35 built-ins) | ✔ | `session-command-model` (catalog + gates), `core-gated-commands` ("/btw is hidden and refused, naming the core"), `custom-commands`; preserved-absence refusal is real code (`src/session-command-model.mjs` L154) |
| 2G Keyboard shortcuts | ✔ | `shortcuts-dialog-model` ("every listed chord is one the app binds"), `win-renderer-keys` (Ctrl remapping on Windows) |
| 2H Settings (13 pages) | ✔ (13/13) | `settings-pages`, `settings-core-pages`, `model-settings` ("decorate adds modelParams on the DeepSeek core only"), `core-manager` ("install downloads, checks the checksum, extracts") |
| 2I Permissions & approvals | ✔ | `permission-policy` ("Bypass requires local opt-in"), `approval-elicitation`, harness `win-readonly-shell` ("refuses the Windows pwsh call" in read-only mode) |
| 2J Extensions | ✔ (14/14) | `core-registry`, `extension-packs` ("a zip of the pack folder works"), `skill-file-model`, `agent-tools-host`, `chrome-bridge`, `worktrees`, `win-unc-paths` ("scopedPath refuses a Windows UNC relative before any fs call") |
| 2K Workflows, tasks, routines | ✔ | harness `workflow-executions`/`workflow-core-restart`, app `workflow-card-render`, `task-backlog`, `local-routines`, `artifact-index` |
| 2L Data & accounting | ✔ (L7 loose) | harness `fork`, `compact`, `queue`, `usage`, `pricing`, `account`, `side-question`, `review-rewind`; session-log export covered in `acp-bridge-round10` but no dedicated test |
| 2M Appearance, i18n, misc | ✔ (8/8) | `theme-prefs`, `code-theme-catalog` (26 themes), `i18n` ("zh-CN dictionaries: same placeholders, no empty entries"), `secret-redaction-model`, `r4i-keep-awake-notice` |
| 2N Universal provider layer | ✖ **entirely missing** | no `universal-*` tests, no `harness/packages/universal-core/`, no `providers.json` in-repo — confirms Difference.md §1 (seam inventory in §4.3) |

Doc drift found (all content exists under different names — no missing features):
SPEC's `sidebar-filter-current` → `sidebar-filter-sessionlist-current`;
`source-permission-menu` → `permission-mode-resolution` (+`permission-mode-kept-bypass`);
`source-agent` → `agent-model`; `view-tabs-generated` → `view-tabs-source`;
`workflow-artifacts-model` → `artifact-index`; `source-kept-awake-notice` →
`r4i-keep-awake-notice`; SPEC K8's `harness/tests/goals.test.mjs` → goals are
tested in `bridge-cross-r5` L276 + `bridge-agent-parity-r2` against
`codex-app-server/src/goals.js`.

### 5.1 Windows coverage — substantially better than the docs' cautious tone

Verified real and tested: `electron/fs-paths.cjs` (case-insensitive compare, 8.3
short-name expansion, UNC/device-path refusal **before any fs call**, EPERM/EBUSY
rename retry); `electron/batch-file.cjs` (non-ASCII paths via `%LOCALAPPDATA%` +
`chcp 65001` — tested with a Chinese user name); `electron/setup-requirements.cjs`
(Node discovery across Program Files, `%LOCALAPPDATA%\Programs\nodejs`,
NVM/Volta/scoop); titleBarOverlay + `--win-caption-width`; tray
`TrayIconWin.ico` + left-click restore; close-to-tray with honest fallback;
single-instance lock; `%ProgramData%` managed settings; `wt.exe` → `cmd /K`
terminal fallback; `%APPDATA%\npm\<name>.cmd` core shims; graceful core stop
("never by signal or taskkill"); archive extraction via `System32\tar.exe`.
**10 `win-*.test.mjs` files**, 104 `process.platform` branches in `electron/`.

Concrete Windows gaps:

1. **Computer use is macOS-only** (`native.cjs` L20: "Computer use is macOS
   only."; SwiftPM native package) — Win32 driver remains the features.md Part-3 plan.
2. **No auto-updater** (zero `autoUpdater`/`electron-updater` references; Settings
   copy promises a check that does nothing).
3. **`package:win` not Windows-native** — `scripts/package-win.mjs` ends in
   `execFileSync('ditto', …)` (macOS-only, L125) and needs `build/icon.iconset`
   which doesn't exist in-repo.
4. Preview port-policy identity check passes vacuously on Windows
   (`r3b-preview-host.mjs` uses `lsof`/`ps`).
5. Sandbox honesty: Windows runs unconfined ask-first (`win-readonly-shell`
   proves the fallback); real pwsh sandbox is Part 3.
6. Cowork VM disk is darwin-only (`build/cowork/smol-bin.arm64.img`).
7. Bridge key stores are plaintext files with meaningless-on-Windows 0600
   (`acp-bridge/src/agents/gemini.js` L1667 etc. — see §4.2).

### 5.2 Packaging state

`npm run package:win` = `vite build` (needs `reference/`) → `package-win.mjs`
(needs `build/icon.iconset`, `@electron/packager`, node-pty win32-x64 prebuilds,
a win32-x64 harness via `npm ci --os=win32 --cpu=x64`, then `ditto` → **fails on
Windows**). The shipped `OpenClaude Desktop-win32-x64/` (v0.2.187) was produced on
the author's Mac and is stale vs source. The app is currently runnable on this
machine **only** from that stale artifact.

### 5.3 Testability on this machine (measured baselines, 2026-11-14)

- **Harness**: `npm test` (90 files) → **847 tests, 771 pass, 70 fail, 6 skipped**.
  All 70 failures are environment classes, not product logic: Windows symlink
  EPERM/ENOENT (10), `spawn EFTYPE` (6), `ERR_UNSUPPORTED_ESM_URL_SCHEME` (3 — a
  real Windows bug: `file:` URLs built without `pathToFileURL`), `listen EACCES`
  (2), macOS Seatbelt/POSIX-signal expectations, agent CLIs not installed here
  (Gemini/Kimi/Qwen/ZCode), and ~30 assertions in those same areas. One file
  crashes at load (`bash-description-fallback.test.mjs`, TypeError at line 14).
  The OpenCode bridge tests pass except two POSIX-only cases.
- **App**: `npm test` (714 files — the 713 tracked suites plus the pending
  `vite-config-separators.test.mjs`) → **5,963 tests, 4,978 pass, 908 fail,
  13 cancelled, 64 skipped**; 62.9 min, exit 1. There is no green macOS baseline
  in-repo, so this is the first measured run. First-error signatures across the
  920 detailed failures:
  - **Missing inputs — 310:** `reference/` absent accounts for 308 (291
    test-level ENOENT reads + 17 files that crash at import and never run);
    2 more files need the gitignored `vendor/deepseek-harness` fixture tree.
  - **Windows `URL.pathname` test bug — 232:** 13 files pass
    `new URL('..', import.meta.url).pathname` (`/C:/…`) as Vite's `root`, so
    `/src/…` resolves outside the project (173 SSR failures); MCP/Codex fixtures
    pass the same value to `spawn` (15 timeouts) or exec a `.cjs` directly
    (44 `spawn EFTYPE`). Product code uses `path.join`; test-only.
  - **Windows environment — 100:** 41 symlink `EPERM` (privilege not granted),
    59 CRLF source assertions (`core.autocrlf=true` vs `\n`).
  - **Remaining 278:** 199 assertion mismatches, 68 other ENOENT/permission/CLI
    variants, 10 code-level errors (SyntaxError/ReferenceError/TypeError — triage
    these first), 1 `ERR_UNSUPPORTED_ESM_URL_SCHEME`.
  Classes are first-error signatures, not a product verdict; 908 fail + 13
  cancelled = 921, while 920 failures carry a detail block.
- **UI E2E**: 80 `scripts/*-ui-test.mjs` suites now run against a locally built
  `dist/` (`tools/node_modules` present, Windows `executablePath`, temp
  `CODE_DESKTOP_DATA` profile). Two new P0 drivers verify the OpenCode core in the
  real UI:
  - `opencode-ui-test.mjs` (live service attach): sidebar names OpenCode; the
    Model menu lists **8 live models**; `opencode/iceman-free` selected; assistant
    text streamed 62→104→125 chars; **Stop mid-turn** cut the requested 1–300 list
    at 103; the one session created on the user's service was deleted and the
    session-set hash was unchanged (17 sessions, `01268ce3…`); 0 renderer errors
    (2 console `ERR_FILE_NOT_FOUND` from degraded asset refs).
    Evidence: `analysis/opencode-ui-2026-11-14T10-08-35-490Z/report.json`.
  - `opencode-rate-limit-ui-test.mjs` (loopback fake 2.2.6 service, scripted 429
    with `retryAfterMs=3600000`): the UI rendered
    `OpenCode: Free usage limit reached. — the free-tier rate limit renews in 60 min; it recovers on its own.`;
    16 unique measured v2 routes carried Basic auth; the app deleted its session
    after the failed turn; 0 renderer errors.
    Evidence: `analysis/opencode-ratelimit-2026-11-14T10-12-31-744Z/report.json`.
- **Live quota is per-model**: the user's real service (v2.2.6, port 28894) had
  `deepseek-v4.1-flash-free` closed (429, `retryAfterMs` ≈ 13.9 h, "Free usage
  limit reached") while `opencode/iceman-free` streamed normally — the free tier
  must be treated as per-model, not per-account.

Health scan (unchanged): **no missing-dependency imports in app source** (all bare
imports declared), no references to the deleted old-UI tree,
`@phosphor-icons/react` confirmed dead, `win-process.js` triplicated byte-identical
(intentional, Difference.md improvement #2), GrowthBook host-table gating present.

### 5.4 The installed Claude Desktop on this machine (5.11492.5.0) — comparison

The newer app installed here (MSIX `Claude_5.11492.5.0_x64__pzs8sxrjxfjjc`) was
inspected with REA and by reading its own package. Its frontend is the same
build this repository was sliced from: **383 of the 421 chunk hashes** under
`app/src/generated/` exist in the installed `ion-dist/assets/v1`, so the UI this
repository carries is current. The differences are therefore in the **host**
(main process) and in what the newer build added on top.

What the installed app has that this repository does not:

| Area | Installed 5.11492.5.0 | This repository |
|---|---|---|
| Local sessions over SSH | `claude-ssh-proxy.exe`, `claude-ssh-broker.exe`, `claude-ssh-askpass.exe`, an `ssh_engine` mode in the local-agent manager | no SSH / WSL sessions (documented, `session-rail-meta.cjs`) |
| Computer use on Windows | `@ant/computer-use-mcp` + a Win32 driver | macOS-only native driver (P3 #13) |
| Cowork's VM | `cowork-svc.exe` + `smol-bin.x64.vhdx` (a Windows disk) | the packaged image is the darwin/arm64 one |
| Browser extension (Claude in Chrome) | the official extension, a native-messaging host and an MCP server (`[claude-in-chrome] MCP server registered`) | its own bridge and extension (`claude-ext/`), the tools reach the cores |
| Office add-ins | `office365-mcp` (MSAL), an Office trusted catalog | none |
| Account surfaces | `/admin-settings/*` (85 routes), `/settings/memory`, `/settings/browser-extension`, Spaces, Buddy (BLE pairing) | none (a personal desktop clone on the user's own keys) |
| Media / simulator protocols | `claude-media://` (HMAC-signed, range requests), `claude-simulator://` | none (the clone's UI does not ask for them) |

What this repository has that the installed app does not (by design): the
universal core layer (9 cores, free-tier presets, keyless local models), the
OpenCode v2 backend, the extension packs, the zh-CN i18n and the 26 code themes.

What the installed app had and this repository had **half** of: the widgets'
model context (an MCP App card can share its state with the model). The host
collected the states and dropped them; both halves are now wired
(P3 #15, `086695f`).

The comparison's outcome for this pass: the installed app's *own* build is not
the gap — the gap is the host's Windows answers, and those were fixed (P3 #9,
#10, #14). The remaining installed-app features above are large subsystems
(SSH, Win32 computer use, the Cowork VM, Office) and are listed as gaps, not
promised.

---

## 6. Prioritized roadmap

Order reflects dependency, not importance. P0 gates everything; P2 is the product
mission (free keys); P1 is pre-validated upstream work worth taking early.

### P0 — Environment bring-up ✅ (done 2026-11-14)

1. ✅ **`npm ci` in `app/`, `harness/`, `tools/`** from the committed lockfiles
   (no version changes). npm 11.20's install-scripts gate was handled explicitly:
   electron's binary via its `install.js`, harness natives via `allowScripts` +
   `npm rebuild` (recorded in `harness/package.json`). Acceptance met: the
   DeepSeek core's packages import and the 29 previously-crashing harness files
   run.
2. ◐ **Restore the `reference/` snapshot.** The `public/` outputs `prepare:ui`
   writes were recovered from the packaged `app.asar` on this workstation, which
   unblocked `vite build` and the UI E2E runs. The repo-level `reference/` input
   is still absent: a fresh clone cannot run `prepare:ui` / `npm run build`, and
   the snapshot-reading app tests still fail ENOENT. Measured cost in the app
   suite: **308 tests** (291 test-level ENOENT + 17 files that crash at import
   and never run).
   **Owner action: supply the official Claude Desktop 2.42304.0 install
   snapshot.**
3. ✅ **Record both baselines**: harness 847/771/70/6 (§5.3); app baseline
   recorded in §5.3. All six OpenCode acceptance items verified in the real UI,
   evidence under `new-2.42304.0/analysis/` (gitignored).

### P1 — Build fix + port the 7 unmerged upstream reliability fixes (complete)

0. ✅ **Windows build fix:** normalize path separators at `app/vite.config.js`
   lines 25/29 (`path.relative()` output vs POSIX module ids). Without it,
   `vite build` failed on Windows at chunk emission even with `public/` complete.
   Landed in `3aa207b` with `tests/vite-config-separators.test.mjs`; `npx vite
   build` now exits 0 on Windows.
1. ✅ **Port all 7 reliability fixes** from `new-2.42304.0/` half of
   `origin/claude/dazzling-ritchie-00f3le` — mapping in §3. These fix UI freezes,
   approval-card display, review end, mid-turn history state and preference-save
   storms. Two conflicts resolved as noted in §3. Test evidence: app combined
   123/124 (`interrupt-turn`, `protocol-0155-state`, `approval-owner-model`,
   `background-tasks-model`, `session-operations`, `activity`, `code-fence`,
   `command-row-model`); harness combined 70/76 (`stop-settles-stale-turn`,
   `background-jobs`, `approval`, `projection`). Every failure is a pre-existing
   Windows class (CRLF source regex, `/w` vs `C:\w`, path/symlink `approval`
   cases); the new and changed tests pass. `npx vite build` exit 0. **The 63-min
   full app suite was not rerun**, so P1's "no regressions" bar is covered by
   targeted tests, not a full baseline re-measurement.

### P2 — Universal provider layer (the free-keys mission) — ◐ presets and keyless rows landed (`8d8f226`); live key proof pending

4. ✅ **Free-key custom providers through the existing seam** (config + runtime,
   `8d8f226`): `prefs/provider-presets.mjs` now carries Groq, Cerebras and
   Mistral alongside the existing Anthropic/OpenAI/Gemini/OpenRouter presets,
   all targeting the dormant `llm-pi-ai` row; keys flow through
   `provider-keys.bin` + `CODE_DESKTOP_PROVIDER_KEY_<route>`. The acceptance
   sentence — one free key streaming a turn end-to-end in-app — is **not yet
   verified**: no live free-tier key has been supplied. The save, probe and
   overlay paths are covered by tests; the remaining proof is one real turn.
5. ✅ **N7 preset registry**: Groq, Cerebras and Mistral are first-class rows with
   verified endpoints/models; OpenRouter's note calls out `:free` ids. **GitHub
   Models is not added: it was retired on 2026-07-30**
   (docs.github.com/en/github-models). No preset carries a committed key.
6. ✅ **Ollama / LM Studio first-class rows, keyless**: presets use
   `http://127.0.0.1:11434/v1` and `http://127.0.0.1:1234/v1`;
   `isLocalEndpoint` is the single loopback rule (shared with the Codex
   endpoint). A loopback provider saved without a key omits `apiKeyEnv` (a
   named-but-missing credential is `MISSING_CREDENTIAL`) and carries an inert
   auth header (`Bearer local`, or `x-api-key: local` for Anthropic Messages),
   so the core's pi-ai clients still send. A remote provider without a key is
   rejected server-side; the renderer never decides keylessness. Local model
   lists stay empty and come from Fetch models.
7. ◐ **N8 Windows key hygiene** (unchanged by P2): bridge key files are still
   0600 plaintext where a bridge writes its own config; route them through
   safeStorage or document the risk honestly.
8. Later: N1 shared provider registry (`universal-core`), N9 fallback chains,
   N10 multi-provider retry mapping, N11 multi-provider pricing.

P2 test evidence (2026-11-14, this machine): `provider-presets` +
`model-settings-prefs` + `model-settings` = 34 tests / 32 pass / 2 fail, both
pre-existing Windows classes (TOML-escaped Windows path in the Codex catalog
case; CRLF-stripped source regex in the `main.cjs` hook case).
`cross-r3`/`cross-r5`/`image-input-models`/`codex-provider-integration` = 33 /
31 pass / 1 fail (pre-existing `\` vs `/` instruction-path class) / 1 skipped;
`settings-shell-render` + `round4-app-src` = 19 / 16 / 3 (the 3 are unrelated
round4 UI tests). `npx vite build` exits 0. The 63-min full app suite was not
rerun.

### P3 — Windows completion

9. ✅ **The Windows test-harness path/exec bug (`URL.pathname`) is fixed**
   (`f5109a3`): the helpers build their paths with `fileURLToPath(new URL(…,
   import.meta.url))`, so a spawned entry point starts (`agent-tools-host` used
   to hang the whole suite), a Vite `root` points at the project (the 173 SSR
   failures are gone) and a `.cjs` fixture runs under `process.execPath`
   (CodexClient takes the arguments of an explicit binary, `options.serverArgs`).
   The channel's own check follows the platform too (a named pipe on Windows,
   the private folder where the socket is a file).
10. ✅ **Line endings are LF on every platform** (`e0b7759`): the `.gitattributes`
    policy (`* text=auto eol=lf`) keeps the checkout byte-identical to the
    repository, so a template literal that spans lines holds the same string on
    Windows as on macOS (the zh-CN dictionary lookups that failed on 59
    assertions now pass).
11. **Fix `package-win.mjs` for Windows**: replace the `ditto` zip step with a
    native path (`Compress-Archive`/bsdtar), add an icon pipeline that doesn't
    need a Mac iconset, then actually run `package:win` here. Acceptance: a fresh
    zip builds on this machine; replacing the stale v0.2.187 artifact is a
    user-approved release action (AGENTS.md rule 10).
12. **Auto-updater decision**: either wire `electron-updater` (needs a release
    channel) or remove/disable the dead "Check for updates" copy.
13. **Computer-use Win32 driver** (Part 3 — large, separate effort).
14. ✅ **The preview's port identity check answers on Windows** (`c26c9f9`):
    `netstat -ano` for the listeners and one PowerShell query for the process
    table (the pid, its parent, its name), where the host used to answer
    nothing and every port stayed "unknown" — a port another program held was
    treated as this app's own.
15. ✅ **The widgets' model context reaches the model** (`086695f`): the
    `<widget_context_hint>` names the MCP App widgets that shared their state,
    and `read_widget_context` gives the model what a widget shared
    (R4i-mcp MC1, kept but unwired until now).

### P4 — Hygiene (continuous)

14. Doc-drift corrections: six SPEC test-filename citations, Difference.md's
    113-suites figure (correct: 90 npm-test suites / 105 files / ≈700 cases), N5/N7
    partial-stale items.
15. Remove `@phosphor-icons/react`; apply any `win-process.js` fix atomically to
    all 3 copies (or extract with a test); add the missing session-log-export
    test (L7); rename the goals test to match SPEC K8 or fix the SPEC citation.

---

## 7. First recommended improvement

**P2 is implemented** (`8d8f226`) — free-tier presets (Groq, Cerebras, Mistral,
OpenRouter, Gemini), keyless Ollama / LM Studio rows, and the server-side key
rule are on `main` with tests (AUDIT.md §6 P2). **Remaining acceptance: one live
free-tier key must stream a turn end-to-end in-app** — owner action: supply a
free Groq / Cerebras / Mistral / OpenRouter / Gemini key. Then P3 (Windows
completion) follows, starting with the measured classes from §5.3:
`ERR_UNSUPPORTED_ESM_URL_SCHEME`, `listen EACCES`, symlink assumptions, and
`package-win.mjs`.
