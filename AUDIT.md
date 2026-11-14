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
   history state and preference-save storms exist on
   `origin/claude/dazzling-ritchie-00f3le` and were never merged.

---

## 2. Environment and build state (verified on this machine)

| Fact | Evidence | Consequence |
|---|---|---|
| `reference/` is absent (repo root and under `new-2.42304.0/`) | `Test-Path` checks | `prepare:ui` / `vite build` / the `extract-*.mjs` generators cannot run in-repo; `src/generated/` must be treated as frozen, and packaging needs the `reference/` assets restored or substituted |
| No `node_modules` in `app/` or `harness/` | filesystem check | DeepSeek builtin core cannot start (`bin/codex-app-server.mjs` imports `@deepseek-ai/dsh-app-boot` etc.); 29/90 harness test files crash at import (`@deepseek-ai/*` ×26, `undici` ×3, `zod` ×1) |
| DeepSeek core deps = 33 `file:vendor-packages/*.tgz` refs (67 tarballs, 34 distinct packages) + registry packages (`@deepseek-ai/dsh@0.2.0-rc.2`, 4 experimental packages, `pnpm`) | `harness/package.json` | `npm install` in `harness/` needs network for the registry packages; the vendor tarballs unpack locally. No way around the install — verified by import analysis |
| Packaged Windows build exists: v0.2.187, bundles `app.asar` (48 MB) **plus `harness/` inside `resources/`** | `OpenClaude Desktop-win32-x64/` | A packaging pipeline produced a Windows x64 build upstream, but the shipped exe predates v0.4.0 content, the windows-beta sync and all 15 of our commits — stale vs source |
| Harness suite (the 61 files that can run): 622 tests / 529 pass / 88 fail / 5 skipped; 65 new OpenCode stage tests all green; the 12 bridge-surface failures are baseline-enumerated | full-suite run at Stage D (`c28c5e0`) | Test-health baseline is established; the ±1 flake class (ACP "timed out waiting for a notification") is documented and passes in isolation |

---

## 3. Upstream divergence (verified via Git)

Local `main` is **15 ahead / 0 behind** `origin/main` (our 15 = old-UI removal,
OpenCode PoC + v2 adapter stages A–D, docs). Branch-by-branch:

| Upstream ref | Content vs our tree | Verdict |
|---|---|---|
| `origin/main` (tip `603c642`, tag `v0.2.187-windows-beta`) | 0 commits we lack | fully contained |
| `ui-next` / `feat/windows` (tip `89b1de4`, 205 commits) | **blob-identical trees** to ours (`app/` 3799 files, `harness/` 313 files, 0 differences) | squash-sync artifact — **nothing to port** |
| `ui-v3` (tip `9172678`, 49 commits) | WIP next-gen UI based on official **3.6556.2**, "GUI acceptance pending" upstream | future reference; upstream hasn't merged it either |
| `claude/dazzling-ritchie-00f3le` (7 commits) | forked from our history at `9ad3a73`; fixes verified absent from main (`observeSafely`, `approval-owner-model.mjs`, `stop-settles-stale-turn.test.mjs` not in main) | **prime port candidate** |
| `claude/loving-noether-1aagqz` (1 commit) | deletes internal source-study records | n/a for us (those dirs don't exist in our tree) |
| `old-ui` + `feat/cu-provider-01/02/03` | computer-use provider design explorations targeting the old UI | future feature reference (Win32 computer-use driver is a documented gap) |
| tags `v0.2.186`, `v0.2.187`, `v0.2.187-windows-beta`, `v0.4.0` | all in main history except `v0.3.0` (old-UI line) | v0.4.0 content ("computer use, first-run requirements, bug sweep") **is** in our tree |

**The 7 unmerged reliability fixes** (`origin/claude/dazzling-ritchie-00f3le`,
Nov 4, 2026, ~1744 insertions across 68 files — roughly half on our
`new-2.42304.0/` side, the rest on the deleted `old-2.31226.0/`):

1. `60e75cf` — Fix UI freezes while the core keeps working (829 ins; adds
   `observeSafely()` event isolation in `main.cjs`, new `interrupt-turn.cjs`,
   harness test `stop-settles-stale-turn.test.mjs`)
2. `5ee9ff9` — Keep long command output from holding up the window (290 ins)
3. `c89bd16` — Show a nested sub-agent's approval card after a late window
   (adds `approval-owner-model.mjs` + test)
4. `567d6f7` — A history turn cut off mid-turn no longer reads as running
5. `d242065` — End a review whose prompt never reached the log
6. `52a0ea7` — Coalesce the event stream's preference saves; bound ledger ids
7. `17555b9` — Keep the routine approval hook first in `receive()`

Each includes its own tests. Porting = cherry-pick the `new-2.42304.0/` half and
resolve conflicts against the two syncs that landed after their base.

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

### 5.3 Testability on this machine (the audit's biggest operational finding)

- `app/tests/`: 713 `node:test` files (`--test-concurrency=1`). **193 crash at
  import** without `node_modules` (react, react-dom/server, xterm, prosemirror,
  katex, micromark, unified, yaml); **164 more read the `reference/` snapshot and
  fail ENOENT** (not skipped; only `turn-plan-generated` guards). The suite has
  likely never run on this machine.
- `harness/tests/`: 90 files; 29 crash at import (missing packages); the rest run
  (622/529/88 baseline established at Stage D).
- 78 `scripts/*-ui-test.mjs` Playwright suites additionally need
  `tools/node_modules` + a built `dist/`.

Health scan: **no missing-dependency imports in app source** (all bare imports
declared), no references to the deleted old-UI tree, `@phosphor-icons/react`
confirmed dead, `win-process.js` triplicated byte-identical (intentional,
Difference.md improvement #2), GrowthBook host-table gating still present.

---

## 6. Prioritized roadmap

Order reflects dependency, not importance. P0 gates everything; P2 is the product
mission (free keys); P1 is pre-validated upstream work worth taking early.

### P0 — Environment bring-up (do first; gates all verification)

1. **`npm install` in `app/` and `harness/`** (harness needs network for the
   registry packages — `@deepseek-ai/dsh@0.2.0-rc.2` + 4 experimental + pnpm —
   plus unpacking the 67 vendored tarballs; app needs react/electron/etc.).
   Acceptance: DeepSeek builtin core starts (safe-mode smoke); the 29 harness
   import-crash files run; the 193 app import-crash files run; a real baseline
   for both suites is recorded.
2. **Restore the `reference/` snapshot** (user-supplied official Claude Desktop
   2.42304.0 install — `installed-2.42304.0-20261017`). Acceptance:
   `prepare:ui` + `vite build` succeed (CDS assets land in `public/assets/v1`);
   the 164 snapshot-reading tests run.
3. Record both baselines (pass/fail inventories) for future comparisons.

### P1 — Port the 7 unmerged upstream reliability fixes

Cherry-pick the `new-2.42304.0/` half of `origin/claude/dazzling-ritchie-00f3le`
(`60e75cf`, `17555b9`, `5ee9ff9`, `c89bd16`, `d242065`, `567d6f7`, `52a0ea7`),
resolving conflicts against the two syncs that landed after their base. These fix
UI freezes, approval-card display, review end, mid-turn history state and
preference-save storms — user-facing reliability, with tests included.
Acceptance: all 7 commits' tests pass (`stop-settles-stale-turn`,
`approval-owner-model`, …); no regressions vs the P0 baseline.

### P2 — Universal provider layer (the free-keys mission)

4. **Enable free-key custom providers via the existing seam first** (config, not
   code): `prefs/provider-presets.mjs` already carries Anthropic/OpenAI/Gemini/
   OpenRouter presets targeting the dormant `llm-pi-ai` row; keys flow through
   `provider-keys.bin` + `CODE_DESKTOP_PROVIDER_KEY_<route>`. Acceptance: one
   free OpenAI-compatible key streams a turn end-to-end in-app.
5. **N7 preset registry**: add the free-tier vendor rows (OpenRouter, Gemini API
   key tier, Groq, GitHub Models, Cerebras, Mistral) as first-class preset rows.
6. **Ollama / LM Studio first-class rows** (keyless; detection already probes
   :1234/:11434) — features.md Part 1 commitment.
7. **N8 Windows key hygiene**: stop writing 0600-plaintext bridge key files
   (0600 is meaningless on Windows) — route bridge keys through the app's
   safeStorage store or document the risk honestly.
8. Later: N1 shared provider registry (`universal-core`), N9 fallback chains,
   N10 multi-provider retry mapping, N11 multi-provider pricing.

### P3 — Windows completion

9. **Fix `package-win.mjs` for Windows**: replace the `ditto` zip step with a
   native path (`Compress-Archive`/bsdtar), add an icon pipeline that doesn't
   need a Mac iconset, then actually run `package:win` here. Acceptance: a fresh
   zip builds on this machine; replacing the stale v0.2.187 artifact is a
   user-approved release action (AGENTS.md rule 10).
10. **Auto-updater decision**: either wire `electron-updater` (needs a release
    channel) or remove/disable the dead "Check for updates" copy.
11. **Computer-use Win32 driver** (Part 3 — large, separate effort).

### P4 — Hygiene (continuous)

12. Doc-drift corrections: six SPEC test-filename citations, Difference.md's
    113-suites figure (correct: 90 npm-test suites / 105 files / ≈700 cases), N5/N7
    partial-stale items.
13. Remove `@phosphor-icons/react`; apply any `win-process.js` fix atomically to
    all 3 copies (or extract with a test); add the missing session-log-export
    test (L7); rename the goals test to match SPEC K8 or fix the SPEC citation.

---

## 7. First recommended improvement

**P0: environment bring-up.** `npm install` in `app/` + `harness/`, then restore
`reference/`, then record real baselines.

Rationale: every other item on this roadmap is unverifiable until it exists —
193 app test files and the entire DeepSeek core (the default core) cannot even
start today; the app has never been run from source on this machine (only the
stale v0.2.187 packaged build). It is low-risk (no source changes, gitignored
artifacts only), reversible, and converts the audit's largest unknown — whether
the documented build actually works on Windows — into verified fact.

**Immediately after:** P1 (port the 7 upstream fixes — user-visible reliability,
tests included), started in parallel with P2 item 4 (free-key enablement, which
is mostly configuration through the already-built `llm-pi-ai` seam).
