# Animation Rendering Investigation

Scope: rendering paths, lifecycle, and runtime ownership of the Agentic Studio animation surfaces — crab/pet, landing background texture, Chat thinking indicator, Code working line, and Spark. This investigation is grounded in the local files after the approved fixes and compares them with the reference source at `D:\OpenClaudeDesktop-reference\new-2.42304.0`.

Related documents: `docs/animations/lifecycle.md` (lifecycle contract), `docs/animations/performance-audit.md` (pre-change audit and baseline evidence), `docs/animations/optimization-report.md` (changes and verification).

---

## 1. Entry points and mount ownership

| Surface | Mount path | Remount identity | Runtime owner |
| --- | --- | --- | --- |
| Crab / pet | `apps/desktop/src/main.jsx:6580` passes `animationResetKey` to the composer; `source-composer.jsx:900` renders `<SourcePet key={`pet:${animationResetKey}`} listeningLoop />` when `showPet` | `animationResetKey` changes only when `setMode` (`main.jsx:503-512`) observes a real Chat/Code mode transition | `source-pet.jsx` — Lottie SVG instance from `public/reference/lottie-player.js`, animation data `public/reference/clawd-laptop.json` |
| Landing background host | `main.jsx:7045`: `{mode === "code" && <LandingTextureHost key={`landing:${animationResetKey}`} available={!splitView.open} onLanding={!current && section === "new" && !spawnPhase} />}` — first child of the pane root `div.source-chat-tile-content` | `landing:${animationResetKey}`; child visibility additionally follows `available`, `onLanding`, `background-animation` mode, and the 3000 ms reveal delay | `generated/landing-texture/host.mjs` (`mH` / `LandingTextureHost`), lazy-loading `layer.mjs`; WebGL2 canvas and frame loop from `landing-texture-performance.mjs` |
| Chat thinking indicator | `main.jsx:7160`/`7271` provide `ChatThinkingSurface` (`mode === "chat"`); `source-transcript-status.jsx` consumes `useThinkingState` and `chat-thinking-surface.mjs` | Transcript/status subtree and session/mode identity; status key includes `status:${current}:${animationResetKey}` at `main.jsx:7337` | `chat-thinking-model.mjs` (clock/store), `source-transcript-status.jsx`, Spark (`source-spark.jsx`) |
| Code working line | `main.jsx:7337` `<SourceTranscriptStatus key={`status:${current}:${animationResetKey}`} animationResetKey={...} ... />`; `source-transcript-status.jsx:72` renders `<SourceWorkingLine key={`working-line:${animationResetKey}`} ... />` | Session `current` and `animationResetKey` | `source-working-line.jsx` → `WorkingLineHost` → `generated/working-line/*` (`activity-mark.mjs`, `media-query.mjs`, `activity-sprites.mjs`, `shared-frame.mjs`), plus `working-line-model.mjs` / `transcript-runtime-stats.mjs` |
| Spark | Rendered by `source-transcript-status.jsx`, working-line activity marks, and other status affordances | Parent component identity | `source-spark.jsx` (WAAPI sprite strip + persona/static fallback), `spark-sprite-model.mjs` |

### Chat ↔ Code and new-session behavior

- `setMode` bumps `animationResetKey` only when `modeRef.current !== value` (`main.jsx:503-512`). Chat ↔ Code therefore remounts `SourcePet`, `SourceTranscriptStatus`/`SourceWorkingLine`, and (when entering Code) `LandingTextureHost`.
- New session/navigation changes `current`, remounting `SourceTranscriptStatus` via `status:${current}:${animationResetKey}`. On Code Home (`section === "new"`, no current session, not spawning), `onLanding` is true and the host remains mounted. Sending the first message (`spawnPhase`) flips `onLanding` false; landing fades out after the host's 500 ms gone timer. Opening an existing session also hides it.
- Split view sets `available={!splitView.open}`, which disables the host gate entirely; a split session never shows the landing layer.
- Remount keys reset only visual hosts; they do not reset session, thread, composer, or user state.

---

## 2. Crab / pet rendering lifecycle (`source-pet.jsx`)

### Rendering mechanism

- Lottie animation is rendered as SVG (`loadAnimation({ renderer: "svg" })`) using `structuredClone(animationData)` per instance.
- The player module is loaded lazily once through module-cached `playerPromise`.
- The pet slot is `aria-hidden`, zero-height/pointer-events wrapper; only the painted sprite accepts clicks. The replay button restarts the animation via `goToAndPlay(0, true)` unless reduced motion is active.

### Lifecycle after changes

- **Start:** `loop: listeningLoop && !reduceMotion`, `autoplay: !reduceMotion && !document.hidden`. There is no separate `complete` listener or second explicit loop restart.
- **Ready:** `onReady` (called on `DOMLoaded` or immediately when `isLoaded`) seeks to the last frame in reduced motion, pauses if the document is hidden, and sets `data-ready`.
- **Loop/listening toggle:** a single effect syncs `instance.loop = listeningLoop && !reduceMotion` and restarts a paused loop only when the document is visible.
- **Visibility:** a `visibilitychange` listener pauses on hidden and resumes (`play()` or restart at end when looping) on visible. It does not override reduced-motion (reduced motion stays stopped on the final frame).
- **Replay:** `replayToken` changes and replay clicks call `goToAndPlay(0, true)` only when reduced motion is off.
- **Cleanup:** the creation effect's cleanup sets `canceled`, removes the `DOMLoaded` listener, calls `instance.destroy()`, and clears the ref. The visibility listener is removed by its effect cleanup.
- **Reduced motion:** uses shared `useReducedMotion()` (`use-reduced-motion.js`), which reads the OS media query plus `html[data-reduce-motion="true"]` and the alias `data-local-motion="reduce"`, and subscribes to media `change` and `local-motion-change`. Toggling reduced motion recreates the Lottie instance with the new mode (creation effect dependency).

---

## 3. Landing background rendering lifecycle

### 3.1 Host gate and reveal (`generated/landing-texture/host.mjs`)

- `useLandingRevealDelay` (`pH`) starts a `setTimeout(3000)` only when `enabled && !alreadyRevealed && ownerWindow` is available and the document is visible. While hidden it clears the timer; a `visibilitychange` listener reschedules on visibility. Cleanup clears the timer and removes the listener.
- `LandingTextureHost` (`mH`) derives `enabled = available && onLanding && animationMode !== "disabled"`, latches `revealed` once true, and loads the lazy layer only after reveal. A live flag prevents an unmounted async load from setting state.
- The layer receives `{ shown: revealDelayResult, animate: shouldAnimate && !shouldReduceMotion, onGone }`. It renders only after the lazy layer resolves. `onGone` (after the layer's 500 ms fade) permanently turns off the host for the current mount; remounting via key or re-entering Home creates a new host.
- On unmount or when `available` becomes false, the reveal timer, visibility listener, and pending load state are cleaned up.

### 3.2 Layer component (`Me` / `LandingTextureLayer` in `layer.mjs`)

- The layer box is an `aria-hidden` absolute inset div with `pointer-events-none`, `contain: strict`, and `transition-opacity ease-out`. Opacity transitions between `opacity-0` and `opacity-100`; the transition duration is inline (shorter while showing, 500 ms while hiding). No layout property is animated.
- Creation is deferred until the first `shown === true` (`p` latch), so mounting hidden does not allocate WebGL. `shown` false does not destroy the renderer anymore; the renderer is kept and only paused, allowing later `shown` to resume/recreate visibility transitions.
- Renderer creation is generation-keyed (`g`). On context restore (`onRestore`), the generation counter bumps and the effect tears down the lost texture (`destroy()`) and creates a fresh one, replacing the canvas and restarting its loop after the new renderer reports ready.
- A second effect forwards `setRunning(shown && animate)` to the active texture and kills the frame loop while not shown/animating.
- The hide timer calls `onGone` after 500 ms using the owner window (`ownerWindowOrGlobal`), cleared on show/unmount.

### 3.3 WebGL renderer (`be`, `je`/`createLandingTexture`)

- `je` returns `null` when the element or owner window is unavailable or WebGL2 is unsupported (`Oe` check). Creation is async and guarded by a dead flag so unmount during setup returns without initializing.
- `be` creates a `webgl2` canvas (`low-power`, `failIfMajorPerformanceCaveat: true`, `preserveDrawingBuffer: false`); unavailable WebGL2 produces no canvas, no dataset marker, and no frame loop.
- On successful setup the layer element gets `data-landing-texture="canvas"`, a `canvas.absolute.block` child, a `ResizeObserver` on `device-pixel-content-box`, a `MutationObserver` for theme/mode attributes, theme `matchMedia` change listener, pointer/keyboard listeners on the owner parent, document `visibilitychange`, and window `focus`/`blur`.
- Renderer cleanup (`Oe`/destroy) disconnects observers, removes listeners, cancels timers/frames, removes the canvas, clears `data-landing-texture`, and calls `WEBGL_lose_context.loseContext()` on the context.
- **Context loss:** `webglcontextlost` calls `preventDefault()`, kills the frame loop, hides the canvas (`visibility: hidden`), and tears down observers/listeners (`Oe`), while registering a one-shot `webglcontextrestored` listener. On restore, the listener removes itself and notifies the React layer, which destroys the old texture and creates a new renderer/canvas. No duplicate listener survives destruction.

### 3.4 Frame loop, viewport, and DPR (`landing-texture-performance.mjs`)

- `configureLandingPerformance` caps the canvas at `grid.maxDevicePixels = 2,073,600`, sets the frame budget to 60 fps, synchronizes ripple frame timing, and sets a 30 s ripple budget.
- `landingRenderViewport` clamps DPR to at most 1.5 and scales down total pixel area to the max-pixel budget; CSS size is canvas backing size divided by the effective DPR.
- `createLandingFrameLoop` owns one rAF handle. It gates ticks on `running`, `!dead`, document visibility, document focus, and optional `allowed()` (ripple/backoff/theme). `redraw()` now uses the same visibility/focus/dead guard, so hidden/blurred surfaces cannot force a draw.
- The deadline advances from the previous deadline (`nextFrame`) rather than current callback time, avoiding whole-frame skips under vsync jitter; elapsed time is clamped to 250 ms; late frames and stalls are sampled for adaptive quality.
- `setRunning`, `refresh`, `kill`, and `destroy` are idempotent. `destroy` cancels the frame and removes `visibilitychange`, `focus`, and `blur`. Repeated host toggles and rapid mounts keep at most one loop/observer per live layer.

### 3.5 Reduced motion and hidden/off-screen behavior

- `useReducedMotion` in the host controls `animate`; the layer's `setRunning(shown && animate)` stops continuous animation while keeping the static/initial frame and opacity transition. Global reduced motion also stops ripple/motion in the draw options.
- Hidden document: frame loop pauses/cancels; `redraw` is blocked; layer listeners remain but no frames schedule. Visible again: loop reschedules.
- Blurred window: frame loop pauses; focus reschedules.
- OS reduced-motion and in-app `data-reduce-motion`/`data-local-motion` changes are both observed.

---

## 4. Thinking indicator and working line

### Chat thinking

- `chat-thinking-model.mjs` owns thinking clocks/readers; `source-transcript-status.jsx` uses `useThinkingState` with `useSyncExternalStore` and `subscribeThinkingClock`, releasing subscriptions when inactive/unmounted. No per-frame React state is used for elapsed time; clock updates only trigger when the reader snapshot changes.
- `useFinishedTaskHold` uses `createFinishedTaskHold`; its timer is disposed on unmount.
- Mode switch flips the `ChatThinkingSurface` provider value (`mode === "chat"`), so Chat thought surfaces do not leak into Code. Session changes and status keys remount rows.
- Thinking start/stop/mode switches are covered by `tests/chat-thinking.test.mjs` (reader lifecycle, stale clocks, restarts, mode/session identity).
- The local zh-CN session catalog now includes `Thought for {minutes}m {seconds}s`, `{minutes}m`, `{hours}h {minutes}m`, and `{hours}h` to mirror reference translation keys exercised by the reference-derived test.

### Code working line

- `source-transcript-status.jsx` derives `thinking`, `activity`, `waiting`, and `line` from pure model functions (`working-line-model.mjs`) and runtime clocks (`transcript-runtime-stats.mjs`), then renders `SourceWorkingLine` keyed by `animationResetKey`.
- Generated `WorkingLine` renders status text, Spark/activity mark, token counter, retry/error states, and WAAPI/counter effects. All generated working-line modules import only siblings, React, the local adapter module, or view-tabs semantic names (checked by `working-line.test.mjs` D1 test).
- **Reduced motion:** local adapter seam routes `shared-frame.mjs`'s reduced-motion store (`Nm`) into `activity-mark.mjs` (`H()`) and updated `media-query.mjs` (`Di`) to read OS media plus `data-reduce-motion`, `data-local-motion`, `local-motion-change`, and attribute mutations via a `MutationObserver` that is created and disconnected inside the subscription. `useCountTween`/count tween and mark timing jump to final values instead of scheduling frames when reduced motion is on. Subscription setup/cleanup removes media listeners, window event listeners, and the observer.
- **Module state:** `activity-mark.mjs` tracks an owner token when clearing module-global `M`; an unowned/stale cleanup cannot clear a live owner's state across remounts/mode switches. Mode clock restarts on mode change (tested).
- Local retry/fallback-dot seam (`source-working-line-adapters.jsx`, `working-line-sheet-retry.mjs`, `activity-sprites.mjs`) is preserved; manifest hashes are updated for the changed generated modules.

### Spark

- `source-spark.jsx` uses shared reduced motion; loads the sprite strip lazily once; runs one `element.animate(...)` WAAPI animation per active instance; cancels on cleanup; removes the one-shot `finish` listener; guards finish callbacks with a cancelled flag; clears the persona fallback `setTimeout(..., 0)`; falls back to static SVG when the strip is unavailable.
- `spark-sprite-model.mjs` is pure deterministic frame/model math; `tests/spark-sprite-model.test.mjs` covers frames, wrap, and reduced-motion/static behavior.

---

## 5. Duplicate loops, timers, listeners, and cleanup inventory

| Owner | Animation driver | Listeners/observers/timers | Cleanup |
| --- | --- | --- | --- |
| `source-pet.jsx` | Lottie SVG playback (single loop flag) | `local-motion-change` + media `change` via shared store; `DOMLoaded` (removed); document `visibilitychange` | Effect cleanup removes `DOMLoaded`, destroys instance, clears ref; visibility effect removes listener; shared store unsubscribes |
| `landing-texture/host.mjs` | none | 3000 ms reveal `setTimeout`; document `visibilitychange` | Clear timer, remove listener; live flag guards async load |
| `landing-texture/layer.mjs` (`Me`) | one rAF loop inside `createLandingTexture` | Texture setup: `ResizeObserver`, `MutationObserver`, media `change`, parent pointer/key listeners, document `visibilitychange`, window `focus`/`blur`, canvas context lost/restored, 500 ms hide timer; layer 500 ms `onGone` timer | `destroy()` kills loop, removes all listeners/observers, cancels timers, releases context/lose-context; unmount clears hide timer |
| `landing-texture-performance.mjs` | single rAF with deadline scheduling | `visibilitychange`, `focus`, `blur` | `destroy` cancels frame and removes three listeners; `redraw` blocked while paused/hidden/blurred |
| `source-transcript-status.jsx` | clocks via external store | finished-task hold timer, clock subscriptions | Disposed on unmount/change |
| `generated/working-line/activity-mark.mjs` | WAAPI sprite animation + fallback timers | WAAPI finish/promise, fallback timeout, shared reduced-motion subscription | Cancels animation, clears timeout, owner-guarded module state; unsubscribes |
| `generated/working-line/media-query.mjs` (`Di`) | none (state only) | OS media `change`, `local-motion-change`, root-attribute `MutationObserver` for reduced-motion query | Removes listener and disconnects observer in unsubscribe |
| `source-spark.jsx` | one WAAPI animation | WAAPI finish listener (once), persona fallback `setTimeout(..., 0)` | Cancels animation, removes finish listener, clears timer |
| `source-preview-pane.css` | CSS keyframe animations/transitions | n/a | Reduced-motion rules for both OS and in-app settings |

No duplicate rAF loop or duplicate observer survives normal mount/unmount, toggles, or rapid remounts (verified with controlled DOM in `landing-texture-host.test.mjs` and `landing-texture-performance.test.mjs`).

---

## 6. CSS animation and reduced motion

- `source-preview-pane.css` has OS `@media (prefers-reduced-motion: reduce)` and in-app `html[data-reduce-motion="true"]` rules that disable animations for `.spv-takeover`, `.spv-takeover-mark span`, `.spv-developer-mode`, `.spv-receipts-popover`, `.spv-tab*`, and `.spv-agent-activity` animation/transition paths covered by the local rules.
- Animations use `transform`/`opacity` (for example `spv-takeover-in` uses translate/scale/opacity). No global `will-change` was added; existing targeted `will-change` uses in `source-transcript.css` and `source-sidebar-drag.jsx` remain targeted, and `source-split-view.css` resets pane `will-change: auto`.
- Reduced motion is targeted rather than a blanket `* { animation: none }` kill. `tests/reduced-motion-css.test.mjs` parses every renderer stylesheet with PostCSS and verifies each local keyframe animation/movement transition has both OS and in-app reduce coverage.
- Tailwind `motion-reduce:*` utilities cover OS preference where generated classes include them; the in-app setting is additionally handled in JS via the shared store and adapter seam.

---

## 7. Reference comparison (rendering behavior)

Reference source: `D:\OpenClaudeDesktop-reference\new-2.42304.0`. Reference installed snapshot chunks (`../reference/installed-2.42304.0-20261017/ion-dist/assets/v1`) are not present locally; parity was checked against reference source files.

| Area | Reference behavior | Local behavior after fixes |
| --- | --- | --- |
| Crab loop | Single `loop: listeningLoop && !reduceMotion` flag; no `complete` restart listener | Matches reference loop model, plus hidden-document pause/resume and shared in-app reduced-motion store; local divergence comment and explicit refs are documented in `source-pet.jsx` |
| Crab active asset/workflow | `clawd-laptop.json`, lazy `lottie-player.js`, 80 px replay button | Preserved unchanged |
| Landing host/reveal/lazy layer | Same `host.mjs` bindings and lazy `import("./layer.mjs")` | `host.mjs` unchanged from reference; local adapter seam provides `chunkDependencies` |
| Landing frame loop | Reference `createLandingFrameLoop`/`redraw` could draw while hidden; local guard added to `redraw` (`drawable()`) | Local-only performance hardening; single loop and DPR/pixel caps match reference |
| Landing context loss | Reference `ke` hid canvas/tore down without `preventDefault`, restore listener, or recreation; `Me` destroyed on hide-before-ready and could not recreate | Local extractor-aware patch adds `preventDefault`, one-shot `webglcontextrestored`, generation-based recreation in `Me`, deferred creation until first shown, and `setRunning(i && a)` |
| Working-line in-app reduced motion | Reference `media-query.mjs`/`activity-mark.mjs` read only OS `matchMedia`; module-global `M` retained state | Local patch routes shared reduced-motion semantics into `activity-mark.mjs` and `media-query.mjs`, adds owner-guarded reset; local retry/fallback seam preserved |
| Working-line rendering/tokens | Same generated `WorkingLine` bindings/assets | Preserved; manifest hashes updated for patched modules |
| Thinking indicator | Same `chat-thinking-model`/surface semantics | Local zh-CN translation keys added to mirror reference keys; lifecycle tests added |
| Spark | Same `source-spark.jsx`/model/asset | Unchanged |
| CSS reduced motion | Reference test expects full OS + in-app coverage; local preview-pane CSS lacked `.spv-takeover` in-app and `.spv-receipts-popover` both | Local rules added; PostCSS test covers every local stylesheet |

---

## 8. Unused / do-not-remove inventory

- Static graph analysis from `main.jsx` shows no statically unused animation source or generated module. No animation file was deleted.
- Do not remove:
  - `apps/desktop/public/reference/clawd-laptop.json`, `lottie-player.js`, and other `public/reference/*` assets copied by `scripts/prepare-ui.mjs` and required by the pet/sprite models.
  - `apps/desktop/src/generated/working-line/activity-sprites.mjs` local retry/fallback-dot changes and `working-line-sheet-retry.mjs`; manifests pin their hashes.
  - `docs/animations/lifecycle.md` (repository-level lifecycle contract).
  - Generated landing export aliases (`landingConfig`, `landingGrid`, `landingHash`, etc.) — they are generated public exports.
- `reference` tests/snapshots are not present locally; skip them explicitly rather than deleting or faking the artifacts.

---

## 9. Prioritized recommendations

1. **Keep generated artifacts aligned with extractors and manifests.** Extractor execution currently requires missing `tools/node_modules/prettier`, `tools/node_modules/playwright`, and the reference snapshot path. Restore those dev artifacts in CI and run `extract-landing-texture.mjs` / `extract-working-line.mjs` with a diff check against checked-in generated files and manifest hashes before merging future generated edits.
2. **Add a real-browser WebGL smoke check to release/manual QA.** Node tests cover lifecycle and mock WebGL calls (including unavailable WebGL and context loss/restore), but pixel/shader output and real GPU context-loss timing cannot be verified in Node. Include the manual checklist in `optimization-report.md`.
3. **Monitor frame budget and stall callbacks in production telemetry.** The loop reports `onLate`/`onStall`; wire diagnostics where available instead of adding user-facing telemetry without approval.
4. **Keep reduced-motion coverage enforced in CI.** `reduced-motion-css.test.mjs` and the shared store tests catch new animation rules or generated components that ignore the in-app preference.
5. **Resolve pre-existing `preview-service.test.mjs` failures separately.** They are outside the animation scope and unchanged from baseline; do not weaken tests or hide them in animation verification reports.

---

## 10. Investigation limits

- Node cannot run real WebGL2 shaders or produce pixels; `landing-texture-host.test.mjs` uses a controlled DOM and minimal WebGL2/2D mock (`optional` context), validates lifecycle/calls/observers/frame scheduling, and explicitly covers WebGL-unavailable and context loss/restoration behavior. It does not claim visual shader output or GPU behavior.
- Reference snapshot chunks, `prettier`, `playwright`, and `tests/fixtures/transcript-css-cascade.mjs` are missing locally, so reference-only snapshot/chunk/cascade assertions are skipped with explicit reasons and extractors were not executed; alignment between extractors and generated files was verified statically/manually and generated manifest hashes are checked by tests.
- Real Electron window visibility/focus and OS reduced-motion changes were not verified in a launched desktop window by Node tests; manual QA checklist covers this.
