# Animation System Optimization Report

Scope: approved animation lifecycle and performance fixes for Agentic Studio — crab/pet, landing background texture, Chat thinking indicator, Code working line, and Spark. All behavior and assets come from the local repo and reference source at `D:\OpenClaudeDesktop-reference\new-2.42304.0`. No animation dependency, animation asset download, provider/API behavior, chat/code execution, IPC/preload contract, window/branding behavior, or unrelated layout was changed.

Related documents: `docs/animations/lifecycle.md`, `docs/animations/performance-audit.md`, `docs/animations/rendering-investigation.md`.

Branch: `main`. All changes are uncommitted; no commit or push was performed.

---

## 1. Changed and removed files

### Changed (tracked)

| File | Change summary |
| --- | --- |
| `apps/desktop/src/source-pet.jsx` | Replaced local dual-lock loop (`loop:false` + `complete` restart) with single Lottie loop control; shared `useReducedMotion` (OS + in-app `data-reduce-motion`/alias); visibility pause/resume; removes `DOMLoaded` listener on cleanup; preserves replay token/click restart and local pet markup/classes. |
| `apps/desktop/src/landing-texture-performance.mjs` | Split `drawable()` (alive, visible, focused) from `allowed()` (running + drawable + option guard); `redraw()` now uses `drawable()`, blocking forced draws while hidden/blurred/dead. |
| `apps/desktop/src/generated/landing-texture/layer.mjs` | Applied via extractor patch: `webglcontextlost` calls `preventDefault()`, tears down, registers one-shot `webglcontextrestored`; restore notifies React layer to destroy and recreate the renderer/canvas; `Me` creates texture on first reveal, keeps it while hidden (stopped), resumes on show, and remounts on restore generation. |
| `apps/desktop/scripts/extract-landing-texture.mjs` | Added asserted `applyLayerPatches()` host-fix transform and applied it to emitted `layer.mjs`; logic mirrors the generated file byte-for-byte. |
| `apps/desktop/src/generated/working-line/activity-mark.mjs` | Applied via extractor patch: `H()` now uses `Nm` shared reduced-motion store (OS + in-app attribute/event); owner-guarded module-global `M` cleanup so stale/unowned cleanup cannot clear live state across mounts/mode switches. |
| `apps/desktop/src/generated/working-line/media-query.mjs` | Applied via extractor patch: for the reduced-motion query, `Di` reads OS media plus `data-reduce-motion`/`data-local-motion`, listens to `local-motion-change`, and observes root attribute mutations with a disconnected-on-unsubscribe `MutationObserver`. |
| `apps/desktop/scripts/extract-working-line.mjs` | Added asserted host patch list for `activity-mark.mjs` and `media-query.mjs`, preserving the existing local retry/fallback-dot patch and updating manifest hashes. |
| `apps/desktop/src/generated/landing-texture/manifest.json` | Updated `layer.mjs` SHA-256 after patch. |
| `apps/desktop/src/generated/working-line/manifest.json` | Updated `activity-mark.mjs` and `media-query.mjs` SHA-256 after patch. |
| `apps/desktop/src/source-preview-pane.css` | Added OS and in-app reduced-motion rules for `.spv-receipts-popover`, and in-app rules for `.spv-takeover` / `.spv-takeover-mark span`. |
| `apps/desktop/electron/i18n/zh-CN/session.mjs` | Added four zh-CN duration translations (`Thought for {minutes}m {seconds}s`, `Thought for {minutes}m`, `Thought for {hours}h {minutes}m`, `Thought for {hours}h`) to mirror reference keys exercised by the adapted chat-thinking test. |

### Added (untracked)

| File | Purpose |
| --- | --- |
| `apps/desktop/tests/chat-thinking.test.mjs` | Chat thinking model/surface lifecycle, mode switch, new session, stale clocks, restart, zh-CN duration keys. |
| `apps/desktop/tests/working-line.test.mjs` | Working-line manifest/import gate, status states, retry/spawn/tasks/model/morph, reduced-motion adapter/media query/count tween, activity-mark owner state, mode clock. |
| `apps/desktop/tests/landing-texture-performance.test.mjs` | Landing viewport/DPR cap, single frame loop, hidden/blur/visibility gating, `redraw` guard, duplicate loop/listener cleanup. |
| `apps/desktop/tests/landing-texture-host.test.mjs` | Local host mount/gate AST, SSR, controlled-DOM gate/reveal/split/mode/session/reduced-motion, WebGL unavailable, layer lifecycle/resize/context loss+restore/rapid unmount, build seam/lazy layer. |
| `apps/desktop/tests/reduced-motion-css.test.mjs` | PostCSS audit of every renderer stylesheet for OS + in-app reduced-motion coverage. |
| `apps/desktop/tests/spark-sprite-model.test.mjs` | Spark sprite frame/timing/aspect/reduced-motion/static fallback model tests. |
| `apps/desktop/tests/fixtures/controlled-dom.mjs` | Shared controlled DOM/clock/observer/media/canvas test harness for React client animation lifecycle tests. |
| `docs/animations/performance-audit.md` | Pre-change audit with baseline evidence and prioritized recommendations. |
| `docs/animations/rendering-investigation.md` | Post-change rendering/lifecycle investigation and reference comparison. |
| `docs/animations/optimization-report.md` | This report. |

### Removed

No files were removed or deleted. No animation source, generated module, public reference asset, or test fixture was deleted.

---

## 2. Removal safety analysis

- `git diff --diff-filter=D --name-only HEAD` returned no deleted files.
- Static graph analysis from `src/main.jsx` (Rolldown AST parse, following static imports and lazy `import()` edges):
  - 1,927 statically reachable modules; 348 additional lazy-only modules.
  - 0 unresolved relative imports.
  - 0 unreachable modules among `src/generated/landing-texture/*` and `src/generated/working-line/*`.
  - `src/generated/landing-texture/host.mjs` is statically reachable; `layer.mjs` is lazy-only through `host.mjs`'s `import("./layer.mjs")`, as intended.
  - `src/landing-texture-performance.mjs` is lazy-only (imported by the lazy layer).
- `node --check` passed for both modified extractors and all modified generated/source JS modules.
- Existing local do-not-remove constraints were preserved:
  - `public/reference/clawd-laptop.json`, `public/reference/lottie-player.js`, and `public/reference/*` assets remain and are still copied by `scripts/prepare-ui.mjs` / used by pet.
  - `generated/working-line/activity-sprites.mjs` local retry/fallback-dot behavior and `working-line-sheet-retry.mjs` remain; manifests hash the changed modules.
  - Generated landing public exports remain unchanged except the patched functions.
  - `docs/animations/lifecycle.md` remains unchanged.
- Therefore no deletion is justified or proposed.

---

## 3. Reference files used

Reference tree: `D:\OpenClaudeDesktop-reference\new-2.42304.0`. No reference-only animation assets were downloaded or added.

| Reference file(s) | Use |
| --- | --- |
| `app/src/source-pet.jsx` (lines 37-42, 49, 54) | Confirmed single `loop: listeningLoop && !reduceMotion` control and no `complete` listener; local pet assets/classes kept. |
| `app/src/generated/landing-texture/*` (`host.mjs`, `layer.mjs`, `background-animation.mjs`, `timing.mjs`, `manifest.json`, etc.) | Parity source for generated bindings; local patch only in `layer.mjs` `je`/`Me` context-loss/restore and reveal lifecycle. |
| `app/src/landing-texture-performance.mjs` | Source for viewport/DPR and frame-loop behavior; local `redraw` drawable guard added. |
| `app/src/source-landing-texture-adapters.jsx`, `use-reduced-motion.js` | Local adapter seam and shared live reduced-motion store semantics. |
| `app/src/generated/working-line/*` (`activity-mark.mjs`, `media-query.mjs`, `shared-frame.mjs`, `activity-sprites.mjs`, `manifest.json`, etc.) | Source for generated working-line components and shared `Nm` reduced-motion store; local patch adds in-app motion + owner-guarded module state while preserving local retry patch. |
| `app/src/source-working-line.jsx`, `source-working-line-adapters.jsx`, `working-line-model.mjs`, `source-transcript-status.jsx`, `transcript-runtime-stats.mjs` | Parity source for working-line integration, model, and clocks. |
| `app/src/chat-thinking-model.mjs`, `chat-thinking-surface.mjs`, `source-transcript-status.jsx`, `source-spark.jsx`, `spark-sprite-model.mjs`, `spark-thinking.json` | Chat thinking and Spark source/model parity. |
| `app/tests/chat-thinking.test.mjs`, `working-line.test.mjs`, `landing-texture-host.test.mjs`, `landing-texture-performance.test.mjs`, `reduced-motion-css.test.mjs`, `spark-sprite-model.test.mjs` | Reference test behavior adapted to local assertions/artifacts; snapshot-only/reference-snapshot-dependent checks explicitly skipped where local artifacts are absent. |
| `app/package.json` / reference translation keys | Confirmed zh-CN session duration keys mirrored in local `electron/i18n/zh-CN/session.mjs`. |

Reference installed snapshot chunks (`../reference/installed-2.42304.0-20261017/ion-dist/assets/v1`), reference `tools/node_modules/prettier`, `tools/node_modules/playwright`, and `tests/fixtures/transcript-css-cascade.mjs` are absent locally. Reference-only pinned-chunk/cascade tests are skipped with explicit reasons, and extractors were not executed. Extractor transforms were verified against generated files statically; manifests and tests validate module hashes and features.

---

## 4. Lifecycle and performance changes

### Crab / pet (`source-pet.jsx`)

- Single loop control via Lottie `loop` + `autoplay`; removed `complete` restart listener and duplicate loop mutation conflict.
- Shared `useReducedMotion()` honors both OS `prefers-reduced-motion` and in-app `html[data-reduce-motion="true"]` / `data-local-motion="reduce"` with live `local-motion-change` updates.
- Pauses while document hidden and resumes/stops correctly on visibility changes; replay token/click still restarts only when motion is allowed.
- Cleanup removes `DOMLoaded` listener, destroys the Lottie instance, clears refs and visibility listener.
- No per-frame React state; no layout animation; Lottie SVG asset and 80 px geometry unchanged.

### Landing background texture

- **Host/reveal:** 3000 ms reveal timer only schedules when visible; cancels while hidden; cleans timeout and visibility listener on unmount; async layer load guarded by live flag.
- **Frame loop:** one rAF loop; single `drawable()` guard (`!dead && !hidden && focused`) shared by `allowed()` and `redraw()`; stop/resume on visibility/focus/blur; late/stall sampling; destroy cancels frame and removes all three listeners; repeated `setRunning`/destroy does not duplicate loop/listeners.
- **Viewport/DPR:** DPR clamped to 1.5 and pixel area capped at `2_073_600`; CSS size derived from backing size / effective DPR; 60 fps and 30 s ripple budget configured.
- **WebGL lifecycle:** graceful unavailable path returns no canvas/frame/dataset; success creates canvas with low-power/fail-if-major-caveat/no-preserve; context loss prevents default, hides canvas, kills loop and tears down listeners/observers; one-shot restore listener recreates renderer/canvas through React layer; destruction calls `WEBGL_lose_context.loseContext()` and clears `data-landing-texture`.
- **Reduced motion:** host passes `animate: shouldAnimate && !shouldReduceMotion`; layer `setRunning(shown && animate)` stops the loop while static opacity transition remains. OS + in-app settings both observed.
- **Layer:** opacity transition (`transition-opacity`, no layout props); creation deferred until first shown; hidden-before-ready no longer prevents later recreation; 500 ms `onGone` timer cleared on show/unmount.

### Chat thinking indicator

- Live clock/reader store subscriptions release on stop/unmount; no per-frame React state; status identity includes session and `animationResetKey`; Chat/Code surface provider flips by mode.
- Finished task hold timer disposed on unmount.
- Added zh-CN duration translations matching reference keys; tests cover start/stop/mode switch/stale clocks/restart/new session.

### Code working line

- Adapter seam feeds shared reduced-motion semantics into generated `activity-mark.mjs`/`media-query.mjs`; in-app motion and OS motion both stop continuous mark/tween motion, with `local-motion-change` and root attribute observation.
- Owner-guarded module-global animation state prevents stale cleanup from clearing live state across remounts/mode switches; mode switches restart the clock.
- All listeners/media subscriptions/MutationObserver disconnect on cleanup; WAAPI animations cancelled and timers cleared.
- Existing local retry/fallback-dot patch preserved; manifests rehashed.

### Spark and CSS

- Spark unchanged: single WAAPI animation, finish listener removed, cancelled on cleanup, persona fallback timer cleared, shared reduced-motion, static fallback.
- Preview-pane CSS now covers all local keyframe animation/movement transitions for both OS and in-app reduce; targeted rules only, no blanket `* { animation: none }`, no new global `will-change`.

---

## 5. Verification results

### 5.1 Unit and animation tests

Command: `npm test` in `apps/desktop` (`node --test --test-concurrency=1 tests/*.test.mjs`).

- **194 tests, 185 pass, 5 fail, 0 cancelled, 4 skipped.**
- Baseline before changes: 140 tests, 135 pass, 5 fail (all pre-existing in `tests/preview-service.test.mjs`).
- Test delta: +54 tests, +50 passing, +4 skipped; no new failures.
- The 5 failures are unchanged pre-existing `preview-service.test.mjs` failures unrelated to animation:
  1. address validation message wording (`That isn’t a valid address.` vs `/session’s folder only/`),
  2–3. Windows symlink `EPERM` in preview-auto-verify and address-file-intent tests,
  4. `closing server tabs...` undefined `processes`,
  5. `ca80fca8d` port-held test `false !== true`.

Focused animation suites (`chat-thinking`, `working-line`, `landing-texture-performance`, `landing-texture-host`, `reduced-motion-css`, `spark-sprite-model`):

- **54 tests, 50 pass, 0 fail, 4 skipped** (all skips are explicit reference-snapshot/extractor/fixture-only checks):
  - 1 reference pinned-string check (reference snapshot absent),
  - 1 extractor `--check` parity check (reference snapshot + prettier/playwright absent),
  - 1 reference official chunk mount check (reference snapshot absent),
  - 1 reference CSS cascade fixture check (`transcript-css-cascade.mjs` and reference CSS snapshot absent).

Coverage includes: Chat/Code mode switches and new-session remount keys; thinking start/stop/mode switch/stale clock/restart; crab restart and lifecycle; working-line states, retry, spawn, reduced motion (OS + in-app), module state, mode clock; landing reveal gate, split view, hidden/mode/session, reduced motion, WebGL unavailable, DPR/pixel cap, hidden/focus pause, duplicate-loop prevention, resize, context loss/restoration, rapid mount/unmount and cleanup; CSS reduced-motion rules; Spark sprite model.

### 5.2 Static checks

- `git diff --check`: clean (no whitespace errors).
- `node --check` on modified extractors and generated/source JS: passed.
- Static import/dead-code analysis: 1,927 static modules, 348 lazy-only modules, 0 unresolved relative imports, 0 unreachable generated landing/working-line modules; details in §2.
- No files deleted.

### 5.3 Production build

Command: `npm run build` in `apps/desktop`.

- **Passed** (Vite/Rolldown production build completed; existing chunk-size and ineffective-dynamic-import warnings only, no build errors).
- `dist`: **852 files, 45,196,151 bytes** vs baseline **852 files, 45,194,996 bytes** (+1,155 bytes, +0.0026%).
- Largest asset: `dist/assets/index-CQQcFZtF.js` **11,014,090 bytes** vs baseline `index-DHeDRaFD.js` 11,013,669 bytes (+421 bytes).
- `dist/assets/lottie-player-DKYSrIct.js` remains a lazy chunk (167.59 kB).
- Both the standalone `npm run build` and the build inside `package:win` completed successfully with only the existing chunk-size / ineffective-dynamic-import warnings.

### 5.4 Packaging build and package sizes

Command: `npm run package:win` in `apps/desktop`.

- First attempt reached the NSIS installer stage and was terminated by the 15-minute command timeout while writing the installer (partial setup file 190,255,686 bytes). The rerun with a 40-minute limit **completed successfully** and replaced the installer, staged app, and portable zip.
- Confirmed packaging stages: Vite production build, icon generation, Electron Packager win32/x64, native computer-use copy, harness platform-package swap, NSIS installer compile, staged app move to `releases/Agentic Studio-win32-x64`, portable zip creation, cleanup.
- Artifact sizes vs baseline:
  - `releases/Agentic-Studio-0.2.188-win32-x64-setup.exe`: **311,241,196 bytes** vs baseline 311,240,668 bytes (+528 bytes / +0.00017%).
  - `releases/Agentic-Studio-0.2.188-win32-x64.zip`: **333,058,979 bytes** vs baseline 333,058,647 bytes (+332 bytes / +0.00010%).
  - `releases/Agentic-Studio-0.2.188-win32-x64-setup.nsi`: **8,264 bytes** vs baseline 8,265 bytes (-1 byte).
- Packaging did not add animation assets or dependencies; size deltas are consistent with small source/translation/generated-module code changes and normal archive/installer compression variance.

### 5.5 Packaged smoke and console-error check

- **Packaged preflight:** `node scripts/packaged-desktop-smoke.mjs --preflight --json` — **passed**. Checks passed: `app_directory`, `executable_present`, `executable_is_win32_x64_pe` (x64 PE32+, 246,266,880 bytes), `app_asar_valid`, `app_asar_version_matches` (0.2.188), `app_asar_required_entries`, `native_computer_use_present`, `native_computer_use_is_x64`, `electron_version_matches` (44.4.3); failures `[]`.
- **Packaged launch smoke:** `node scripts/packaged-desktop-smoke.mjs --json --timeout 60000` — **passed** in 20,800 ms with `ready_file` evidence (PID 10716, version 0.2.188, win32). Captured stdout has `AGENTIC_STUDIO_SMOKE_READY`; captured stderr contains only two `INFO:CONSOLE` font-preload notices (`woff2` requested with a mismatched crossorigin/credentials mode), no error/exception lines.
- **Packaged runtime animation smoke (actual packaged Electron executable via CDP):** rendered Code Home in an isolated temp profile with `--remote-debugging-port` and controlled Node WebSocket/CDP, passing `--disable-features=CalculateNativeWinOcclusion` (harness-only Chromium flag) because Windows native occlusion made the background test window report `document.hidden === true`:
  - **Final result: passed.** Renderer ready at ~16 s; initial `document.hidden === false`, `hasFocus() === true`. Wait: landing layer visible at ~7.8 s from navigation (`layerCount` 1, `aria-hidden="true"`), exactly 1 `.source-chat-tile-content` pane and 1 landing layer.
  - Landing layer reached `opacity-100` with one WebGL2 canvas and `data-landing-texture="canvas"`; live canvas backing store **1144×992**, CSS size **915.2px × 793.6px**, inline transition duration **3000ms** (actual WebGL rendering worked in the packaged app).
  - Crab/pet: exactly 1 `.sc-pet-animation` slot, `data-ready`, 1 Lottie `<svg>`, 1 replay button.
  - In-app reduced motion via `data-reduce-motion="true"` + `local-motion-change`: app remained stable with 1 pet SVG and 1 landing layer; attribute/event cleanup restored normal state.
  - After reduced-motion toggling, still 1 pane, 1 pet slot, 1 pet SVG, and 1 landing layer (no duplication).
  - Mode switch by simple DOM lookup was skipped because no exact `Chat` button label/aria-label matched the smoke query (UI mode controls use different labels/selectors); mode switching/new-session/remount behavior is covered by the controlled-DOM tests in `chat-thinking.test.mjs`, `working-line.test.mjs`, and `landing-texture-host.test.mjs`.
  - **Occlusion-gate observation:** without the occlusion-disable flag, the covered test window reported `document.hidden === true` for the whole run; the landing host correctly withheld its reveal timer and no landing layer mounted while hidden, with 0 runtime errors. This is expected visibility gating behavior under a hidden document.
  - **Console error check:** 0 JS `Runtime.consoleAPICalled` errors and 0 `Runtime.exceptionThrown` exceptions. `Log.entryAdded` reported two pre-existing missing stylesheet resources: `file:///C:/assets/legacy-utilities.css` and `file:///C:/assets/current-chat/layout.css`. Both `<link>` tags exist unchanged in `apps/desktop/index.html:28-29`; neither file exists in `public/assets` or `dist/assets` (the local prepared UI set does not generate them). This is unrelated to the animation changes and was not altered to preserve unrelated styling/scope.

---

## 6. Limitations and unresolved risk

- No real WebGL2 GPU/shader pixel verification in Node; layer tests use a controlled DOM and minimal WebGL2/2D mock plus explicit WebGL-unavailable path. Visual shader output, theme interpolation, real browser context-loss timing, and Chrome GPU behavior require manual QA in Electron.
- Reference snapshot chunks, `prettier`, `playwright`, and the CSS cascade fixture are absent locally, so extractors could not be executed directly and reference-snapshot-only tests are skipped with reasons. Extractor/generated alignment was verified statically and generated manifest hashes are test-checked; future regeneration in CI still needs the missing dev artifacts restored.
- OS reduced-motion changes and real window visibility/focus transitions were exercised with controlled DOM/media events, not a live Electron window; manual QA covers those.
- Pre-existing `preview-service.test.mjs` failures remain outside animation scope and were not modified or hidden.
- Packaging build time is dominated by NSIS compiling the ~887 MB staging tree; Windows Defender/filesystem timing can make it exceed 15 minutes.
- Runtime smoke readiness proves app launch and main-window load, not animation frame timing under GPU load; manual QA remains required for frame pacing and visual behavior.
- On Windows, an occluded/covered Electron window can report `document.hidden === true`; the packaged CDP smoke passed a harness-only `--disable-features=CalculateNativeWinOcclusion` flag so the test window was treated as visible. This does not change application code.

---

## 7. Manual QA checklist

1. Launch the packaged agent (`releases/Agentic Studio-win32-x64/Agentic Studio.exe`) with a fresh profile and confirm the Code/home screen loads without renderer console errors.
2. On Code Home, wait 3 seconds: landing texture fades in as the pane's first child, does not block pointer events, and does not cover titlebar/start card/composer.
3. Switch Chat ↔ Code repeatedly and open/close Settings/split view: no duplicate canvas, frame loop, pet instance, or status animation; landing hides in split view and on session open.
4. Send a first message from Home (spawn): landing hides/fades out; return to Home and confirm the 3 s reveal reappears.
5. Hide/minimize the window and switch away: no visible landing motion or CPU frame churn; return focus and confirm resume. Repeat with DevTools Performance if needed to check one rAF loop.
6. In Settings toggle Reduce motion (and separately OS reduced-motion): crab stops on final frame, landing stays static/no animated ripple, working line/activity mark/count tween and Spark stop, preview-pane takeover/popover/developer-mode animations stop. Toggle back and confirm motion resumes.
7. Trigger WebGL context loss/restore in DevTools (`WEBGL_lose_context.loseContext()` then `restoreContext()`): canvas hides on loss, reappears with a fresh canvas/renderer after restore, and no duplicate observers/loops remain after navigating away.
8. Start/stop/retry/error a Code turn and open/close thinking/working line states: timers start/stop once, no stale clock or lingering animation after completion/mode switch.
9. Resize the window and drag across DPR/monitor scaling if available: canvas stays sharp within pixel cap, CSS size matches, no layout shift or overflow.
10. Open/close the app quickly several times and confirm no orphaned Electron/renderer processes or leftover user-data artifacts from smoke temp profiles.
