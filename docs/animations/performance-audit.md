# Animation System Performance Audit

Scope: Agentic Studio desktop renderer animation surfaces — crab/pet, landing background texture, thinking/working line, and Spark — audited against the reference source tree at `D:\OpenClaudeDesktop-reference\new-2.42304.0` and the existing local lifecycle contract in `docs/animations/lifecycle.md`.

Read-only audit. No source, test, or generated file was modified. Branch `main`, working tree clean before this document.

---

## 1. Entry points and owners

| Surface | Entry / mount | Source of truth | Rendering |
| --- | --- | --- | --- |
| Crab / pet | `apps/desktop/src/source-composer.jsx:900` (`<SourcePet key={pet:${animationResetKey}} listeningLoop />`, gated by `showPet` at `main.jsx:6620`) | `apps/desktop/src/source-pet.jsx`; asset `public/reference/clawd-laptop.json`; player `public/reference/lottie-player.js` | Lottie SVG via `loadAnimation({ renderer: "svg" })` |
| Landing background | `apps/desktop/src/main.jsx:7045` (`<LandingTextureHost key={landing:${animationResetKey}} available={!splitView.open} onLanding={...} />` when `mode === "code"`) | `apps/desktop/src/generated/landing-texture/` (`host.mjs`, `layer.mjs`), `landing-texture-performance.mjs`, `source-landing-texture-adapters.jsx` | WebGL2 canvas + rAF frame loop |
| Landing reveal/host timing | `host.mjs:27-74` (`pH`/`useLandingRevealDelay`, `mH`/`LandingTextureHost`, lazy `fH` loader) | same | Visibility/timer gated reveal; lazy `import("./layer.mjs")` |
| Thinking indicator (Chat) | `main.jsx:7160`/`7271` provide `ChatThinkingSurface` context; rows consume chat thinking model | `chat-thinking-model.mjs`, `chat-thinking-surface.mjs`, `source-transcript-status.jsx` | Labels/clocks + Spark |
| Working line (Code) | `main.jsx:7337` (`<SourceTranscriptStatus key={status:${current}:${animationResetKey}} animationResetKey={...} />`) | `source-transcript-status.jsx`, `source-working-line.jsx`, `working-line-model.mjs`, `transcript-runtime-stats.mjs` | Generated `working-line` (`WorkingLine`, activity mark, WAAPI sprites, counters) |
| Spark | Used by `source-transcript-status.jsx`, generated working line (`activity-mark.mjs`), and other status affordances | `source-spark.jsx`, `spark-sprite-model.mjs`, `generated/spark-thinking.json` | WAAPI sprite strip over SVG path; static/persona fallback |
| Reduced motion store | Shared hook | `use-reduced-motion.js`; root attributes written by `appearance-root.mjs:16-21`; event `local-motion-change` dispatched at `main.jsx:2923`, `7741` | Media query + `data-reduce-motion="true"` / `data-local-motion="reduce"` |

Static import reachability: every animation source and generated landing/working-line module is reachable from `main.jsx`; no animation file is dead or removable.

---

## 2. Lifecycle contract and actual behavior

Contract (`docs/animations/lifecycle.md`):

1. Visual animation state must not survive a stale Chat/Code mode host.
2. Reset keys may remount visual hosts but must not reset user/session state.
3. Reduced motion must disable continuous motion.
4. Prefer `transform`/`opacity`; avoid layout animation.
5. `will-change` only on active animated elements.
6. Remove listeners and destroy external instances on cleanup.

### 2.1 Mode switching and remount keys

- `main.jsx:503-512`: `setMode` bumps `animationResetKey` only when the mode actually changes; `modeRef` prevents spurious bumps.
- Keys wired: `LandingTextureHost` (`landing:${animationResetKey}` at `main.jsx:7045`), `SourcePet` (`pet:${animationResetKey}` at `source-composer.jsx:900`, fed by `animationResetKey` prop at `main.jsx:6580`), `SourceTranscriptStatus` (`status:${current}:${animationResetKey}` at `main.jsx:7337`), and inside it `SourceWorkingLine` (`working-line:${animationResetKey}` at `source-transcript-status.jsx:72`).
- Chat↔Code switches therefore remount the three animation hosts. New-session/navigation changes `current`, remounting status and changing landing eligibility (`onLanding` requires `!current && section === "new" && !spawnPhase`).
- Risk: `SourceWorkingLine` is keyed by reset key but the enclosing `SourceTranscriptStatus` is also remounted; redundant but harmless. `LandingTextureHost` is mounted only in `code` mode (`main.jsx:7045`).

---

## 3. Crab / pet (`source-pet.jsx`)

Observed behavior and gaps:

- Reduced-motion read at `source-pet.jsx:19` and `23` checks `matchMedia` + `document.documentElement.dataset.localMotion === "reduce"` but omits `dataset.reduceMotion === "true"`, so the current in-app setting applied by `appearance-root.mjs:17-21` is only honored through the legacy alias.
- Lottie is loaded lazily once via module-global `playerPromise` (`source-pet.jsx:6-7`) and cloned per instance with `structuredClone(animationData)` (`:44`); good isolation.
- Playback control risk: `loadAnimation` is created with `loop: false, autoplay: !reduceMotion` (`:42-43`), and a `complete` listener explicitly restarts via `goToAndPlay(0, true)` only when `listeningLoop && !reduceMotion && !document.hidden` (`:52-54`). A later effect sets `instance.loop = listeningLoop && !reduceMotion` on the same instance (`:69-73`), combining two loop mechanisms on one `AnimationItem` (created with `loop:false`, then mutated to `loop:true` while the `complete` handler also restarts it).
- Stale closure: the creation effect depends only on `[reduceMotion]` (`:67`), while `onComplete` captures `listeningLoop` from that render; toggling `listeningLoop` without changing `reduceMotion` leaves the `complete` handler with the old value.
- Hidden-document handling: `onComplete` skips restart while `document.hidden` (`:53`), but there is no `visibilitychange` listener to resume after the document becomes visible again; a hidden completion stalls the loop until unmount or replay.
- Cleanup: the effect cleanup (`:59-66`) removes only the `complete` listener (`:62`), calls `instance.destroy()` (`:63`), and clears `animation.current` if matching (`:65`). The `DOMLoaded` listener added at `:55` is never explicitly removed.
- `replayToken` effect (`:76-80`) restarts via `goToAndPlay` and the button `onClick` (`:86`) does the same, gated on `!reduceMotion`.
- Reduced-motion jump to the final frame happens inside `onReady` (`:47-50`); `onReady` also runs synchronously when `instance.isLoaded` (`:57`). If reduced motion toggles later, the creation effect re-runs due to `[reduceMotion]` and rebuilds the instance.
- Reference delta: reference `source-pet.jsx` (lines 37-42, 49, 54) creates Lottie with `loop: listeningLoop && !reduceMotion`, has no `complete` listener, has no `DOMLoaded` cleanup issue, and does not have the hidden-resume gap; local delta is documented in the file comment (`:40-41`). The local divergence introduces the double-loop-control and hidden-resume gaps above.

---

## 4. Landing background (`generated/landing-texture/`, performance module)

### 4.1 Host and reveal (`host.mjs`)

- `pH`/`useLandingRevealDelay` (`host.mjs:27-50`) schedules reveal after `NB` only when visible, re-evaluates on `visibilitychange`, and clears timer/listener on cleanup. No leak observed.
- `mH`/`LandingTextureHost` (`host.mjs:51-74`) loads the layer once via module-cached `fH` when `available && onLanding`-derived state is ready, renders only after load (`!o || !l ? null`), and passes `shown`, `animate: r && !i`, and `onGone`. Cleanup guards `e` alive flag against unmounted completion. Good.

### 4.2 Frame loop (`landing-texture-performance.mjs`)

- `createLandingFrameLoop` (`:22-74`) has a single rAF, gates ticks on `running && !dead && !doc.hidden && doc.hasFocus() && options.allowed`, schedules deadline-based frames, tracks late/stall heuristics, and exposes `refresh`, `setRunning`, `kill`, `destroy`.
- `destroy` removes all three listeners (`visibilitychange`, `focus`, `blur`) and cancels the pending frame (`:67-73`).
- Gap: `redraw()` (`:63`) calls `draw(...)` whenever `!dead`, without checking `running`/`doc.hidden`/focus; callers can force a draw while hidden/paused.
- Viewport/DPR bounds: `landingRenderViewport` (`:1-11`) clamps DPR to 1.5 and total pixels via `maxPixels`; `configureLandingPerformance` (`:13-20`) sets `grid.maxDevicePixels = 2_073_600`, 60fps budget, 30s ripple budget. Extractor rewrites layer's `p` to `landingRenderViewport` and `oe` to `createLandingFrameLoop` (`extract-landing-texture.mjs:167-171`), emitted with `configureLandingPerformance(f)` at `layer.mjs:1343`.
- `ResizeObserver` observes `device-pixel-content-box` with debounced settle (`layer.mjs:1206-1223`), `MutationObserver` on `[data-mode, themeAttribute]` (`:1225-1234`) coalesces via rAF, media-query change listener for theme (`:1235-1236`), pointer/keyboard listeners on parent (`:1265-1268`). All are disconnected/removed in `Oe` (`:1269-1283`).

### 4.3 WebGL lifecycle and context loss/restoration (`layer.mjs`)

- Renderer creation `be` (`:789-...`) creates a canvas and `webgl2` context with low-power, `failIfMajorPerformanceCaveat: true`, `preserveDrawingBuffer: false`; returns `null` when context unavailable (graceful "WebGL unavailable" path, `:803`).
- Renderer cleanup `c` calls `WEBGL_lose_context?.loseContext()`, removes canvas, returns `null` (`:804-808`), invoked on blocked renderer (`:810-811`) and failed async load (`:814`).
- Texture lifecycle `je` (`:1048-1307`) runs async; tracks cleanup callbacks `g`, guards async completion with `_`; `destroy` invokes `y?.destroy()` and reverses cleanup callbacks (`:1303-1305`).
- Proven gap: context loss handler `ke` (`:1284-1290`) sets `C = true`, `S = false`, kills the frame loop, hides the canvas, and calls `Oe()` to tear down observers/listeners. It:
  - does not call `event.preventDefault()`, so the browser may not attempt context restoration;
  - registers no `webglcontextrestored` listener;
  - never recreates the renderer/context or re-attaches observers/listeners after loss.
  The canvas stays hidden and listeners torn down until the component remounts (e.g. mode/reset key change).
- `Me`/`LandingTextureLayer` (`:1309-1342`):
  - `const [p] = useState(i)` initializes once; creation effect depends only on `[p]` (`:1314-1324`). If the layer is hidden before it becomes ready (`u === false`) while still mounted, the effect at `:1325-1328` calls `l.current?.destroy()` and sets `l.current = null`; since `p` never changes, a later `shown=true` does not recreate the texture. This is a restart-after-hide gap.
  - A 500ms `onGone` timeout is set whenever `!i` (`:1329-1334`) and cleaned up on change/unmount. Good.
  - Fade uses `transition-opacity` / `opacity-0/100` and inline `transitionDuration` (`:1339-1340`); transform/opacity-only, no layout animation.
- Frame loop `y` is created in the `ready` path (`:1186-1201`), with `allowed` gating on `S && !T && !D`, interval switching between backoff/ripple/normal budgets, `onLate`/`onStall` reporting; `setRunning` forwards visibility/animate state (`:1300-1302`).

### 4.4 Test/extractor constraints

- `extract-landing-texture.mjs` is AST-pinned (`:155-160` complete-chunk check; rewrites only `layer.mjs` binding `p` for `landingRenderViewport` and `oe` for `createLandingFrameLoop`, `:167-171`; emits imports `:182-183`, `configureLandingPerformance(f)` `:184-185`).
- It imports `tools/node_modules/prettier` and `tools/node_modules/playwright/lib/transform/babelBundle.js` (`:13-15`) and hardcodes the reference snapshot `../reference/installed-2.42304.0-20261017/ion-dist/assets/v1` (`:19-20`). Locally:
  - `tools/node_modules` is absent (`prettier`, `playwright` MISSING at root and tools);
  - the reference snapshot directory is absent locally (`D:\OpenClaudeDesktop-reference\new-2.42304.0` is source-only; no built `ion-dist` chunks).
- Therefore any change to generated `layer.mjs` requires either updating the extractor and obtaining/regenerating from reference artifacts, or an extractor-aware approach; hand-editing generated files is against the stated rule. Reference `landing-texture-current.test.mjs` also asserts original bindings match shipped AST except `p`/`oe`, so context-loss/`Me` fixes need a deliberate test/extractor contract change.

---

## 5. Thinking indicator (Chat) and working line (Code)

### 5.1 Chat thinking

- `source-transcript-status.jsx` also feeds Code; `useThinkingState` (`:27-33`) uses `createThinkingReader` + `subscribeThinkingClock` with a `useSyncExternalStore` snapshot reading `Date.now()`; subscription releases when disabled/unmounted. No per-frame React state.
- `useFinishedTaskHold` (`:17-23`) owns a timer inside `createFinishedTaskHold` and disposes on unmount (`:21`).
- `ChatThinkingSurface` provider wraps transcript rows at `main.jsx:7160`/`7271` with `value={mode === "chat"}` so mode switches flip the surface identity.
- Reference test `chat-thinking.test.mjs` existed in reference; local repo has no equivalent test yet.

### 5.2 Working line

- `SourceTranscriptStatus` computes `thinking`/`activity`/`waiting`/`line` from live clocks and props (`:43-60`), renders `SourceWorkingLine` keyed by `animationResetKey` (`:72`). `workingLineProps`/`workingLineThinking` in `working-line-model.mjs` (pure); runtime clocks in `transcript-runtime-stats.mjs`.
- `source-working-line.jsx` wraps generated `WorkingLine` with `TurnStatusRowsProvider` and `WorkingLineHost`; host GrowthBook flags on (`host-growthbook.mjs`: `__gb__2846116625` turnStatusRows, `__gb__507049721` clay activity mark).
- Generated `working-line/activity-mark.mjs`:
  - local reduced-motion hook `H()` (`:134-148`) listens only to OS `matchMedia("(prefers-reduced-motion: reduce)")`, ignoring app `data-reduce-motion`/`data-local-motion` and `local-motion-change`; `count-tween.mjs` and `media-query.mjs` similarly only read OS `matchMedia`. In-app Reduce motion therefore does not stop the activity mark/count tweens/shake (whereas `shared-frame.mjs` `Nm` reduced-motion store at `:491-545` does honor `data-reduce-motion` with `MutationObserver` and detaches at zero subscribers).
  - module-global mutable `M` (`:60`) stores running animation state; assigned in effect, cleared only on a fallback branch, can retain state across mounts/mode switches. Transition wrappers rely on Tailwind `motion-reduce:transition-none`, not the in-app attribute.
  - WAAPI animations are cancelled on cleanup; timeout fallback clears up (per earlier source review).
- `working-line` generated files are locally patched vs reference only in `activity-sprites.mjs` (local retry/fallback-dot additions) and `manifest.json` hashes; reference snapshot absent locally and prior patch was hand-applied (`docs/archive/reports/FIX_IMPLEMENTATION_REPORT.md`). `extract-working-line.mjs` also imports missing `tools/node_modules` prettier/playwright and hardcodes the reference snapshot.

### 5.3 Spark

- `source-spark.jsx`: shared `useReducedMotion` (`:71`), lazy cached strip load (`:29-41`), WAAPI `element.animate` with cleanup cancelling animation and removing finish listener (`:86-93`), once-state finish callback guarded (`:90-91`), persona fallback timer cleaned up (`:96-100`), static SVG fallback (`:102`). No leak or per-frame React state found.
- `spark-sprite-model.mjs` pure model; reference parity confirmed.

---

## 6. rAF, timers, listeners, and loops inventory

| Owner | rAF | Timers | Listeners / observers | Cleanup |
| --- | --- | --- | --- | --- |
| `source-pet.jsx` | none | none | `local-motion-change`, OS media `change` (`:24-28`); Lottie `DOMLoaded`, `complete` | effect cleanup removes media/window listeners, destroys instance; `DOMLoaded` not removed; no `visibilitychange` resume |
| `landing-texture/host.mjs` | none | reveal `setTimeout` | `visibilitychange` | clears timeout/listener |
| `landing-texture/layer.mjs` | rAF in frame loop; rAF coalescing for mutation (`q`) | resize settle, idle reveal timers, 500ms onGone | `ResizeObserver`, `MutationObserver`, media change, parent pointer/key/down/leave/keydown, window blur/focus, document visibilitychange, canvas `webglcontextlost` | `Oe` removes all; frame loop `destroy`; renderer `destroy`; missing context-restored path; `Me` hide-destroy prevents remount |
| `landing-texture-performance.mjs` | single rAF with deadline scheduling | none | `visibilitychange`, focus, blur | `destroy` cancels + removes all; `redraw` lacks hidden/running guard |
| `source-spark.jsx` | WAAPI | persona once-state `setTimeout(...,0)` | WAAPI `finish` (once) | cancel animation, remove listener, clear timer |
| `activity-mark.mjs` (generated) | WAAPI/timers | fallback timeouts | OS media `change` only; no in-app attr observer | cleanup cancels WAAPI/clears timeouts, but module-global `M` retains stale state; reduced-motion ignores in-app setting |
| `shared-frame.mjs` `Nm` | none | none | OS media + `MutationObserver` on root attrs | detaches at zero subscribers |
| `source-transcript-status.jsx` | none | hold-clock timers in `createFinishedTaskHold`/clock subscribers | external store subscriptions | disposed on unmount |
| `main.jsx` | none direct for animations | none | dispatches `local-motion-change` | n/a |

Duplicate loop concern: crab combines `loop:false` + `complete` restart listener with `instance.loop = ...` mutation (`source-pet.jsx:37-54`, `:69-73`); only one rAF loop exists for landing (`createLandingFrameLoop`); Spark uses one WAAPI animation per mounted element with cancellation on change/unmount.

Forced layout reads: landing pointer handler calls `e.getBoundingClientRect()` (`layer.mjs:1244`) only for pointer events while active; `working-line` measurement hooks exist in generated code; no per-frame forced layout in the audited loops.

---

## 7. CSS motion and `will-change`

- `source-preview-pane.css` runs reduced-motion rules, but gaps:
  - `.spv-takeover` animation at `:75` is covered for OS reduce at `:112` (`.spv-takeover, .spv-takeover-mark span`), but no in-app `html[data-reduce-motion="true"]` rule exists for `.spv-takeover`/`.spv-takeover-mark span` (only `.spv-developer-mode` has in-app rule at `:114`).
  - `.spv-receipts-popover` animation at `:97` has neither OS reduce nor in-app reduce rule.
  - `.spv-tab`/`.spv-tab-agent`/pane takeover animations at `:394`, `:403`, `:416` have both OS (`:429-433`) and in-app (`:434-436`) coverage.
  - `.spv-agent-activity` rules at `:60-61` have both.
- Reference `reduced-motion-css.test.mjs` asserts every local keyframe animation and movement transition has OS and in-app reduce rules. Local repo has no copy of this test. It uses `postcss` (available under `apps/desktop/node_modules`).
- `will-change`: outside generated code only targeted uses (`source-transcript.css` selection toolbar, `source-sidebar-drag.jsx` ghost; `source-split-view.css` resets pane `will-change: auto`); no global animation `will-change`.

---

## 8. Reduced motion behavior summary

- Shared `use-reduced-motion.js` correctly reads media OR `data-reduce-motion` OR `data-local-motion` and subscribes to media `change` + `local-motion-change`; does not observe attribute mutations, so direct attribute writes without the event would not notify (all production writers emit the event or re-render; `appearance-root.mjs` is followed by settings state updates).
- Landing host respects `shouldReduceMotion` from `useReduceMotion` adapter (passes `animate: r && !i`); landing loop gating honors `animate` via `allowed` and `setRunning`.
- Crab omits `data-reduce-motion` check; working-line generated activity mark/count tween/media-query only check OS media.
- Spark uses shared store; CSS mostly covers both except preview-pane gaps above.

---

## 9. Reference comparison and delta inventory

Parity confirmed (CRLF-normalized): every file under local `apps/desktop/src/generated/landing-texture/` matches reference `app/src/generated/landing-texture/` (including `layer.mjs` and `host.mjs`), as do `landing-texture-performance.mjs`, `source-landing-texture-adapters.jsx`, `use-reduced-motion.js`, `source-work-line.jsx`, `working-line-model.mjs`, `source-spark.jsx`, `source-spark.css`, `spark-sprite-model.mjs`, `transcript-runtime-stats.mjs`, and `source-transcript-status.css`.

Known local deltas:

1. `source-pet.jsx`: local explicit `loop:false` + `complete` restart + `animation.current` refs; reference uses `loop: listeningLoop && !reduceMotion`.
2. `source-working-line-adapters.jsx`: extra local exports `retrySheetLoad`, `ensureDotAnimation`; `working-line-sheet-retry.mjs` provides bounded retries/fallback dot.
3. `generated/working-line/activity-sprites.mjs` + `manifest.json`: local retry/fallback-dot patch; all other working-line modules match reference.
4. `source-transcript-status.jsx`: local `animationResetKey` prop and `key` on `SourceWorkingLine`; representative text/format differences.
5. `chat-thinking-model.mjs` / `chat-thinking-surface.mjs`: comment/format only.
6. `source-preview-pane.css`: local 170-line additions; reduced-motion rule gap as above exists in local (reference test would flag if present).
7. Reference `generated/working-line` `activity-mark.mjs` and local match (reference also has module-global `M` and OS-only local hook), so working-line reduced-motion gap is inherited from reference source rather than local drift.

Tests in reference (`app/tests`): `chat-thinking.test.mjs`, `working-line.test.mjs`, `landing-texture-host.test.mjs`, `landing-texture-performance.test.mjs`, `landing-texture-current.test.mjs`, `reduced-motion-css.test.mjs`, `spark-sprite-model.test.mjs`, plus fixture `fixtures/transcript-css-cascade.mjs`. None are present in local `apps/desktop/tests`. Reference tests depend on missing local artifacts: reference snapshot chunks `../reference/installed-2.42304.0-20261017/ion-dist/assets/v1`, `tools/node_modules/prettier`, `tools/node_modules/playwright`, and the transcript CSS fixture.

---

## 10. Unused / do-not-remove inventory

- No animation source/generated file is statically unused from `main.jsx`; do not delete animation files.
- Do not delete `generated/working-line/activity-sprites.mjs` local retry patch or `working-line-sheet-retry.mjs` without preserving retry/fallback-dot behavior; `manifest.json` hashes depend on it.
- Do not delete `public/reference/clawd-laptop.json`, `public/reference/lottie-player.js`, `public/reference/*` assets used by `prepare-ui.mjs`; packaging and pet rely on them.
- Do not delete `docs/animations/lifecycle.md`.
- `landing-texture` unused export aliases (`landingGrid`, `landingHash`, etc. at `layer.mjs:1345-1360`) are generated public exports; keep as generator output.
- No deletion is proposed in this audit.

---

## 11. Baseline verification evidence (pre-change)

- `npm test` in `apps/desktop` (`node --test --test-concurrency=1 tests/*.test.mjs`): 140 tests, 135 pass, 5 fail, 0 skipped/cancelled. All 5 failures are pre-existing and unrelated, in `tests/preview-service.test.mjs`:
  1. `renderer requests are validated...` — address validation message mismatch (`That isn’t a valid address.` vs expected session-folder-only wording).
  2. `preview-auto-verify never writes through a launch.json that links outside the project` — Windows `EPERM` on symlink.
  3. `closing server tabs asks only for the last reference...` — `TypeError: Cannot read properties of undefined (reading 'processes')`.
  4. `address file intents retain workspace checks...` — Windows `EPERM` on symlink.
  5. `ca80fca8d xq: a port another session's dev server holds fails as port-held with that port` — `false !== true`.
- Baseline production `dist` (`apps/desktop/dist`): 852 files, 45,194,996 bytes. Largest assets:
  - `index-DHeDRaFD.js` — 11,013,669 bytes
  - `c6a992d55-sXiDGMFQ.css` — 1,792,879 bytes
  - `c98f11b7a-DyaVNKTh-4dQALDK_.js` — 1,075,003 bytes
  - `cb3185f0d-DbwU4CWx-C4gnX8Ih.js` — 844,258 bytes
- Existing package artifacts (`releases/`): `Agentic-Studio-0.2.188-win32-x64-setup.exe` 311,240,668 bytes; `.nsi` 8,265 bytes; `Agentic-Studio-0.2.188-win32-x64.zip` 333,058,647 bytes. Older 0.2.187 and OpenClaude artifacts also present.

---

## 12. Prioritized recommendations

1. **P1 — Crab robustness (`source-pet.jsx`)**: unify loop control (either reference `loop` flag or explicit single mechanism), include `data-reduce-motion="true"` in reduced-motion detection, fix stale `listeningLoop` closure, remove both Lottie listeners on cleanup, and resume/skip correctly across hidden→visible transitions.
2. **P1 — Landing WebGL context loss/restore (`layer.mjs` via extractor)**: call `preventDefault()` on `webglcontextlost`, add `webglcontextrestored` handling to recreate renderer/loop/listeners, and fix `Me` hide-before-ready destroy so later `shown` can recreate the texture. Because `layer.mjs` is generated/pinned, update `extract-landing-texture.mjs` (and its AST current test contract) and regenerate — requires resolving missing reference snapshot/prettier/playwright or an approved alternative.
3. **P1 — Landing frame loop guard (`landing-texture-performance.mjs`)**: guard `redraw()` with `running`/hidden/focus checks (and add unit tests for hidden/focus/reduced-motion gating, duplicate loop prevention, cleanup).
4. **P2 — Working-line in-app reduced motion**: make `activity-mark.mjs` (`H`), `count-tween.mjs`, and `media-query.mjs` consume the shared reduced-motion semantics (OS + `data-reduce-motion`/`data-local-motion` + `local-motion-change`), and clear module-global `M` state across mounts/mode switches. Prefer extractor/adapter seam over hand-editing generated files; preserve local retry patch.
5. **P2 — Reduced-motion CSS (`source-preview-pane.css`)**: add in-app `html[data-reduce-motion="true"]` rules for `.spv-takeover`/`.spv-takeover-mark span` and both OS/in-app rules for `.spv-receipts-popover`; add `reduced-motion-css.test.mjs` adapted from reference (postcss available).
6. **P2 — Tests**: add the six required animation test files under `apps/desktop/tests`, adapting reference tests to local artifacts (no external snapshot hard dependency; explicit skip or local fixtures where reference snapshot/prettier are absent). Cover mode switches, new session, thinking lifecycle, crab restart, landing cleanup/duplicate loops/reduced motion/hidden/resize/WebGL unavailable/context loss+restore/rapid mount-unmount; plus theme and reduced-motion behavior.
7. **P3 — Documentation/verification**: after approved fixes, run unit tests, animation tests, production build, packaging build, `git diff --check`, static import/dead-code analysis, package-size comparison, console error check, runtime smoke; then write `rendering-investigation.md` and `optimization-report.md`.

---

## 13. Open uncertainties (require approval/decision before implementation)

1. **Generated landing `layer.mjs` fix route**: reference snapshot chunks (`installed-2.42304.0-20261017/ion-dist/assets/v1`), `tools/node_modules/prettier`, and `tools/node_modules/playwright` are missing locally. Options:
   - A: approve updating extractor to support post-transform/patch hooks and regenerate using a locally reconstructed/reference-equivalent chunk source (largest scope, requires deciding where reference chunk comes from);
   - B: approve a narrow, documented extractor-aware transform that rewrites the specific context-loss/restore/`Me` bindings in generated `layer.mjs` while keeping extractor as source of truth and updating AST test expectations;
   - C: restrict landing fixes to `host.mjs`/`landing-texture-performance.mjs` and adapters, leaving generated context-loss gap documented as reference-inherited limitation.
2. **Working-line reduced-motion/global-state fix route**: local generated files are pinned to reference and locally patched; fixing generated `activity-mark.mjs`/`count-tween.mjs`/`media-query.mjs` needs an extractor/adapter seam or an approved post-transform patch that preserves the local retry patch. Confirm whether to introduce a shared reduced-motion module seam via `source-working-line-adapters.jsx` (generated imports adapters already) or limit to wrapper-level mitigation.
3. **Reference test adaptation**: reference tests require missing snapshot/fixture/prettier; confirm tests may be adapted to local source assertions and/or skip reference-snapshot-only checks, or confirm whether we should reconstruct the reference snapshot path/fixture first.
4. **Preview-pane CSS change approval**: adding two small reduced-motion rules to `source-preview-pane.css` modifies local-only CSS (reference has different content); confirm this is in scope as "preserve UI/branding".
5. **Packaging build cost/time**: re-running `package:win` is heavy; confirm whether full packaged build is required now or can be done after source changes with explicit timeout.
