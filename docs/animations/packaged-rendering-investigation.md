# Packaged Rendering Investigation

Scope: why the installed Windows release of Agentic Studio (crab/pet, landing background texture, thinking/working-line animation, especially after Chat <-> Code switches) could render static or stop animating, and proof that the rebuilt installed release animates like development.

Result: **the rebuilt 0.2.188 installed executable passes the packaged animation smoke (26/26 checks).** The failure was not an ASAR path or missing-asset problem. It was a set of renderer animation lifecycle/ownership defects that production startup, lazy-chunk loading, window visibility/focus transitions, and mode-switch remounts exercised.

Related documents: `docs/animations/lifecycle.md`, `docs/animations/performance-audit.md`, `docs/animations/rendering-investigation.md`, `docs/animations/optimization-report.md`.

---

## 1. Exact targets and artifacts

### Rebuilt installer used for the clean install

| Item | Value |
| --- | --- |
| Installer | `C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\releases\Agentic-Studio-0.2.188-win32-x64-setup.exe` |
| Installer size | 311,241,196 bytes |
| Installer SHA-256 | `F4B570FFEFC694486809E248CAF88C7691A00B3AB2A4BFC853826008F89C90DF` |
| Install method | NSIS silent install with `/S /D=C:\Users\SHUBHAM\AppData\Local\Temp\opencode\installed-0.2.188-final` |
| Install directory | `C:\Users\SHUBHAM\AppData\Local\Temp\opencode\installed-0.2.188-final` |
| Installed executable | `C:\Users\SHUBHAM\AppData\Local\Temp\opencode\installed-0.2.188-final\Agentic Studio.exe` |
| Installed executable size | 246,266,880 bytes |
| Installed executable SHA-256 | `7697CABC752B190A06483CC9A974D56B5AAB56B07E5365036030FB27C7569E75` |
| Installed ASAR | `C:\Users\SHUBHAM\AppData\Local\Temp\opencode\installed-0.2.188-final\resources\app.asar` |
| Installed ASAR size | 49,268,429 bytes |
| Installed ASAR SHA-256 | `6F4CE239A32659C93C38083117B87A50CBE43B70F18496CD3C1B677B04F33FF8` |
| Packaged app version | 0.2.188 (from packaged desktop preflight reading `app.asar`) |
| Electron / Chromium | Electron 44.4.3 / Chrome 152.0.7977.130 |
| Unpacked staged build | `C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\releases\Agentic Studio-win32-x64\Agentic Studio.exe` |

`apps/desktop/dist/build-info.json` still reports 0.2.187; the authoritative packaged version is the `package.json` inside `app.asar`, verified as 0.2.188 by preflight and by the live `app.getVersion()` comparison capture.

### Before-fix installed reproduction limitation

A direct "before fix" run of the installed 0.2.187 release was not possible:

- `releases\Agentic-Studio-0.2.187-win32-x64-setup.exe` is corrupt/unopenable as an NSIS archive.
- The valid 0.2.187 portable ZIP fails to initialize in this environment (`initialize timed out` / `Connection to Codex lost`), so the pet/landing/thinking surfaces never mount.
- The fixed 0.2.188 installer was rebuilt and installed cleanly; there is no pre-fix 0.2.188 installed binary to A/B against.

The root cause below is therefore established from the pre-fix source, controlled-DOM lifecycle tests, and the dev/unpacked/installed comparison after the source fixes, not from an installed before/after capture.

---

## 2. Target comparison: dev vs unpacked vs installed

Comparison capture: `C:\Users\SHUBHAM\AppData\Local\Temp\opencode\comparison.json`. Each target loaded Code Home in an isolated temp profile through CDP with a visible, focused window, then sampled pet/landing/rAF behavior for about 1.8 seconds.

### Runtime paths, packaging, and environment

| Field | Dev | Unpacked packaged | Installed packaged |
| --- | --- | --- | --- |
| Executable | `apps\desktop\node_modules\electron\dist\electron.exe` | `releases\Agentic Studio-win32-x64\Agentic Studio.exe` | `%TEMP%\opencode\installed-0.2.188-final\Agentic Studio.exe` |
| `cwd` | `...\apps\desktop` | `...\releases\Agentic Studio-win32-x64` | `...\installed-0.2.188-final` |
| `app.isPackaged` | `false` | `true` | `true` |
| `app.getAppPath()` | `...\apps\desktop` | `...\Agentic Studio-win32-x64\resources\app.asar` | `...\installed-0.2.188-final\resources\app.asar` |
| `process.resourcesPath` | `...\apps\desktop\node_modules\electron\dist\resources` | `...\Agentic Studio-win32-x64\resources` | `...\installed-0.2.188-final\resources` |
| Main entry | `electron` (dev Electron loader) | `...\resources\app.asar\electron\main.cjs` | `...\resources\app.asar\electron\main.cjs` |
| Renderer URL | `http://127.0.0.1:4319/` | `file:///.../resources/app.asar/dist/index.html` | `file:///.../resources/app.asar/dist/index.html` |
| Module/script paths | `http://127.0.0.1:4319/src/...`, Vite dev assets | bundled `file:///.../app.asar/dist/assets/*.js` | bundled `file:///.../app.asar/dist/assets/*.js` |
| Stylesheets | 141 injected/link sheets under Vite dev | 5 valid linked bundled sheets + 2 pre-existing missing CSS links | 5 valid linked bundled sheets + 2 pre-existing missing CSS links |
| Entry script | Vite ESM graph | `.../dist/assets/index-CQQcFZtF.js` | `.../dist/assets/index-CQQcFZtF.js` |
| Landing lazy chunk | dev module `generated/landing-texture/layer.mjs` | `.../dist/assets/layer-CaZn9Eim.js` | `.../dist/assets/layer-CaZn9Eim.js` |
| Lottie player / asset | `public/reference/lottie-player.js`, `public/reference/clawd-laptop.json` | `.../dist/assets/lottie-player-DKYSrIct.js`, `.../dist/reference/clawd-laptop.json` | same paths inside installed `app.asar` |
| `preload` webPreferences | `contextIsolation:true, sandbox:true, nodeIntegration:false, webSecurity:true` | identical | identical |
| Desktop preload exposed keys | `call, appearance, setFileEditDirty, onFileAutosaveFlush, pathForFile, onEvent, terminal` | identical | identical |
| Key env | `CODE_DESKTOP_DEV_URL=http://127.0.0.1:4319`, `CODE_DESKTOP_DATA=<temp>`, `ELECTRON_ENABLE_LOGGING=1` | `CODE_DESKTOP_DEV_URL=null`, `CODE_DESKTOP_DATA=<temp>`, `CODE_DESKTOP_CORE=null`, `CODE_DESKTOP_OFFSCREEN_LAUNCH=null`, `ELECTRON_ENABLE_LOGGING=1` | same as unpacked |
| GPU / WebGL | ANGLE Intel UHD Graphics D3D11, WebGL2, WebGL enabled, compositing enabled | identical | identical |
| Landing canvas | 1144 x 992 backing, 915 x 794 CSS, `data-state="moving"`, WebGL2 context present/not lost | identical dimensions/state | identical dimensions/state |
| Fonts / images / animation resource entries | 26 font face entries, loaded fonts status, 0 images, 0 animation resource performance entries | identical | identical |
| `app.asar` members checked | n/a | contains `dist/assets/index-CQQcFZtF.js`, `dist/assets/layer-CaZn9Eim.js`, `dist/assets/lottie-player-DKYSrIct.js`, `dist/reference/clawd-laptop.json`, `dist/reference/lottie-player.js` | installed `app.asar` contains the same members (1,440 entries total) |

### Animation behavior and errors

| Metric (about 1.8 s capture) | Dev | Unpacked packaged | Installed packaged |
| --- | --- | --- | --- |
| Pet slot/SVG | 1 / 1, `data-ready`, opacity 1 | 1 / 1, `data-ready`, opacity 1 | 1 / 1, `data-ready`, opacity 1 |
| Pet changed | yes | yes | yes |
| Pet mutation samples (`behavior.petMutations`) | 150 | 115 | 126 |
| Sampled pet full-HTML hashes (`sampleHashes`) | 9 | 13 | 13 |
| Landing layers / canvases | 1 / 1 | 1 / 1 | 1 / 1 |
| Landing draws during capture (`behavior.landingDraws`) | 40 | 218 | 218 |
| Landing canvas state | `moving` | `moving` | `moving` |
| rAF fired during capture | 395 | 518 | 518 |
| `hidden:false`, `focus:true` | yes | yes | yes |
| JS policy/console errors | 0 | 0 | 0 |
| Exceptions | 0 | 0 | 0 |
| Failed resource requests | 0 | 2 pre-existing missing CSS links | 2 pre-existing missing CSS links |

The two packaging-only log/network errors are unchanged pre-existing `<link>` tags to `/assets/legacy-utilities.css` and `/assets/current-chat/layout.css` that resolve as `file:///C:/assets/...` and do not exist in `public/assets` or `dist/assets`. They are not animation assets, do not affect animation/WebGL/Lottie loading, and were intentionally left unchanged to keep scope narrow. The packaged smoke explicitly allowlists only these two exact URLs and fails on every other resource/log error.

Conclusion from the comparison: after the fixes, all three targets animate, including the installed executable. Development and installed packaged behavior now agree on all animation surfaces; the only persistent difference is the expected URL/base-path and dev-vs-bundled stylesheet/module layout, plus the two pre-existing missing CSS links.

---

## 3. Root cause

### What it was not

- It was not a packaging/ASAR resolution failure: the installed renderer, main entry, preload, landing lazy chunk, Lottie player, pet JSON, and fonts all load from inside `app.asar`. There are no failed animation/Lottie/chunk requests in any target.
- It was not missing WebGL: the installed app has WebGL2 through ANGLE on Intel UHD Graphics D3D11, a live canvas, and active draw calls.
- It was not reduced motion being enabled by default or global CSS disabling animations: the installed app has `htmlReduce=null`, `localMotion=system`, OS reduced-motion `false`, and animates normally after fixes.
- It was not the Spark static glyph inside a status shell: the primary Code thinking/working animation is the working-line/WAAPI activity animation, confirmed running in the installed smoke.

### Actual defects (latent in dev, exposed by packaged runtime lifecycles)

The packaged failure was caused by several coupled renderer lifecycle defects:

1. **Pet/crab playback was driven by an explicit completion callback instead of Lottie's native loop.**
   - Pre-fix `source-pet.jsx` created Lottie with `loop: false` and restarted it only from a `complete` listener calling `goToAndPlay(0, true)` when `listeningLoop && !document.hidden`.
   - There was no `visibilitychange` pause/resume path and no guard for starting hidden; `autoplay` was enabled based only on reduced motion. A window that was hidden/minimized/occluded during load or a remount could pause or finish with no reliable resume, leaving the sprite frozen. Rapid mode changes also raced listener/instance teardown and the explicit restart.
   - Fix: Lottie's native `loop` and `autoplay` are the single source of truth, synchronized with `listeningLoop` and shared reduced motion; hidden documents pause on visibility loss and resume/restart on visibility return; `DOMLoaded` listener is removed on cleanup; cleanup destroys the instance. The shared `useReducedMotion` store now covers OS media plus in-app attributes/events.

2. **Landing texture did not survive the real hide/reveal and WebGL context lifecycle.**
   - Pre-fix `layer.mjs` latched its initial `shown` value (`useState(shown)`): if the layer first mounted hidden (production's startup/visibility and remount timing), it could stay permanently not-created; if hidden before ready, the hide effect destroyed the renderer and the latched state never recreated it.
   - On `webglcontextlost`, the old handler tore down the renderer but did not call `preventDefault()`, registered no `webglcontextrestored` handler, and had no recreation path, so a lost context stayed permanently blank/static.
   - `landing-texture-performance.mjs`'s `redraw()` could force a draw while hidden/blurred because it lacked the frame-loop's `drawable()` guard.
   - Fixes: create the texture on first reveal; keep and stop/resume the renderer across hide/show instead of destroying it; prevent default on context loss, tear down cleanly, and register a one-shot restore callback that recreates the renderer/canvas via a generation key; guard `redraw()` with the same dead/hidden/focus check as the frame loop; preserve a single rAF loop and listener cleanup.

3. **Working-line activity mark carried stale module-global state across mode switches/remounts, and ignored the in-app motion setting.**
   - Generated `activity-mark.mjs` stored animation state in module-level `M` without an owner check. Cleanup from a stale/previous instance after Chat -> Code remounts could clear or overwrite the live instance's state, contributing to incorrect/frozen thinking animation after switching. Generated `media-query.mjs` also only observed the OS `prefers-reduced-motion` query, not the in-app `data-reduce-motion` setting.
   - Fix: use the shared reduced-motion store in `activity-mark.mjs`, add owner-guarded cleanup so only the owning effect clears `M`, and extend `media-query.mjs` to read `html[data-reduce-motion="true"]` / `data-local-motion="reduce"` and subscribe to `local-motion-change` plus a root-attribute `MutationObserver` that disconnects on unsubscribe. Extractor patches and generated manifests were updated to keep generated modules and manifests aligned.

4. **Reduced-motion CSS coverage was incomplete for some preview-pane animations.**
   - `source-preview-pane.css` lacked OS/in-app reduced-motion rules for `.spv-receipts-popover` and in-app rules for `.spv-takeover` / `.spv-takeover-mark span`. Targeted rules were added (no blanket `* { animation: none }`).

These defects are lifecycle/ownership issues, not environment/path issues: development's long-lived visible window and hot module loading rarely hit the hidden-before-ready, minimized/occluded fetch, context-loss, and repeated remount orderings that the installed packaged app exercised.

Chat thinking's model/store itself already used external-store subscriptions and clock cleanup; its lifecycle/remount behavior is now covered by `tests/chat-thinking.test.mjs`, and its zh-CN duration keys were completed.

---

## 4. Changed files and fixes

### Modified tracked files (12)

| File | Purpose |
| --- | --- |
| `apps/desktop/src/source-pet.jsx` | Native Lottie loop/autoplay, visibility pause/resume, shared reduced motion, DOMLoaded cleanup, listener/instance cleanup. |
| `apps/desktop/src/landing-texture-performance.mjs` | Split `drawable()` from `allowed()`; `redraw()` respects dead/hidden/blurred state. |
| `apps/desktop/src/generated/landing-texture/layer.mjs` | Deferred create on first reveal, stop/resume retained renderer, context-loss `preventDefault`, one-shot restore with renderer recreation, cleanup. |
| `apps/desktop/src/generated/landing-texture/manifest.json` | Updated module hash for patched `layer.mjs`. |
| `apps/desktop/scripts/extract-landing-texture.mjs` | Asserted host patch transform and manifest hashing for the layer lifecycle/context fixes. |
| `apps/desktop/src/generated/working-line/activity-mark.mjs` | Shared reduced-motion store and owner-guarded module-global `M` cleanup. |
| `apps/desktop/src/generated/working-line/media-query.mjs` | In-app reduced-motion attribute/event/MutationObserver support for the reduced-motion query. |
| `apps/desktop/src/generated/working-line/manifest.json` | Updated hashes for patched activity-mark/media-query modules. |
| `apps/desktop/scripts/extract-working-line.mjs` | Asserted host patches for activity-mark/media-query and manifest updates. |
| `apps/desktop/src/source-preview-pane.css` | OS + in-app reduced-motion rules for preview-pane takeover/popover animations. |
| `apps/desktop/electron/i18n/zh-CN/session.mjs` | Missing zh-CN thought-duration translations exercised by chat-thinking tests. |
| `apps/desktop/package.json` | Added `smoke:animation` script. |

### Added untracked files

| File | Purpose |
| --- | --- |
| `apps/desktop/scripts/packaged-animation-smoke.mjs` | Installed/packaged animation smoke over CDP using isolated profile + deterministic fixture; verifies pet/landing/thinking/reduced-motion/window lifecycle/mode switches/cleanup/errors and captures screenshots. |
| `apps/desktop/tests/packaged-animation-smoke.test.mjs` | Unit tests for CLI parsing, allowlist, packaged discovery, fixture profile/wrapper, and fixture streaming. |
| `apps/desktop/tests/fixtures/codex-animation-server.cjs` | Minimal isolated app-server protocol fixture supporting initialize/model/account/threads/turns and `fixture:hold` / `fixture:complete`; no production dependencies added. |
| `apps/desktop/tests/chat-thinking.test.mjs` | Chat thinking model/surface lifecycle, mode switch, new session, stale clocks, zh-CN durations. |
| `apps/desktop/tests/working-line.test.mjs` | Working-line manifest/import gate, status/model states, reduced-motion adapter/media query, owner state, mode clock. |
| `apps/desktop/tests/landing-texture-performance.test.mjs` | Viewport/DPR cap, single loop, hidden/blur/visibility gating, `redraw` guard, listener cleanup. |
| `apps/desktop/tests/landing-texture-host.test.mjs` | Host gate/reveal/split/mode/session/reduced motion, WebGL unavailable, layer lifecycle/context restore/rapid unmount, lazy chunk seam. |
| `apps/desktop/tests/reduced-motion-css.test.mjs` | PostCSS audit for OS + in-app reduced-motion coverage across renderer stylesheets. |
| `apps/desktop/tests/spark-sprite-model.test.mjs` | Spark sprite frame/timing/aspect/reduced-motion/static fallback tests. |
| `apps/desktop/tests/fixtures/controlled-dom.mjs` | Controlled DOM/clock/observer/media/canvas test harness. |
| `docs/animations/performance-audit.md` | Pre-change audit and baseline. |
| `docs/animations/rendering-investigation.md` | Rendering/lifecycle and reference comparison analysis. |
| `docs/animations/optimization-report.md` | Optimization changes and verification report. |
| `docs/animations/packaged-rendering-investigation.md` | This report. |

No files were deleted. No commits or pushes were made.

### Path/lifecycle behavior preserved

- No ASAR weakening, no source copied into the installer, no animation assets added, no dependencies added.
- No forced CSS animations or `!important` overrides; no global rAF loop; reduced motion remains honored (OS and in-app).
- Landing layer remains lazy-loaded (`layer-CaZn9Eim.js`), host reveal timing/opacity transitions remain, pet assets/classes remain unchanged, and the existing two missing CSS links were untouched.

---

## 5. Commands and verification

### Build / package / install (performed earlier in this investigation)

```powershell
# from the repository root, in apps/desktop as applicable
npm run build
npm run package:win
# clean install of the rebuilt installer
& "C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\releases\Agentic-Studio-0.2.188-win32-x64-setup.exe" /S /D=C:\Users\SHUBHAM\AppData\Local\Temp\opencode\installed-0.2.188-final
```

Packaged preflight confirmed `app.asar` version 0.2.188, required entries, native computer-use presence, and Electron version. All Agentic Studio processes were checked/closed before installed tests.

### Installed animation smoke (final acceptance run)

```powershell
tasklist /FI "IMAGENAME eq Agentic Studio.exe" /FO CSV /NH
node apps/desktop/scripts/packaged-animation-smoke.mjs `
  --exe "$env:TEMP\opencode\installed-0.2.188-final\Agentic Studio.exe" `
  --report "$env:TEMP\opencode\smoke-report.json" `
  --screenshots "$env:TEMP\opencode\smoke-shots"
```

- Result: **PASS**, 26/26 checks, `failedChecks: []`.
- Report: `C:\Users\SHUBHAM\AppData\Local\Temp\opencode\smoke-report.json`.
- Screenshots: `C:\Users\SHUBHAM\AppData\Local\Temp\opencode\smoke-shots\01-code-home.png`, `02-thinking.png`, `03-after-thinking-teardown.png`, `04-chat.png`, `05-code-after-cycle.png`, `06-new-session-after-switch.png`.
- The smoke launched the installed exe with an isolated temp profile, minimal fixture (`CODEX_BINARY` pointing to a `.cmd` wrapper around `tests/fixtures/codex-animation-server.cjs`, `CODEX_HOME` inside the profile), `CODE_DESKTOP_DATA` in the profile, `OPENCLAUDE_DISABLE_DEEP_LINKS=1`, `ELECTRON_ENABLE_LOGGING=1`, and CDP args `--remote-debugging-port=<free> --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling` (harness-only to keep the automated window non-occluded; no app code changed). The visible/focused checks used native `ShowWindow`/`SetWindowPos`/`SetForegroundWindow` plus `Page.bringToFront`.

### Smoke checks and installed evidence

All 26 checks passed: `rendererReady`, `packagedFileUrl`, `visibleAndFocused`, `petMountedOnce`, `petMoving`, `landingCanvasActive`, `initialVisualChanged`, `repeatedChatCodeNoFreeze`, `repeatedChatCodeNoDuplicateInstances`, `newSessionAfterSwitchAnimates`, `reducedMotionStopsDecorativeAnimations`, `restoredMotionResumesAnimations`, `windowMinimizeRestoreResumes`, `windowHideShowResumes`, `windowResizeKeepsAnimating`, `thinkingVisible`, `thinkingAnimated`, `thinkingVisualChanged`, `thinkingTornDown`, `thinkingNoDuplicateInstances`, `thinkingAnimationsStopped`, `noLeakedRafAfterTeardown`, `noRuntimeExceptions`, `noConsoleErrors`, `noResourceErrors`, `noDiagnosticsErrors`.

Key installed evidence from the report:

- **Startup/home**: renderer URL `file:///.../installed-0.2.188-final/resources/app.asar/dist/index.html`; `hidden:false`, `focus:true`, viewport 1202 x 802.
- **Initial pet**: 1 slot, 1 SVG, `data-ready`, opacity 1, 106 SVG mutations and 10 distinct hashes in a 1200 ms sample.
- **Initial landing**: 1 layer, 1 pane, 1 canvas, `data-landing-texture="canvas"`, 1144 x 992 backing, state `moving`, 28 draw calls in 1200 ms; 334 rAF callbacks fired; initial screenshot hashes differed.
- **Three repeated Chat <-> Code cycles**:
  - Chat each cycle: surface `chat`, pet slots 0, pet SVGs 0, landing canvas 0 (no duplicate hidden instances).
  - Code each cycle: surface `code`, 1 pet slot, 1 SVG, 1 landing layer/canvas, zero duplicates; pet mutations 106 / 94 / 94 and landing draws 32 / 48 / 120 in 1000 ms samples (all animating).
- **New session after switch**: surface `code`, 1 pet slot/SVG, pet hash changed with 106 mutations, 1 landing layer/canvas drawing 28 calls, screenshot `06` captured.
- **Reduced motion on Code home**: in-app reduced motion toggled on -> pet remounted but did not change (`petMutations:0`, no SVG mutation), landing draws 0, rAF fired delta 0, DOM/canvas kept; toggled off -> pet changed (135 mutations), landing draws 30, rAF fired 348. This proves the in-app setting is honored and resumes.
- **Window lifecycle**:
  - Minimized: `hidden:true, focus:false`; restored to `hidden:false, focus:true`; pet moved and landing drew 4 calls.
  - Hidden: `hidden:true, focus:false`; shown/focused again; pet moved and landing drew 24 calls.
  - Resize to 946 x 694 inner viewport: landing canvas resized to 824 x 864, pet moved, 22 draws; resize to 767 x 408: canvas 600 x 512, pet moved, 22 draws.
- **Thinking/working line**: fixture `fixture:hold` turn streamed; `busyCount=1`, `workingLineCount=1`, `turnWorking="true"`; WAAPI `cds-working-dot` (1400 ms) and `translateY` animation (~333.333 ms) were running and `currentTime` advanced; 4 samples, 3 animated; screenshots `02-thinking.png` differed. Held turn completed after 1366 ms; teardown showed `turnWorking:"false"`, `busyCount:0`, `markCount:0`, no running animations (`otherAnims=[]`), 73 WAAPI animations cancelled, active rAF count 0, no new rAF stacks versus baseline (the baseline had 2 active home-screen rAF stacks; after opening the session and finishing thinking, 0 active rAF stacks remained), and no diagnostics errors.
- **Errors**: 0 runtime exceptions, 0 console errors, 0 diagnostics errors, 0 unexpected log/network errors. Only the 2 pre-existing missing CSS links were recorded as allowed resource errors.

### Tests and static checks (final)

```powershell
node --test apps/desktop/tests/packaged-animation-smoke.test.mjs apps/desktop/tests/chat-thinking.test.mjs apps/desktop/tests/working-line.test.mjs apps/desktop/tests/landing-texture-host.test.mjs apps/desktop/tests/landing-texture-performance.test.mjs apps/desktop/tests/reduced-motion-css.test.mjs apps/desktop/tests/spark-sprite-model.test.mjs
git diff --check
node --check apps/desktop/scripts/packaged-animation-smoke.mjs
node --check apps/desktop/tests/fixtures/codex-animation-server.cjs
node --check apps/desktop/scripts/extract-landing-texture.mjs
node --check apps/desktop/scripts/extract-working-line.mjs
```

- Focused animation + smoke unit suites: **59 tests, 55 pass, 0 fail, 4 skipped**. The 4 skips are explicit reference-snapshot/extractor/CSS-cascade checks whose reference artifacts are absent locally.
- `git diff --check`: clean.
- `node --check`: passed for the smoke script, fixture, and both extractors. `source-pet.jsx` was not checked with `node --check` because `node --check` does not parse JSX; its behavior is covered by tests and the production build.
- Full `npm test` earlier had 5 pre-existing failures in `apps/desktop/tests/preview-service.test.mjs` unrelated to animation (address validation wording, Windows symlink EPERM cases, preview server-tab process cleanup, port-held assertion); those remain unchanged and outside this scope.
- Installed verification cleanup: no `Agentic Studio.exe` processes remained after the smoke; temp smoke profiles (`agentic-animation-smoke-*`) and comparison profiles (`agentic-compare-*`) were removed. The clean test install directory, smoke report JSON, screenshots, and comparison JSON remain under `%TEMP%\opencode` as evidence.

---

## 6. Limitations and remaining risk

- No installed before-fix A/B capture exists (0.2.187 installer corrupt; portable 0.2.187 failed initialization). The cause is established from source/controlled-DOM tests and the post-fix installed proof, not from a captured pre-fix installed failure.
- Automated visual checks are screenshot-hash differences plus DOM/canvas state; they do not judge aesthetic frame pacing or subjective smoothness. Manual QA below remains appropriate for human visual confirmation.
- Windows native occlusion was disabled for the automated harness window via Chromium flags and the window was explicitly shown/foregrounded. This reflects how animation behaves in a visible focused window, which is the stated acceptance condition; it does not claim animations advance while occluded (the app intentionally pauses hidden/blurred animation).
- The installed smoke drives a minimal local fixture server instead of a signed-in live account; it proves renderer animation lifecycle and protocol-driven thinking/working-line rendering, not provider behavior.
- Reference snapshot/prettier/playwright artifacts are absent locally, so 4 reference-only checks remain explicitly skipped; extractor patches are pinned by manifests and source assertions.
- The two pre-existing missing CSS link requests remain in packaged builds (not animation assets); they are reported as allowed only for those exact URLs.

---

## 7. Manual QA checklist (installed build)

1. Launch `C:\Users\SHUBHAM\AppData\Local\Temp\opencode\installed-0.2.188-final\Agentic Studio.exe` (or install `releases\Agentic-Studio-0.2.188-win32-x64-setup.exe` to a clean folder). Confirm Code Home loads with no renderer console exceptions.
2. On Code Home, wait ~3 s: landing texture fades in, canvas is inside the pane behind the card/composer, does not intercept clicks, and visibly moves; crab/pet loops continuously.
3. Switch Chat -> Code -> Chat -> Code several times: each Code return remounts exactly one pet and one landing canvas (no duplicates or blank areas); pet and texture animate immediately after the reveal delay, and Chat shows no pet/landing canvas.
4. Start a new session after switching and send a message: thinking/working line and Spark activity animate while working, then stop cleanly and leave no lingering animations or duplicate working-line rows after completion.
5. Settings -> Motion -> Reduce: decorative pet/landing/working-line/preview-pane motion stops; restore motion: animations resume. Repeat with OS reduced-motion if available.
6. Minimize/restore, hide/show from taskbar, blur/focus another app, and resize the window (including across DPI/monitor scaling): animations pause while hidden/blurred and resume on return; landing canvas resizes without overflow; no duplicate loops/listeners.
7. Open/close split view and switch modes repeatedly; landing hides when split/open session and returns on Code Home.
8. Quit completely and confirm no `Agentic Studio.exe` processes remain; repeat launch once to confirm clean startup.
