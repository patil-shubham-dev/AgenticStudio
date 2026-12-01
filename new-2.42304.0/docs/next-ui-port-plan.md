# next-4.16336.0 → new-2.42304.0 UI/UX port plan

Working map for porting the upstream `next-4.16336.0` UI/UX into this tree, Windows-adapted.
Both trees share one lineage and mostly identical hand-written filenames (`source-*.jsx`,
`*-model.mjs`), so each port is a **component diff + adaptation**, never a blind copy.

Ground rules (from recon, 2026-11-16):

- Upstream source of truth: `D:\OpenClaudeDesktop\next-4.16336.0\app` (5,563 src files; official
  slice generation is 3.6556.2-era; macOS-only).
- Our tree: `new-2.42304.0\app` (2,330 src files; official slices 2.2553.1/2.42304.0-era).
- Anything under `src/generated/` is generator output: port the **generator or the slice** as a
  unit, never hand-edit. A `source-*.jsx` that imports a generated slice the current tree lacks
  cannot be copied as-is — adapt its logic onto the current tree's equivalent.
- Renderer ↔ main IPC is `desktop:call` / `desktop:event` (`electron/main.cjs`, `preload.cjs`).
- i18n: `electron/i18n/index.mjs` `t()`; English source strings are keys; zh-CN falls back to
  English until translated. Upstream's zh-CN has no translations for the newly ported strings
  either (verified 2026-11-16) — do not invent them.
- One feature, one test: every increment ships with or updates a test under `app/tests/`.

## Status

| # | Area | Status |
|---|------|--------|
| 1 | Tools pipeline (upstream approach: tools in normal chat) | **Done** — `resolveCore()` spawns `CODE_DESKTOP_CHAT_MODE=tools` by default; plain chat is the explicit opt-out. Tests: `app/tests/opencode-plain-chat.test.mjs`. See addendum in `docs/opencode-provider-and-app-polish-task.md`. |
| 3 | Quota notice (model layer) | **Done** — bridge `v2.js` appends "You can switch to another provider in Settings › Cores meanwhile." to free-tier 429s; renderer classifies via `turn-error-model.mjs`. Tests: `harness/tests/opencode-bridge-turn-v2.test.mjs`, `app/tests/turn-error-model.test.mjs`. |
| 3 | Quota notice (upstream model UX) | **Done** — `turn-error-model.mjs` ported from upstream: `statusCategory` (429→server_rate_limit, 529→overloaded, 401 auth, 402 billing, 403 permission, 413 request_too_large), `hintWithoutRetry`/`hintWithoutComposer`, `apiErrorStatusOf`, `turnErrorHint`, `officialErrorFix`. Tests: 19/19, plus consumers 11/11 and 8/8. |
| 3 | Quota notice (visible wait + way out) | **Done** — the provider's own words become the card's hint when they are the free tier's wait (how long the spent quota lasts + "switch to another provider in Settings › Cores"), localized through `bridge-text-model.mjs` (`FREE_TIER_WAIT`). The card's hint now follows what it offers (`turnErrorHint`). |
| 3 | zh-CN parity for the ported copy | **Done** — 16 entries added to `app/electron/i18n/zh-CN/session.mjs`: 15 upstream translations (from upstream's `code-transcript.mjs` / `surfaces.mjs` / `panes.mjs`) + our own free-tier sentence. Dictionary now 1,640 entries. |
| 1 | Tool-group card | **Already present** — the coalesced tool-group card with the 650 ms settled hold is fully implemented and wired here (5 of upstream's 7 files byte-identical, all 8 helpers present, CSS tokens verified). Only deltas: `sr-only` vs `source-sr-only` naming (tree-wide) and the `TurnStatusRows` gate style — cosmetic. |
| 3 | Sessions route helpers | **Done** — `sessions-page-navigation.mjs` ported verbatim (surface in the route search + the history-key mirror). The v4 page shell itself is a whole-wave project, not a file port. |
| 5 | Attachments: annotations, attach markers, held draft | **Done** — the additive features of `composer-attachments-model.mjs` ported (comment annotations, `attachMarkers`, held text) with a Windows basename fix in `annotationWhere`. |
| 1 | `cds-core` facade | **Ported** — upstream's committed slice copied (barrel + 166 generated files + adapter + host modules + vendor-intl chunk); `host-growthbook.mjs` extended (3/3 green incl. the SSR smoke); both consumers swapped onto `CdsButton` (resume dialog "Show more"/"Cancel", image-viewer close X — byte-identical to upstream's usage, our `pathBasename`/`siv-*` bits kept). Test stub contract ported from upstream (`document.cookie`, `hasAttribute` at load — `cross-r3-render` 4/4). `vite build` ✓ 25.9 s. One test in `composer-attachment-tiles` still ENOENTs on the missing `reference/` snapshot (pre-existing baseline). |
| 1 | Windows pipe transport | **Done** — production already used named pipes (`agent-tools-host.cjs`); the failing **test fixtures** now mirror it. First Windows pass of the DeepSeek tool channel: `harness/tests/app-tools-deepseek*.test.mjs` 6/6. |
| 2 | Package build | **Decision: do not touch the packaged build.** It is a gitignored release artifact (bridge is 1.x-era, predates `CODE_DESKTOP_CHAT_MODE`). Develop and verify from source (`npm start` in `app/`); repackage only as a deliberate release step, after `reference/` assets are restored and the tree is green. Repackaging is a release action per repo rules. |

## Remaining increments (ordered)

### Increment 2 — turn-error card renderer — **DONE**
Ported upstream's hint adaptation onto our hand-written card (`app/src/source-turn-error.jsx`): the
hint now follows what the card offers — `turnErrorHint(view, { retry, composer })` picks the plain
hint while Try again is on the card, the `hintWithoutRetry` copy once it is latched or absent, and the
`hintWithoutComposer` copy on a surface without a composer. The "Auto-resuming at {time}" label is
extracted into `resuming` and keeps precedence. `composer` (default true) is the new prop; no call
site changes (`main.jsx`, `source-btw-pane.jsx` are chat surfaces).

Deliberately **not** ported (they need upstream's 3.6556.2 generated slice, absent here): the
`official` / `officialSurface` card branches, `OfficialErrorCard`, `SourceComposerError`,
`rendererTurnErrors`, and the `SourceSettingsButton` → `CdsButton` swap (this tree's
`SourceSettingsButton` is its own button component). The dismiss button keeps this tree's
`text-muted` class — the upstream `text-muted-as-secondary` utility belongs to the newer
stylesheet generation.

Tests: `app/tests/turn-error-model.test.mjs` 21/21 (two new cases cover `turnErrorHint` and
`officialErrorFix`). Renderer compiles: `npx vite build` ✓.

### Increment 3 — tool-group coalescing card — **ALREADY PRESENT (no work)**
Recon (2026-11-16) found the coalesced tool-group card — tool runs grouped into one collapsible
card with the 650 ms "settled" hold — **already implemented and wired in this tree**: upstream's
`tool-group-expansion.mjs`, `source-morph-text.jsx`, `source-tool-group.css`, `generic-tool-model.mjs`
and `source-transcript-tool-rows.jsx` are byte-identical to ours, `source-tool-group.jsx` differs by
one class name, and the render path (`source-session.jsx` → `SourceToolGroup` → `SourceToolRun`,
`useToolRunHost`, `useTurnStatusRows`) is present with all 8 helper models and every `--cds-*` token
it consumes.

Only cosmetic deltas remain: upstream's `sr-only` vs our tree-wide `source-sr-only` naming, and
upstream's `TurnStatusRowsOverride` gate vs our `TurnStatusRowsProvider` (both generated slices
export all three symbols). Port neither unless the tree-wide class rename happens anyway.

### Increment 4 — response reveal / pacing animations — **ALREADY PRESENT (identical)**
`source-response-reveal.jsx`, `response-reveal-model.mjs`, `response-reveal-animation.mjs`,
`response-pacing-model.mjs`, `use-response-pacing.js`, `use-reduced-motion.js` and
`source-morph-text.jsx` are **byte-identical to upstream** (verified 2026-11-16, CRLF normalized).
Nothing to port.

### Increment 5 — sessions page + resume dialog — **partially ported**
Recon verdicts (2026-11-16) and what was done:

- `sessions-page-navigation.mjs` — **ported verbatim** (21 additive lines: `sessionsPagePathname`,
  `sessionsPageSearch`, `sessionsPageSurfaceFromHref`, `mirrorSessionsPageHistoryKey`; platform-neutral,
  no callers to rewire). Test: `app/tests/sessions-page-navigation.test.mjs`.
- `source-sessions-page.jsx` — **v4 page shell deferred; E81 side-chat rows landed instead (2026-11-18)**:
  upstream renders the page through the generated 4.16336.0 shell (`generated/sessions-page-v4/`), which this
  tree does not carry. Measured closure of `source-sessions-page.jsx` + `generated/sessions-page-v4/index.mjs`:
  **359 static files — 157 missing (3.53 MB), 197 differ, only 5 byte-identical**, including 12 missing
  `generated/view-tabs/` chunks (the pinned slice here is the 2.42304.0 one) and the pinned v4 sibling bundles
  `code-current-v4` / `code-routines-v4` / `cowork-scheduled-v4` / `routines-shared-v4` / `files-changes-v4` /
  `approval-landing-v4` / `working-line-v4` (all absent). It stays a whole-wave project (regenerate the slice with
  upstream's extractor + the `cds-core` facade + `source-sessions-page-hf-adapters.jsx` /
  `source-sessions-page-v4-adapters.jsx`). The user-visible delta that did not need the shell is **E81 Show ›
  Side chats**, now ported here (below).
- `sessions-page-model.mjs` — **E81 slice ported, upstream's rename not taken**: `sessionPageRows` keeps its name and
  gains `sideChatRowsShown` (upstream `sessionPageRecords` passes the same Ff snapshot into `parentTabChildIds`).
- `source-resume-dialog.jsx` — **skipped**: the only change is a button swap onto upstream's `cds-core` facade.
  Keep ours: its `folderName` uses `pathBasename` (handles both separators), upstream's splits on `/` only.

**E81 — Show › Side chats (2026-11-18).** Upstream 3.6556.2 shared-11 `lf` / `uf`: while `sideChatTabStripForRows`
is on and the rows are not, a live `/btw` child is only its parent's side-chat tab (`nested_less_side_chats`); the
switch lists it as a row again on both the Code sidebar (shared-21 `cH`) and the Code Sessions page (`cbd6c85c8`
`gd`), with the strip still holding it. Ported as a host-level boundary because this tree's 2.42304.0 slices have
no place for it:

- `src/side-chat-rows-preference.mjs` — the official fallback key the same upstream code reads when no section scope
  is active (`"code-session-list:side-chats-v1"`), `readSideChatRows` / `writeSideChatRows` / `subscribeSideChatRows`
  with an in-memory fallback when storage is absent or throws (only the string `"true"` turns it on).
- `src/nested-less-side-chats.mjs` — `hostSideSessionFeatures(core, rowsShown)` now returns the upstream Ff snapshot
  (`appFeatures`, `sideChatRowsShown`, `sideChatTabStripForRows = btwChildSessions || fallback`; the fallback flag is
  off here, E16), plus `sideChatNesting` / `hostSideSessionNesting(core, rowsShown)` (upstream `Uf`); `parentTabChildIds`
  and `listedSidebarSessions` take `rowsShown`. `src/sessions-page-model.mjs` forwards it to the page rows.
- `src/source-sidebar-sections-adapters.jsx` — `useSideChatRowsShown()` (via `useSyncExternalStore`) and
  `writeSideChatRows`, the upstream host boundary shape, so the renderer reads one value.
- `src/source-sidebar.jsx` / `src/source-sessions-page.jsx` — read the hook and pass it into the listed sessions / page
  rows; the sidebar also passes `engine` to the filter.
- `src/source-sidebar-filter-current.jsx` — the Sessions heading menu adds the original item (copy id
  `t9g/H2fK6D`, checked, `keepOpen`, after a separator) only when the `/btw` strip is offered for the connected
  core; otherwise the generated content stays the popup's single child, exactly as before.
- zh-CN: `"Side chats": "侧聊"` (upstream `sidebar.mjs`).
- Tests: `app/tests/side-chat-rows-preference.test.mjs` (3), `nested-less-side-chats` (rows-shown nesting, sidebar,
  page rows + SSR, plus the exact-source wiring), `sidebar-filter-sessionlist-current` (offered only with the
  capability, checked state, write → re-render, engine forwarded). Verified 2026-11-18: preference 3/3, filter
  10/11, nested 6/7 (the one failure in each is the pre-existing missing `reference/` snapshot), `vite build` ✓ 8.5 s.

### Increment 6 — attachments & image viewer — **partially ported**
Ported the additive, self-contained features of `composer-attachments-model.mjs`:

- **Saved line comments as annotation tiles** — `commentAnnotation`, `annotationWhere`, `annotationText`,
  `annotationClickTarget`, and `makeSnippet`'s `annotation` option. **Windows adaptation:** `annotationWhere`
  splits on either separator, so `C:\work\src\app.ts` reads as `app.ts:12-14` (upstream's `/`-only split would
  show the whole path).
- **Attach markers** — `snippetText(entries, { attachMarkers })` emits `<!-- attach: label | tab:… -->` above the
  quoted snippet for a Code session; the default is unchanged, so Chat/Cowork keep today's output.
- **Held text (saved draft)** — `HELD_TEXT_MAX`, `isHeldText`, `makeHeldText`, `withHeldText`, `editHeldText`.

Not ported: the converted-document attachments (they need upstream's `chat-attachment-model.mjs`, which this tree
lacks) and the image viewer's zoom-morph (it needs `cds-core`; ours keeps `source-settings-button.jsx` and the
`siv-popup` CSS). Tests: `app/tests/composer-attachments-model.test.mjs` (+3 cases).

### The `cds-core` facade — **ported, consumers swapped (2026-11-16)**
Upstream's newer UI leans on `src/cds-core.mjs` + `src/generated/cds-core/`. Recon verdict: **regeneration is
impossible on either tree** — the extractor (`scripts/extract-cds-core-v4.mjs`) slices from the frozen reference
snapshot `reference/snapshots/claude-4.16336.0-20261104` (ion-dist + asar) *and* the previous 3.6556.2 snapshot,
gated through `analysis/claude-4.16336.0-migrate-20261104/cds-pilot/provenance.mjs` pins; none of those inputs
exists anywhere any more, and upstream's own tree cannot regenerate today either. Upstream's committed slice
**is** the artifact — so this port copies upstream's complete committed generated directory (not a hand edit of
ours; the repo's "prefer regenerating" rule has no object to regenerate here).

Copied (pure additions, nothing in our tree imported them before):
- `src/cds-core.mjs` — the barrel: 3,807 lines, 268 export blocks, 3,209 names over 151 generated modules.
- `src/generated/cds-core/` — 166 files, 12,064,311 bytes (byte-count equals upstream), incl. `manifest.json`
  (publicNames, 3,209) and `provenance.json`; self-contained: imports only react*, `../../cds-core-adapter.mjs`
  (14 files) and its own preload helper — **no sibling generated/ imports and zero CSS sheet references**, so
  every class resolves from the app-wide sheet `index.html` already links.
- `src/cds-core-adapter.mjs` + its four tiny host modules: `view-tabs-asset-url.mjs` (viteAssetUrl; pure),
  `host-window-state.mjs` (cap() until frame-sidebar-host installs), `host-session-presets.mjs` (cap() until
  installed; the environments chunk is the official ChunkLoadError), and
  `src/generated/chat/vendor-intl-BJgYK7RA.js` (ours' `vendor-intl-Cf4IuK3L.js` has no `createIntl` export, so
  upstream's chunk came along rather than re-pointing).
- Test: `app/tests/cds-core.test.mjs` — manifest↔facade parity, runtime exports, the adapter's boundary answers
  (our GrowthBook rulings, cap() throws, the chunk rejection, the asset-URL fallback + superseded-sheet map, the
  host-i18n format) and an SSR smoke of CdsRoot › CdsButton.

Deferred no more — **done (2026-11-16, in the gap between test runs)**: `host-growthbook.mjs` extended with the
adapter's three exports (`growthBookFlagKey`, `hostGrowthBookIsOn`, `hostGrowthBookValue`), keeping this fork's
table and rulings untouched (`__gb__2846116625` turnStatusRows stays on) and normalizing `hostGrowthBookFlag`
through the official key hash (superset: `__gb__` ids pass through, so existing callers are unchanged). The
facade test then went **3/3 green**, including the SSR smoke (CdsRoot › CdsButton through the host React). Two
assertions in it were corrected to the adapter's real contract: an unlisted *name* answers `null` (no client)
from `hostGrowthBookFeature` while the table reader answers `false`, and `__gb__<id>` keys are official flag
*ids* — "turnStatusRows" is our comment's label, not a GrowthBook name that hashes to that id. **Consumers done
(2026-11-16)**: the resume dialog's "Show more"/"Cancel" and the image viewer's close X now render `CdsButton`
(usage byte-identical to upstream; our `pathBasename` folder name and `siv-popup` overlay kept, upstream's
provenance comment carried over). First run failed 2 tests with `document.cookie` undefined — `Wo` (shared-0)
splits it at module load; upstream's own stub contract (W8-M9) was ported verbatim: `cookie: ''` +
`documentElement.hasAttribute` (the question-card's shared-52 reads it at load). After that: `cross-r3-render`
4/4, `composer-attachments-model` 16/16, `cds-core` 3/3, `vite build` ✓ (25.9 s). `composer-attachment-tiles`
keeps its pre-existing ENOENT (missing `reference/` snapshot — the same failure in the pre-swap full run).

### Increment 7 — file editing polish (mostly identical)
`word-diff-model.mjs`, `word-diff-service.mjs`, `word-diff-worker.mjs`, `use-word-diff.mjs`,
`use-settled-highlight.mjs` and `source-diff-code.jsx` are **byte-identical to upstream**. Still
behind: `source-file-editor.jsx` (228 changed lines) and `file-edit-store.mjs` (69). Upstream's
`source-file-tabs.jsx` does not exist here at all — check whether this tree's tabs live under
another name (`file-tab-menu-model.mjs`) before porting.

### Increment 8 — dictation (large — native Windows backend required)
Renderer (`source-composer-dictation.jsx`, `use-composer-dictation.js`,
`composer-dictation-model.mjs`) is platform-agnostic and portable. Backend is macOS-only Swift
(`native/computer-use/.../Dictation.swift`, SFSpeechRecognizer) behind `electron/dictation.cjs`.
A Windows port needs a new recognizer backend (Windows.Media.Transcription or whisper.cpp over
WASAPI), mic permission via `session.setPermissionRequestHandler`, and `ms-settings:` deep links.
Our tree deliberately has no dictation (tests assert its absence — `composer-states-ui-test.mjs`,
`tooltip-ui-test.mjs`); flipping that is a product decision with a native work item, not a port.

### Increment 9 — data folder + signing — **ALREADY PRESENT (Windows-adapted)**
This fork is *ahead* of upstream here; upstream ships macOS only.

- **Signing/packaging (Windows)**: ours already has `app/scripts/sign-windows.mjs`, `package-win.mjs`,
  `package-win-signed.mjs` (sets `OPENCLAUDE_REQUIRE_SIGNING=1`), `win-installer.mjs`,
  `win-install-smoke.mjs` and `win-protocol.mjs`. Upstream has only `sign-local.mjs` / `notarize-mac.mjs`
  (codesign + notarytool) — nothing to port; the Windows equivalent already exists.
- **Own data folder**: `app/electron/main.cjs` already does `app.setName(PRODUCT_NAME)` (177), honours
  `CODE_DESKTOP_DATA` → `app.setPath("userData", …)` (181-182) and exports `CODE_DESKTOP_DATA_DIR` (191),
  with this fork's Windows note that the lock is keyed by userData, so an isolated test launch gets its own
  folder. Upstream's remaining delta is a *versioned* packaged folder (`OpenClaude Desktop v0.3`, a sibling of
  v0.2) plus `origin-storage-migration.cjs` (9.1 KB) to carry the old storage across. Porting that **moves the
  user's live sessions** — it needs explicit approval and a migration rehearsal; keeping the stable folder name
  is the safer long-run default.

## Lessons that outlive this plan

1. **A model port carries its dictionary with it.** Porting upstream's `turn-error-model.mjs`
   introduced 16 new English strings; without the zh-CN entries every Chinese user would have read
   those cards in English. Always port the dictionary entries in the same change (upstream keeps
   them in `code-transcript.mjs` / `surfaces.mjs` / `panes.mjs`; this tree's turn-error copy lives in
   `session.mjs`).
2. **Check the console code page before trusting a grep.** The zh-CN dictionaries are UTF-8; a
   PowerShell grep reports them as empty and a console-filtered test log hides the failing titles.
   Read them with node (or set the code page) before concluding a string or a test is missing.
3. **Windows baselines.** The harness suite on this machine ends at 874 tests with ~68 failures in
   4 files, all of them macOS-only behaviour (Seatbelt sandboxing, POSIX process groups, the Gemini
   overlay/replay paths, MiMo workflow streaming) and none of them related to the ports above. Judge
   a change by the files it touches, not by the absolute failure count. The app suite is 752 files:
   full-run after the cds-core wave = **484 pass / 269 fail / 0 hang**, attributed as 167 missing-
   `reference/` snapshot (known baseline) + ~102 environmental (macOS-only, Windows gaps, port-in-use
   races) — **zero failures in any ported area** (turn-error, bridge-text, composer attachments,
   sessions-page navigation, cds-core).
4. **Never run the app suite monolithically on Windows.** `agent-tools-preview.test.mjs` spawns the
   real stdio MCP server; the server dies at once and the test's `readline` wait never resolves, so a
   plain `node --test tests/` wedges forever mid-run (observed: 53 min on file #20 of 752). Use the
   sharded runner (`AppData\Local\Temp\opencode\run-app-shards.mjs` + `run-app-worker.mjs`): one file
   per child, 180 s hard timeout with `taskkill /T /F`, incremental `status.json`, failure dumps to
   disk — 6 shards did 752 files in ~10 min with zero lost verdicts. A proper fix is converting that
   test to the named-pipe fixture pattern the harness uses (`agent-tools-host.cjs:527`).

## Out of scope (do not copy)
- `window-vibrancy.cjs`, `native/sidebar-glass/` (macOS vibrancy — Windows uses
  `backgroundMaterial`/acrylic instead).
- Any wholesale adoption of upstream's `src/generated/` (different official-slice generation).

## Porting is now bidirectional (verified 2026-11-16)

Two findings from the harness diff — both change how the next ports must be judged:

1. **Upstream has no plain-chat mode at all.** Its `harness/packages/opencode-bridge/src/config.js`
   deleted `PLAIN_AGENT`, `plainAgentConfig()` and the whole `plainChat` plumbing
   (`config.default_agent` / `config.agent` overlay). That is the upstream behaviour we adopted in the
   tools pipeline (tools by default; plain chat is our explicit opt-out). Our plain-chat overlay is
   therefore *ahead* of upstream, not behind it — keep it until the product decides otherwise.
2. **Our `config.js` is ahead of upstream on Windows.** Ours carries the `platform` guard,
   `writeShell()` returning null on win32 (no `sandbox-exec`, no `#!/bin/sh` file), the `shell`
   override skipped on win32 and the `SHELL` variable set only when a shell exists. Upstream's
   macOS-only file has none of that. **Never copy upstream's `config.js` over ours** — it would
   regress the Windows shell path. Port upstream's *additions* (the devtools server below), not its
   file.

## Increment 10 — chrome-devtools MCP server for the agent (new, upstream-only)

Upstream lets the model drive the app's **preview tabs** through Google's chrome-devtools MCP.
Files (upstream `app/electron/devtools-mcp/`): `cdp-proxy.cjs` (23.7 KB), `index.cjs` (6.5 KB),
`ws-server.cjs` (7 KB). Bridge side (small, portable): `harness/.../opencode-bridge/src/app-tools.js`
+30 lines (`devtoolsServer`, `devtoolsEnv`, `opencodeDevtoolsEntry`, `DEVTOOLS_WS_ENV`) and
`config.js` +6 lines (register the server beside the app-tools server; expose the ws endpoint
through the agent's environment so the token stays out of the generated config).

Dependency facts (checked on the registry, 2026-11-16): `chrome-devtools-mcp@1.13.0` is real and
Google-published (SLSA provenance attestation, Apache-2.0, `engines.node` `^20.19.0 || ^22.12.0 ||
>=23` — our Node 26.13.0 satisfies it). It is **not** vendored: 16 MB unpacked and its install pulls
puppeteer's Chromium. Follow upstream's approach — the app resolves a user-installed server and
passes it as `CODE_DESKTOP_DEVTOOLS_MCP_SERVER`; the bridge only wires the entry. Our tree already
has the preview side (`preview-service.cjs` and 10 more preview modules), so only the proxy layer is
missing.

## Larger upstream evolution (not an increment — scope separately)

Upstream's 2.x OpenCode adapter is a **21-module directory** (`harness/.../src/v2/`: account, api,
asks, catalog, claude, config, db, events, extensions, history, live, plugin, review, rules,
sandbox, server, session, threads, turns, usage) — ~350 KB. Ours is a single `v2.js` stage-C
translation. Porting that is a project of its own (auth/accounts, extensions, review), not an
increment; it also drags upstream's OpenCode 2.2.5 pin and its macOS assumptions.
