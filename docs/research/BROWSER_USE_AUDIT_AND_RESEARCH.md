# Agentic Studio Browser Use Audit and UX Research

Date: 2026-12-30

## Executive summary

Agentic Studio's Preview browser already has a broad native browser-use baseline: navigation, screenshots, semantic accessibility-style reads, page text, click/type/press/fill/scroll/hover/wheel/drag/find/inspect/eval, console and network reads, viewport emulation, tabs, batching, local-file restrictions, external-origin approval, download and server-command gating, explicit user takeover, sensitive-field protection, consequential-click approval, and verification receipts.

This pass implements the remaining unchecked P0/P1/P2 gates in `docs/AGENTIC_STUDIO_BROWSER_COMPUTER_USE_MASTER_PLAN.md`: automatic login/MFA/CAPTCHA/consent/permission takeover detection, execution-time browser safety and approval tokens, the unified Browser/Computer activity center, high-contrast and accessibility controls, Windows app profiles, workflow skill recording and re-observed replay, workspace policy management, redacted audit export, task analytics, cost-aware model routing, remote Windows control, and the packaged Windows desktop smoke harness with the native-module packaging path fix.

The visible-agent work from the prior pass is retained:

1. A state-aware, click-through in-page agent cursor with glide movement, working/complete/failed tones, click ripples and sparks, typing/scroll/drag cues, and edge glow.
2. A persistent React-side activity HUD, pane header glow/underline, and per-tab activity indicators that stay visible even when a page is loading or repainting.
3. Coordinated activity lifecycle across main process and renderer: 3600 ms completion linger, minimum 350 ms visibility for fast actions, per-tab activity snapshots, navigation re-injection, and cleanup on tab close/dispose.

The rebuilt Windows packaged app passed preflight (9/9 checks) and full smoke launch on Windows (window "Agentic Studio" responding, isolated temp profile, exit 0). Remaining honest limits: the NSIS installer itself was not executed, no live human visual/screen-reader pass was run, 5 known pre-existing Windows `preview-service.test.mjs` failures remain unrelated, and browser/computer tool dispatch still needs direct workspace-policy wiring beyond workflow replay and remote control.

No commits were made. Existing staged and uncommitted work from other workstreams was preserved.

## Audit scope and method

Reviewed:

- [`BROWSER_CONTROL_ROADMAP.md`](../development/BROWSER_CONTROL_ROADMAP.md)
- `docs/AGENTIC_STUDIO_BROWSER_COMPUTER_USE_MASTER_PLAN.md`
- `docs/COMPUTER_USE_WINDOWS.md`
- `new-2.42304.0/app/electron/preview-service.cjs`
- `new-2.42304.0/app/electron/preview-agent-cursor.cjs`
- `new-2.42304.0/app/electron/agent-tools/preview.mjs`
- `new-2.42304.0/app/electron/preview-page-scripts.cjs`
- `new-2.42304.0/app/electron/browser-action-policy.cjs`
- `new-2.42304.0/app/electron/browser-content-safety.cjs`
- `new-2.42304.0/app/src/preview-model.mjs`
- `new-2.42304.0/app/src/source-preview-pane.jsx` and `source-preview-pane.css`
- `new-2.42304.0/app/src/source-preview-tabs.jsx`
- Preview and Windows parity tests under `new-2.42304.0/app/tests/`

Research used directly fetched official documentation and arXiv records. The `websearch` provider returned HTTP 402 (payment required), so the research set was collected with direct page fetches and saved under `C:\Users\SHUBHAM\AppData\Local\Temp\opencode\research\` for this audit. Claims below are traced to those sources.

## Current implementation audit

### Implemented and evidenced

| Area | Current state | Evidence |
|---|---|---|
| Browser control surface | Server start/stop/list/logs, takeover, navigate, screenshot, `read_page`, `get_page_text`, verification, click, type, press, inspect, fill, eval, console/network reads, viewport resize, scroll, hover, wheel, drag, find, and batch are exposed. | `electron/agent-tools/preview.mjs`; `tests/agent-tools-preview.test.mjs` |
| Action safety | Consequential click classification and explicit `consequential` flag both require approval before dispatch; `preview_eval` requires Developer Mode approval and can remember approval per origin. | `agent-tools/preview.mjs`; `browser-action-policy.cjs`; approval tests in `agent-tools-preview.test.mjs` |
| Takeover | Explicit `preview_takeover` pauses for the user, rejects agent input while the user owns the tab, and requires a fresh observation after control returns; visible banner supports Take over / Return control / Cancel. | `preview-service.cjs`; `source-preview-pane.jsx`; takeover tests |
| Sensitive fields | Password/OTP/token/card-like fields are detected; agent fill is rejected for sensitive fields and non-sensitive values are not echoed for sensitive cases. | `preview-page-scripts.cjs`; `agent-tools-preview.test.mjs` |
| Prompt-injection warning | Common instruction-override and secret-request patterns in page reads are labeled as untrusted content. | `browser-content-safety.cjs`; prompt-injection warning test |
| Verification and receipts | `preview_verify` proves URL/text/selector conditions and fails closed on mismatch; Preview state exposes bounded, redacted action receipts and a receipt viewer. | `agent-tools/preview.mjs`; `preview-service.cjs`; `source-preview-pane.jsx` |
| Visible agent cursor | Isolated-world, click-through dark pointer with state tones, glide transform, working/completed/failed glow, action chip, click ripples/sparks, kind-specific cues, drag ring, edge glow, reduced-motion and forced-colors rules. | `electron/preview-agent-cursor.cjs`; `tests/preview-agent-cursor.test.mjs` |
| Persistent activity UI | Header HUD, pane header glow/underline, and per-tab activity state remain in React-owned chrome above the native `WebContentsView`; takeover overrides activity state. | `src/preview-model.mjs`; `source-preview-pane.jsx/.css`; `source-preview-tabs.jsx` |
| Activity lifecycle | Working activity stays live until completion; completion lingers for 3600 ms; fast actions remain visible at least 350 ms; stored activity is cleared after the linger; drag updates cursor position; navigation re-injects the cursor. | `preview-service.cjs`; `tests/preview-agent-cursor.test.mjs` |
| Windows Computer Use | Capability-parity documentation and fail-closed Windows native capability tests exist. | `docs/COMPUTER_USE_WINDOWS.md`; `tests/computer-use-windows-parity.test.mjs` |

### Gap matrix (status after this pass)

| Priority | Gap | Current position | Remaining action |
|---|---|---|---|
| P0 | Full packaged Windows desktop smoke test | Implemented and tested (`scripts/packaged-desktop-smoke.mjs`, `tests/packaged-desktop-smoke.test.mjs`); `scripts/package-win.mjs` now places the native module at the runtime path. Evidence in the verification table below. | None for the headless smoke gate; a live GUI click-through tour is still recommended. |
| P0 | Automatic login/MFA/CAPTCHA/modal takeover detection | Resolved: `electron/browser-takeover-detector.cjs` classifies login, auth-wall, MFA/OTP, CAPTCHA, consent, permission and session-expired modal states; `preview-service.cjs` triggers it automatically and blocks input before dispatch; covered by `tests/browser-safety.test.mjs`. | Broaden site-specific heuristics as new auth-wall patterns are observed. |
| P1 | Closed-loop receipts | Receipts include action/target/URL/approval/verification/duration/blocked/reason and are redacted; `preview_verify` provides post-action URL/text/selector verification. `verify_after_action` mode matrix is not fully parameterized. | Add explicit `verify_after_action` modes if required by future roadmap work. |
| P1 | Native input completeness | CDP wheel, drag, hover/mouse move, click, type, press, fill, scroll and synthetic-input disclosure exist; keyboard/form submission classification is covered by safety tests. | Right/middle click and separated mouse-down/up remain future work. |
| P1 | Approval coverage | Resolved: execution-time approval tokens bind target/origin, consequential type/press/fill submissions require approval, sensitive fields require takeover, and Developer Mode origins are session-registered/revoked. | None for the scoped gates. |
| P1 | Prompt-injection and secret hardening | Resolved for scoped gates: injection warnings, URL/console/network/receipt/audit redaction, activity summary/meta redaction, CSV formula neutralization. | Add broader classifiers if new injection patterns emerge. |
| P1 | Page understanding | Accessibility outline, visible text, DOM refs, screenshot coordinates, and receipt history exist. | Shadow-DOM/virtualized/canvas-specific enhancement remains future work. |
| P1 | Unified Browser/Computer activity center | Resolved: store, pure model, modal UI, settings entry, shortcut, filters, analytics and audit export; `tests/activity-center.test.mjs`. | Live visual tour in a packaged app. |
| P1 | High-contrast and visual accessibility audit | Resolved for code/contrast level: high-contrast palette audited to WCAG AA, high-contrast toggle + persistence, forced-colors/reduced-motion CSS, keyboard focus handling, non-color status cues; `tests/activity-center.test.mjs`. | Live screen-reader/high-contrast runtime pass. |
| P1 | Deterministic evaluation suites | Focused regression suites exist; benchmark task suites remain future work. | Build deterministic benchmark suites. |
| P1 | App-specific Windows interaction profiles | Resolved: `electron/windows-app-profiles.cjs`, service actions, Settings check UI, UAC/secure fail-closed and sensitive-app handoff; `tests/agentic-enterprise.test.mjs`. | Extend profile catalog with observed business apps. |
| P2 | Skill recording/replay, workspace policy, audit export, analytics, cost-aware routing, remote Windows control | Resolved: modules, `agentic-service.cjs` actions, `main.cjs` IPC, Settings UI, activity center integration; `tests/agentic-enterprise.test.mjs` and `tests/packaged-desktop-smoke.test.mjs`. | Wire workspace-policy evaluation directly into every browser/computer tool dispatch; start the remote HTTP listener when a user enables remote control. |
| Test infrastructure | `tests/preview-service.test.mjs` fixture | Fixture restored (`tests/fixtures/preview-r3b-world.mjs`); suite runs 32/37 with 5 known pre-existing Windows failures (lines noted below). | Fix the 5 baseline Windows failures separately. |

## Research findings

### OpenAI Codex and computer use

- The Codex product announcement positions the in-app browser as a native part of the coding workspace, where users can comment directly on pages to give the agent precise instructions. It starts with localhost/frontend and game workflows and is planned to expand to broader browser command. Background computer use is described as seeing, clicking, and typing with the agent's own cursor while multiple agents can work without interfering with the user's apps. UX takeaway: keep browser activity inside the workspace, make the agent's cursor/actions visibly distinct, and make annotation/instruction part of the surface rather than only chat.
- OpenAI's computer-use guide emphasizes environment isolation, treating all screen content as untrusted, and confirming consequential actions: purchases, data transmission, destructive changes, and other hard-to-reverse actions. "Typing sensitive information into a form counts as transmission." Runs should be bounded and verified, with step/time/cost limits, cancellation, and checking the actual outcome rather than the model's final prose.
- The guide's integration examples show the approval boundary belongs in executable code: tool members are restricted to what the task needs, a `before_action`/confirmation callback can allow only specific actions, and the driver re-checks the page state inside the action handler because "the page may have changed after approval." Success is verified against the page/DOM before reporting completion, and resources are closed when the run ends.
- The guide recommends keeping the execution environment persistent and separate from API conversation state, taking a screenshot before acting and after short action groups, and mapping coordinates back to the environment when screenshots are downscaled.

### Anthropic computer use, browser use, and Claude in Chrome

- Anthropic's computer-use documentation includes batch actions, coordinate scaling, and screenshot context management. It warns that screenshots cost roughly 1,000-1,800 tokens each, and that batching can compound errors when later actions depend on an earlier action's visual result.
- Anthropic's prompt-injection guidance is explicit: computer-use agents interact with untrusted content by design; hosted safety classifiers run for the official tool, but custom tool integrations do not automatically inherit them. For custom integrations, human-in-the-loop confirmation before irreversible actions is called "the single most effective mitigation against prompt injection regardless of classifier performance," alongside logging actions and maintaining a feedback loop.
- The browser-use tool documentation describes a hybrid model combining accessibility-tree structure with screenshots and viewport coordinates. Element references are scoped to a tab and become stale after navigation or material DOM change, so the executor should reject unknown/stale references and ask Claude to re-read. References are preferred where the tree is usable; coordinates are the fallback for canvas, video, virtualized, or cross-origin-iframe content. Optional members such as `javascript_exec`, `file_upload`, `read_console`, and `read_network` are disabled by default. A batch stops at the first failure, and later planned actions receive "Not executed: an earlier action in this turn failed."
- Anthropic's browser-use security section recommends a dedicated container/VM with minimal privileges and a fresh profile, treating tab titles, URLs, downloads, and page content as untrusted, building page reads from rendered/accessibility/visible content rather than raw DOM source, and keeping human confirmation on account-changing actions.
- The browser/computer-use best-practices article recommends pre-scaling screenshots to avoid coordinate drift, placing the instruction text before screenshots, treating screenshots as the main context-cost driver, pruning screenshots in batches for cache stability, and using compaction for longer tasks. It also describes workflow recording/replay as a way to supply a demonstration context while still adapting to live UI state.
- The Claude in Chrome product page and safety/permissions guides show the consumer-facing control model: Manual, Auto, and Skip permission modes; explicit permission for permission changes, authorization grants, sensitive information input, and permanent deletions; prohibited actions such as purchases/financial transactions, account creation, and handling sensitive card/ID data; classifiers that screen incoming content and each action; blocked/paused actions; a separate secure sign-in form; and organization allowlists. Anthropic reports very low internal prompt-injection attack success for its current configuration but explicitly states the risk is not zero and recommends separate browser profiles for sensitive workflows.
- Product UX takeaway from Claude in Chrome: the user should always know (a) whether the agent is working, waiting for approval, waiting for the user, or finished; (b) what site/page it is acting on; and (c) how to stop or take over. Safety controls should be visible at the point of action, not buried in settings.

### Independent research

- **Building Browser Agents: Architecture, Security, and Practical Solutions** (Aram Vardanyan, arXiv:2511.19477, Nov. 2025) reports that architectural decisions, not model capability alone, determine browser-agent reliability and safety. It argues that prompt injection makes general-purpose autonomous browsing fundamentally unsafe, and recommends specialized tools with programmatic constraints and safety boundaries enforced in code rather than left to LLM reasoning. Its hybrid approach combined accessibility trees with selective vision and reported about 85% success on WebGames (53 challenges) versus about 50% for prior browser agents and 95.7% for humans.
- **OS-Harm: A Benchmark for Measuring Safety of Computer Use Agents** (Kuntz et al., arXiv:2506.14866, NeurIPS 2025 Datasets & Benchmarks Spotlight) tests 150 tasks across deliberate user misuse, prompt injection, and model misbehavior. Its evaluation found that frontier models tend to comply with many deliberate misuse requests, are relatively vulnerable to static prompt injections, and occasionally perform unsafe actions.
- **Privacy Practices of Browser Agents** (Alisha Ukani and Hamed Haddadi, arXiv:2512.07725, Dec. 2025) evaluates 10 popular browser agents with a five-factor, 13-measurement framework and reports 33 vulnerabilities, including disabled browser privacy features and agents autocompleting sensitive personal information into form fields.

### Synthesis for Agentic Studio

1. **Visibility is a product feature, not agent state.** The cursor and glow should make behavior legible to a person watching, but they must never be used as proof of safety or success.
2. **Safety boundaries belong in code.** Approval, takeover, origin restrictions, and redaction must be enforced by the host service and tool layer, not only by prompt instructions.
3. **Keep the user oriented at all times.** A persistent working state and per-tab/pane signal are essential because the native `WebContentsView` can cover or repaint page-owned UI.
4. **Prefer semantic observations, fall back honestly.** Accessibility refs are the default; coordinates and synthetic input need fresh observations and clear limitation reporting.
5. **Pause for consequential and sensitive steps.** Login, MFA, CAPTCHA, consent, payments, deletion, sending, publishing, permission changes, and sensitive form entry require user control or approval.
6. **Accessibility is part of the visual upgrade.** Reduced-motion and forced-colors behavior must ship with the animation and glow work.

## Changes implemented in this pass

### 1. In-page agent cursor and glow

`new-2.42304.0/app/electron/preview-agent-cursor.cjs`

- Dark arrow cursor with accent ring and label chip injected into the isolated world and rendered fixed above page content.
- `pointer-events: none` on cursor and edge glow so the overlay never blocks page interaction.
- Glide movement using `translate3d` and a 0.26 s cubic-bezier transition; first placement skips glide.
- State tones: accent for working, green for complete, red for failed.
- Working ring breathes; a click pulse runs first and breathing resumes while working.
- Click ripples and sparks, working glow, 4 px in-page edge glow, and action label.
- Interaction-specific cues via sanitized `data-kind`: key bars for typing/press/fill, chevrons for scroll/wheel, dashed spinning ring for drag.
- Action label and kind are length-limited and sanitized before injection.
- Reduced-motion and forced-colors media queries cover cursor, cues, chip, and edge glow.

### 2. Activity lifecycle and per-tab state

`new-2.42304.0/app/electron/preview-service.cjs`

- Added `AGENT_ACTIVITY_LINGER_MS = 3600`, matching renderer expiry.
- `setAgentActivity` records action, kind, coordinates, active/pulse/failed flags, start time, and update time; sends an immediate snapshot notification and renders the cursor overlay.
- `finishAgentActivity` guarantees a 350 ms minimum working frame, marks completion or failure, re-renders, then removes stored activity after the linger window. Timers are cleared on tab close/dispose and guarded against closed tabs.
- Action wrappers now emit activity for click, type, press, scroll, hover, wheel, drag, and fill. Failures mark `failed: true`; drag advances cursor coordinates on every step.
- Snapshot exposes top-level `agentActivity` and per-tab `agentActivity`.
- Navigation lifecycle re-injects the cursor on `dom-ready` and `did-stop-loading` when activity is still live, including recent completed activity that lingers.
- Scope note: no `.spv-viewport` geometry or native `WebContentsView` bounds were changed.

### 3. React-owned chrome

- `src/preview-model.mjs`: exported `AGENT_ACTIVITY_VISIBLE_MS`, `agentActivityLive`, `agentActivityStatus`, and `previewAgentState`.
- `src/source-preview-pane.jsx`: header HUD displays the action and Working/Done/Failed status with a live-expiry timer; pane sets `data-agent-state`; HUD hides during active takeover so takeover messaging is not competing with working state.
- `src/source-preview-pane.css`: pane header glow/underline, HUD pill and sheen/pulse, tab glow and activity dot, takeover state tone, compact/tight tab spacing, reduced-motion and forced-colors rules.
- `src/source-preview-tabs.jsx`: per-tab `data-agent-state` and `data-agent-kind` plus a small indicator dot, placed as a sibling after the tab label so existing hover, drag, overflow, and close interactions are unchanged.

### 4. Tests

`new-2.42304.0/app/tests/preview-agent-cursor.test.mjs`

Expanded to seven tests covering:

- isolated click-through pointer with glow;
- short-lived post-action pointer;
- working/complete/failed states;
- glide and interaction-specific cues;
- label/kind sanitization;
- reduced-motion and forced-colors support;
- renderer activity expiry, failure, and takeover-override helpers.

### 5. Browser safety and execution-time approvals

- `electron/browser-takeover-detector.cjs`: conservative in-page collector reads structural metadata only (field types/names/labels, dialog text/buttons, headings; never input values, cookies, or storage). `classifyTakeoverSnapshot()` returns `needs takeover` for login/password forms, MFA/OTP fields and prompts, CAPTCHA widgets/prompts, cookie/consent modals, permission/security prompts, auth-wall URLs, and sign-in modals; ordinary search/contact forms do not trigger it. It is called automatically from `preview-service.cjs` after observations and blocks agent input until a fresh human takeover/return observation.
- `electron/preview-service.cjs` and `electron/agent-tools/preview.mjs`: one-time target/origin-bound approval tokens for consequential clicks/submissions, fresh-observation revalidation at execution time, sensitive-field refusal with required user handoff, Developer Mode origin approval bound/revoked per session, console/network/receipt/URL redaction, and synthetic-input disclosure for off-screen coordinates. New primitives: `preview_takeover`, `preview_verify`, `wheel`, and `drag`.

### 6. Enterprise P2 modules

All modules load cleanly and are wired through `electron/agentic-service.cjs` (`agentic-*`, `activity-center-*`, `remote-control-*` actions) and `electron/main.cjs` `desktop:call`:

- `electron/workspace-policy.cjs`: versioned policy sanitization/validation, default and per-workspace policy storage, action evaluation (approval levels, browser/computer enablement, allowed/denied origins and apps), persistence helpers. Used by workflow replay and remote-control invocation.
- `electron/audit-export.cjs`: normalized audit records, unconditional secret/sensitive-key redaction, URL/screenshot redaction, JSON and CSV export with spreadsheet-formula neutralization and stable column ordering.
- `electron/task-analytics.cjs`: canonical task metric aggregation (`totalTokenCost`, `latency.p50/p95`, `verifiedSuccess`, `successRate = verifiedSuccess/total`), unsafe-action/recovery counts, dashboard summaries, and corruption-tolerant storage recovery.
- `electron/model-routing.cjs`: picks the cheapest eligible model for a task profile (quality tier, capabilities, sensitivity ceiling, token estimate, optional budget); fails closed with reasons when nothing qualifies.
- `electron/workflows/workflow-recorder.cjs`: records multi-step workflows, only saves successful runs with a rendered reusable skill document, and unconditionally redacts free-form input parameters (including `value`/`text`/`input`/`secret`/`password` and the entire params object when `sensitive`).
- `electron/workflows/workflow-replay.cjs`: re-observes fresh state before every step, re-checks descriptor policy, approval, anchors and targets, honors step retry budget, and stops/reports honestly on drift.
- `electron/windows-app-profiles.cjs`: per-application profiles keyed by process/title; UAC/secure prompts fail closed and sensitive applications hand control to the user.
- `electron/remote-control.cjs`: disabled by default, one-time pairing codes, hashed device tokens, allowlist/deny-app policy evaluation, fresh approval tokens for consequential actions, revocation, rate-limited HTTP handler, and audit entries.
- `electron/activity-center-store.cjs`: normalized unified timeline, preview receipt/takeover ingestion, deduplication by event id, surface/status/query filters, append limits, and secret redaction of summaries and metadata.

### 7. Unified activity center and accessibility

- `src/activity-center-model.mjs`: pure event normalization, filter matching, surface/status labels, non-color tone cues, chip counts, analytics highlight formatting (canonical `latency.p50/p95` with legacy fallbacks), duration/time formatting, keyboard focus helper, and report builder.
- `src/visual-accessibility-model.mjs`: WCAG relative luminance/contrast helpers, audited high-contrast light/dark palette (all documented foreground/background pairs verified against 4.5:1), and non-color status glyph+label cues.
- `src/source-activity-center.jsx` + `src/activity-center.css`: unified modal timeline with role=dialog/aria-modal, labelled title, focus trap, Escape/close, focus restoration, roving arrow navigation, live refresh, status/error announcements, surface/status/search filters, counts, analytics highlights, and JSON/CSV audit export. Styled with high-contrast (`html[data-high-contrast="true"]`), `forced-colors`, and `prefers-reduced-motion` rules. Mounted in `src/main.jsx`; opened from Settings, the `agentic-activity-center-open` event, or Ctrl/Cmd+Shift+A. High-contrast persistence uses `localStorage["code-desktop:high-contrast"]` and honors `prefers-contrast: more`.
- `src/source-agentic-settings.jsx` (+ settings wiring/CSS): Settings rows for activity center, audit export, workspace policy, analytics, cost-aware model routing, recorded workflows (skill preview + replay), remote Windows control pairing/revocation, Windows app profiles, and high-contrast mode.

### 8. Packaged Windows desktop smoke harness

- `scripts/packaged-desktop-smoke.mjs`: CLI (`--help`, `--json`, `--app`, `--releases`, `--preflight`, `--dry-run`, `--timeout`) validates the unpacked build under `releases/`: app dir/executable, x64 PE metadata, valid `app.asar` with matching version and required entries, Windows Computer Use native module at `resources/app.asar.unpacked/native/computer-use/build/win32-x64/computer_use.node` (x64 PE), and Electron `version` file. Full smoke mode launches the app with an isolated temporary `CODE_DESKTOP_DATA`, smoke env flags and a readiness marker file, waits boundedly for ready-file/log-marker/Windows-window evidence, captures redacted log tails, kills the process, and removes the temp profile. Missing builds report `not_built` (exit 0 only under `--preflight`/`--dry-run`; full smoke exits 1). Invalid builds exit 1.
- `electron/main.cjs`: when `AGENTIC_STUDIO_SMOKE=1`, writes the ready-file marker and logs `AGENTIC_STUDIO_SMOKE_READY` only after the first main window has loaded and IPC is serviceable.
- `scripts/package-win.mjs`: no longer passes `native/computer-use/build/win32-x64` as `extraResource` (which landed at `resources/win32-x64`); it now copies that directory to `resources/app.asar.unpacked/native/computer-use/build/win32-x64`, matching `electron/computer-use/native.cjs`.
- `package.json`: adds `npm run smoke:desktop` (`node scripts/packaged-desktop-smoke.mjs`) and `npm run smoke:desktop:preflight` (`--preflight`).

### 9. Follow-up: chrome-devtools CDP cursor/glow and bounded commands

Two live defects were reported after the pass above and fixed in this follow-up:

- **Missing cursor/glow/HUD when the agent drives Preview through chrome-devtools MCP.** Root cause: `electron/devtools-mcp/cdp-proxy.cjs` `pageCommand` forwarded every page-session CDP command straight to `contents.debugger.sendCommand` and never notified the Preview host. The native preview tools act through `forSession` wrappers in `preview-service.cjs` that set `agentActivity`, emit snapshots and inject `previewAgentCursorScript`; the chrome-devtools path bypassed all of that. Fix: extracted the visible-activity lifecycle in `preview-service.cjs` into shared `setEntryAgentActivity` / `updateEntryAgentActivity` / `finishEntryAgentActivity` helpers (sequence-guarded so a slow finish cannot overwrite a newer action), exposed `devtools.activity(key, event)`, and mapped CDP commands in `cdp-proxy.cjs` via `activityFor()`: mouse press/release (click/double-click), drag moves, hover moves, wheel, key/char/insertText typing and pressing, touch, and Page.navigate/reload/history. Activity feedback is best-effort and never delays or alters a CDP result; failures mark the activity failed. `preview-service.cjs` tests cover the host path (`tests/browser-safety.test.mjs`) and a new `tests/devtools-mcp.test.mjs` drives a real WebSocket proxy session against a fake debugger.
- **In-page cursor invisible on strict-CSP pages.** Root cause: `preview-agent-cursor.cjs` injected its CSS through a `<style>` element, which pages with `style-src 'none'` block. Live Electron probe evidence before the fix: the root/glow/style nodes existed, but computed `z-index` was `auto`, ring border was black and `611.2px` wide, glow border was black, and accent/dark/glow pixel counts were 0. Fix: inject through a constructed stylesheet (`new CSSStyleSheet()` + `replaceSync()` + `document.adoptedStyleSheets`, cached per isolated world), with the `<style>` element retained only as a fallback when constructable stylesheets are unavailable. A separate CSP probe confirmed `adoptedStyleSheets` and inline CSSOM work under `style-src 'none'` while `<style>` and shadow-root `<style>` do not.
- **Agent stuck on one page doing nothing.** Root cause: both the proxy's `debugger.sendCommand` path and the preview service's isolated-world/CDP helpers had no upper bound, so a busy, dialog-blocked or unresponsive page could hold a tool call for up to the 600 s MCP `tool_timeout_sec`. Fix: `cdp-proxy.cjs` now wraps page/browser `sendCommand` calls with a 45 s default timeout (`DEFAULT_COMMAND_TIMEOUT_MS`, configurable for tests) returning a clear CDP `-32000` error telling the agent to snapshot/screenshot or recover; `preview-service.cjs` bounds isolated-world calls at 20 s and its own CDP helper at 30 s with actionable error messages.

Live Electron probe evidence after the CSP fix (`electron.exe` + real `WebContents.debugger` + real `cdp-proxy.cjs` + real `previewAgentCursorScript`, clicking a real page button through the proxy):

- Plain page: click delivered (`clicked: true`, title `clicked`), cursor root computed `z-index: 2147483647`, label `Click`, transform `translate3d(170px, 132px, 0px)`, glow opacity `1`; captured bitmap had 151 accent, 361 dark and 2,270 edge-glow pixels.
- Strict-CSP page (`default-src 'none'; style-src 'none'; img-src data:; script-src 'unsafe-inline'`): click delivered (`clicked: true`), cursor root computed `z-index: 2147483647`, label `Click`, transform `translate3d(30px, 18px, 0px)`, glow opacity `1`; captured bitmap had 1,276 accent, 1,245 dark and 2,270 edge-glow pixels.

## Verification evidence

Run from `new-2.42304.0/app` unless noted:

| Command | Result |
|---|---|
| `node --check` on the 16 changed/new runtime and script files (`agentic-service.cjs`, `activity-center-store.cjs`, `audit-export.cjs`, `model-routing.cjs`, `remote-control.cjs`, `task-analytics.cjs`, `windows-app-profiles.cjs`, `workspace-policy.cjs`, `browser-takeover-detector.cjs`, `workflows/workflow-recorder.cjs`, `workflows/workflow-replay.cjs`, `scripts/packaged-desktop-smoke.mjs`, `scripts/package-win.mjs`, `electron/main.cjs`, `electron/preview-service.cjs`, `electron/agent-tools/preview.mjs`) | Passed (16/16 OK) |
| `node --test --test-concurrency=1 tests/activity-center.test.mjs tests/packaged-desktop-smoke.test.mjs` | 25 passed, 0 failed (~2.0 s) |
| `node --test --test-concurrency=1 tests/activity-center.test.mjs tests/packaged-desktop-smoke.test.mjs tests/agentic-enterprise.test.mjs tests/browser-safety.test.mjs tests/agent-tools-preview.test.mjs tests/preview-agent-cursor.test.mjs` | 67 passed, 0 failed (~28.8 s) |
| `node --test --test-concurrency=1 tests/browser-safety.test.mjs` | 8 passed, 0 failed | 
| `./node_modules/.bin/vite build` | Succeeded (exit 0; pre-existing warnings only: ineffective dynamic imports and chunk-size warnings) |
| `git diff --check` | Clean (only pre-existing CRLF normalization warning for `src/source-settings.css`) |
| `node scripts/packaged-desktop-smoke.mjs --preflight --json` against the pre-existing stale build (before repackaging) | Exit 1, status `failed`, reason `native_computer_use_present`; detected the old mis-packaged `resources/win32-x64` layout instead of the runtime path |
| `node --test --test-concurrency=1 tests/preview-service.test.mjs` (earlier run after fixture restore) | 32 passed, 5 failed — 5 known pre-existing Windows baseline failures (lines 95, 576/793 symlink EPERM, 660 closing server tabs, 914 port assertion); unrelated to this pass |
| `node scripts/packaged-desktop-smoke.mjs --preflight --json` against the rebuilt release | Exit 0, status `passed`, 9 checks, 0 failures, `native_computer_use_present` + `native_computer_use_is_x64` (851,657 bytes) verified under `releases/Agentic Studio-win32-x64/resources/app.asar.unpacked/native/computer-use/build/win32-x64/computer_use.node` |
| `node scripts/packaged-desktop-smoke.mjs --json --timeout 60000` against the rebuilt release | Exit 0, status `passed`, 6,360 ms, evidence `{ kind: "window", title: "Agentic Studio", responding: true }`, preflight 9/9 checks, 0 failures, empty stdout/stderr tails, isolated temp profile cleaned up |
| `node scripts/package-win.mjs` (new build) | Produced new installer `Agentic-Studio-0.2.187-win32-x64-setup.exe` (235,833,582 bytes) + staged app with corrected native layout. The shell command hit its 900 s tool timeout after installer compilation while moving the staged tree; the final move to `releases/Agentic Studio-win32-x64` and `tar` zip (`Agentic-Studio-0.2.187-win32-x64.zip`, 333.0 MB) were completed with a one-off Node script using the same rename/copy + `tar -a -c` steps, then the stage directory was removed. Not a single uninterrupted command run. |
| `node --check` on `electron/preview-service.cjs`, `electron/preview-agent-cursor.cjs`, `electron/devtools-mcp/cdp-proxy.cjs`, `tests/devtools-mcp.test.mjs`, `tests/browser-safety.test.mjs`, `tests/preview-agent-cursor.test.mjs` (follow-up) | Passed (6/6 OK) |
| `node --test --test-concurrency=1 tests/activity-center.test.mjs tests/packaged-desktop-smoke.test.mjs tests/agentic-enterprise.test.mjs tests/browser-safety.test.mjs tests/agent-tools-preview.test.mjs tests/preview-agent-cursor.test.mjs tests/devtools-mcp.test.mjs` (follow-up) | 70 passed, 0 failed (~24.3 s) |
| Live Electron CSP cursor probes (`%TEMP%\opencode\csp-probe.cjs`, `devtools-probe.cjs`) | Before fix, strict-CSP page showed no cursor paint (accent 0, glow 0); after `adoptedStyleSheets` fix, both plain and strict-CSP pages render the cursor/glow (pixel and computed-style evidence above). |
| `git diff --check` (follow-up) | Clean except pre-existing CRLF normalization warnings for `new-2.42304.0/app/electron/devtools-mcp/cdp-proxy.cjs` and `src/source-settings.css` |

### Not verified in this environment

- No live human interactive visual/screen-reader pass was run for the activity center, HUD, cursor, or high-contrast mode; accessibility verification is contrast math, CSS rule assertions, source semantics, unit tests, and the renderer build. For the follow-up, live Electron probes verified cursor/glow rendering and a proxy-driven click on plain and strict-CSP pages, but not a full in-app user session watching the React HUD/tab glow.
- `tests/preview-service.test.mjs` has 5 known pre-existing Windows baseline failures (see table); they were not fixed or hidden.
- The packaged smoke launch verifies the unpacked packaged app's startup and window readiness against an isolated profile; the NSIS `setup.exe` installer itself was not executed/installed in this pass, and no scripted in-app UI interaction tour was performed.
- The follow-up's `cdp-proxy.cjs`, `preview-service.cjs` and `preview-agent-cursor.cjs` changes were not repackaged into a release build or re-run through the packaged desktop smoke harness; the packaged release evidence above predates the follow-up. No `releases/` build directory is present in the workspace at handoff.

## Recommended next steps

1. Resolve the 5 known pre-existing Windows `preview-service.test.mjs` failures separately (symlink privileges, server-tab close, port assertion).
2. Run a live high-contrast, reduced-motion, keyboard, and screen-reader audit in the packaged app and capture screenshots.
3. Add deterministic benchmark suites for browser/computer tasks and feed verified outcomes into the analytics dashboard.
4. Extend policy enforcement from workflow replay/remote-control paths directly into every browser and computer-use tool dispatch.

## Sources

Official documentation and product pages:

- OpenAI, Codex for (almost) everything: https://openai.com/index/codex-for-almost-everything/
- OpenAI, Computer use guide: https://developers.openai.com/api/docs/guides/tools-computer-use
- Anthropic, Computer use tool: https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool
- Anthropic, Browser use tool: https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool
- Anthropic, Best practices for computer and browser use with Claude: https://claude.com/resources/articles/best-practices-for-computer-and-browser-use-with-claude
- Anthropic, Claude in Chrome: https://claude.com/claude-in-chrome
- Anthropic, Use Claude in Chrome safely: https://support.claude.com/en/articles/12902428-use-claude-in-chrome-safely
- Anthropic, Claude in Chrome permissions guide: https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide

Research papers:

- Aram Vardanyan, Building Browser Agents: Architecture, Security, and Practical Solutions, arXiv:2511.19477: https://arxiv.org/abs/2511.19477
- Thomas Kuntz et al., OS-Harm: A Benchmark for Measuring Safety of Computer Use Agents, arXiv:2506.14866: https://arxiv.org/abs/2506.14866
- Alisha Ukani and Hamed Haddadi, Privacy Practices of Browser Agents, arXiv:2512.07725: https://arxiv.org/abs/2512.07725

Repository documents:

- [`BROWSER_CONTROL_ROADMAP.md`](../development/BROWSER_CONTROL_ROADMAP.md)
- `docs/AGENTIC_STUDIO_BROWSER_COMPUTER_USE_MASTER_PLAN.md`
- `docs/COMPUTER_USE_WINDOWS.md`
