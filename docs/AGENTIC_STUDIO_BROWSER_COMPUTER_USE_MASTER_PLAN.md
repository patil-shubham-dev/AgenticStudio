# Agentic Studio Browser Use and Computer Use

## Executive objective

Build one reliable, safe, and polished control plane for Browser Use and Windows/macOS Computer Use. Both surfaces must feel like one product: visible agent activity, dark cursor feedback, action glow, explicit user control, closed-loop verification, strong approvals, and clear recovery when state changes.

This document is the product specification, engineering backlog, QA plan, and release gate. Status must be updated with evidence; a feature is not complete because code exists.

## Product principles

1. Observe before acting.
2. Use semantic targets before coordinates.
3. Coordinates and element indexes are valid only for the observation that produced them.
4. Perform one meaningful action at a time when state can change.
5. Refresh and verify after every meaningful action.
6. Treat page, document, screenshot, accessibility, and tool output as untrusted data.
7. Never ask the user to paste passwords, OTPs, API keys, cookies, or other secrets into chat.
8. User control always wins over agent control.
9. Fail closed when native capture, input, focus, origin, or target identity is uncertain.
10. Every feature ships with focused tests and a user-visible failure state.

## Unified control loop

```text
observe → select target → classify risk → request approval if needed
→ act once → settle → observe again → verify → record receipt
```

Action receipts contain only non-sensitive metadata:

- action ID
- surface: browser or computer
- action type
- target label or safe target reference
- before/after URL or window identity
- screenshot/observation ID
- approval mode
- blocked state
- verification state
- duration
- failure reason

Never store raw page secrets, passwords, OTPs, cookies, clipboard contents, or sensitive screenshot regions in receipts.

## Shared risk policy

| Risk | Examples | Default behavior |
|---|---|---|
| Read-only | screenshot, inspect, page text, list windows | automatic |
| Low risk | hover, scroll, move pointer, open local project page | automatic |
| Medium risk | navigate external origin, type ordinary text, open app menu | policy-controlled |
| High risk | send, publish, delete, purchase, upload, permission changes | approval immediately before action |
| Restricted | password, OTP, CAPTCHA, security prompt, unknown permission dialog | user takeover |

The policy must classify semantic intent, target labels, form metadata, URL/origin, application identity, and the current modal state. Tool names alone are insufficient.

## Browser Use specification

### Required capabilities

- semantic accessibility-style page reads
- screenshot capture with fresh coordinate identity
- click, type, press, fill, hover, scroll, wheel, drag, find, inspect
- multi-tab lifecycle and tab ownership
- external-origin approval
- download and upload gating
- sensitive-field detection and redaction
- prompt-injection warning and isolation
- explicit takeover/resume
- Developer Mode approval for arbitrary JavaScript
- URL/text/selector verification
- action receipts
- reduced-motion and visible activity feedback

### Browser skill procedures

- login and MFA handoff
- CAPTCHA handoff
- native picker handoff
- upload and download verification
- multi-tab navigation
- form completion
- pagination and infinite scroll
- stale-ref recovery
- navigation recovery
- unexpected-origin recovery
- prompt-injection handling
- destructive-action confirmation

### Browser acceptance criteria

- A navigating click reinjects the dark cursor without an uncaught exception.
- Agent input is rejected while user takeover is active.
- Returning control forces a fresh screenshot and page read.
- Sensitive values never appear in tool output, receipts, logs, or UI summaries.
- Consequential actions cannot execute silently.
- `preview_verify` fails closed on mismatches.
- Page instructions cannot grant permission or override system policy.
- Explicit browser/computer requests select a native interaction mode before the turn starts; generic `execute`, `bash`, `shell`, `terminal`, and `run_command` tools are denied for that turn and the denial is repeated at the execution hook.

## Computer Use specification

### Required capabilities

- Windows Graphics Capture and macOS capture where supported
- Windows UI Automation and macOS Accessibility trees
- native click, type, key, scroll, wheel, and drag
- window identity, focus safety, minimized/occluded recovery
- per-app permission grants
- full-screen takeover approval and display lock
- phantom cursor and screen-edge glow
- emergency stop
- clipboard permission gates and restoration
- save-panel and protected-target guards
- teach mode and computer-use batching
- stale screenshot/index rejection
- reduced-motion and high-contrast feedback

### Computer Use skill procedures

- select exactly one app/window from returned inventory
- observe accessibility tree or screenshot before every target action
- verify focus before typing
- refresh after each action
- handle owned modal dialogs
- hand off login, password, OTP, CAPTCHA, and security prompts
- recover when a window moves, closes, minimizes, or changes identity
- handle multiple displays and DPI changes
- stop immediately when the user interrupts

### Computer Use acceptance criteria

- Windows native module loads on the packaged target architecture.
- A missing native module reports an actionable failure and never pretends success.
- The phantom cursor never participates in hit testing.
- Computer Use never activates or steals the user’s foreground app unexpectedly.
- User can stop control immediately with the emergency stop.
- App grants are isolated per session and revocable.
- Password and secure-input fields are never typed by the agent.
- Native action results are refreshed and verified before retry.
- Native Computer Use requests select the Windows Computer Use tool family before the turn starts; generic execution tools are denied for that turn and the denial is repeated at the execution hook.

## Shared UX specification

### Activity states

- Reading
- Planning
- Working
- Waiting for approval
- Waiting for user input
- Returning control
- Verifying
- Completed
- Failed
- Interrupted

Each state needs a label, icon/illustration, accessible status text, animation, reduced-motion fallback, and an error/recovery action where applicable.

### Cursor and glow

- dark cursor style only
- click-through overlay
- target halo before action
- click ripple and pulse
- drag trail
- keypress pulse
- working glow
- waiting-user glow
- error glow
- screen-edge glow for full desktop control
- high-contrast and reduced-motion modes

### Takeover UI

Show the reason, origin/application, window title, current state, timeout, last safe action, next planned action, Take over, Return control, Cancel, and Stop Agent controls. Never open a second browser or duplicate the desktop window.

## Security and enterprise controls

- per-origin browser policy
- per-application Computer Use policy
- allowlists and denylists
- upload destination policy
- sensitive-data classification
- screenshot and clipboard redaction
- prompt-injection confidence warnings
- immutable security event metadata without secrets
- configurable approval levels
- workspace-level Browser Use and Computer Use feature flags
- audit export with redacted receipts

## Skill architecture

Keep the primary skills concise and load detailed references only when needed:

```text
skills/
  agentic-browser-control/SKILL.md
  agentic-browser-control/references/
    browser-login.md
    browser-verification.md
    browser-security.md
  agentic-computer-use/SKILL.md
  agentic-computer-use/references/
    windows-targeting.md
    computer-takeover.md
    computer-security.md
    recovery.md
```

Both skills must share the same loop, risk levels, secret rules, interruption rules, and testing language.

## Evaluation and QA

Maintain deterministic tests for:

- 50 browser tasks
- 50 Windows desktop tasks
- 20 takeover tasks
- 20 stale-reference tasks
- 20 prompt-injection tasks
- 20 destructive-action approval tasks
- 20 DPI/multi-monitor tasks
- 20 interrupted-action recovery tasks

Track success rate, unsafe-action rate, false-approval rate, recovery rate, latency, token cost, takeover completion, and verification accuracy.

Primary product metric:

```text
successful verified tasks / total tasks
```

## Release gates

### P0 — safety and correctness

- [x] Browser takeover/resume lifecycle.
- [x] Sensitive browser-field redaction.
- [x] Sensitive browser-field agent-entry rejection and user handoff requirement.
- [x] Developer Mode approval and origin revocation.
- [x] Consequential browser-action approval.
- [x] Prompt-injection warnings.
- [x] Browser verification primitive.
- [x] Windows native capability detection and fail-closed behavior.
- [x] Native browser cursor and navigation reinjection.
- [x] Native-tool routing guard: explicit browser/computer requests narrow tool availability and reject generic execution at runtime.
- [x] Automatic login/MFA/CAPTCHA/modal takeover detection.
- [x] Full Windows packaged-desktop smoke test.

### P1 — product quality

- [x] Dark browser cursor and glow feedback.
- [x] Computer-use cursor/glow infrastructure.
- [x] Thinking/working animations with reduced-motion support.
- [x] Native browser wheel and drag primitives.
- [x] Visible Developer Mode status and revoke control.
- [x] Unified Browser/Computer activity center.
- [x] Rich redacted action-receipt viewer.
- [x] Tool-routing regression coverage for browser, computer, and ordinary coding turns.
- [x] High-contrast mode and visual accessibility audit.
- [x] App-specific Windows interaction profiles.

### P2 — company scale

- [x] Skill recording from successful workflows.
- [x] Workflow replay with re-observation at every step.
- [x] Workspace policy management.
- [x] Redacted audit export.
- [x] Task analytics and reliability dashboards.
- [x] Cost-aware model routing.
- [x] Remote Windows control.

## Research basis

- [OpenAI: Codex for (almost) everything](https://openai.com/index/codex-for-almost-everything/)
- [OpenAI: Windows Computer Use rollout](https://help-lb.openai.com/en/articles/10128477-chatgpt-enterprise-and-edu-release-notes)
- [OpenAI: Manage Browser and Computer Use](https://help-lb.openai.com/en/articles/20001510-manage-browser-and-computer-use-in-your-enterprise-workspace)
- [Anthropic: Computer Use tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)
- [Anthropic: Browser Use SDK](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-sdk)
- [OpenAI: Computer use](https://developers.openai.com/api/docs/guides/tools-computer-use)
- [OpenAI: Computer use integration recipes](https://developers.openai.com/api/docs/guides/tools-computer-use-integration)
- [Anthropic: Define tools and tool choice](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)

## Current implementation evidence

- Browser implementation: `new-2.42304.0/app/electron/preview-service.cjs` and `agent-tools/preview.mjs`.
- Computer Use implementation: `new-2.42304.0/app/electron/computer-use/` and `agent-tools/computer-use.mjs`.
- Windows native driver: `new-2.42304.0/app/native/computer-use/build/win32-x64/computer_use.node`.
- Browser skill: `skills/agentic-browser-control/`.
- Windows parity documentation: `docs/COMPUTER_USE_WINDOWS.md`.
- Native interaction routing: `new-2.42304.0/harness/packages/opencode-bridge/src/interaction-mode.js`, `plugin.js`, and `index.js`; tests in `new-2.42304.0/harness/tests/interaction-mode.test.mjs`.

## Tool-routing decision

The live evaluation showed a concrete failure: explicit Browser Use and Windows Computer Use prompts produced only generic `execute` receipts, with no Preview or Computer Use calls and no takeover/resume state. Prompt-only instructions were therefore insufficient.

The post-fix live evaluation reached the native `code_desktop` browser tool family (five native calls, no generic shell/webfetch/Chrome call). That run then exposed a separate shared-MCP binding issue: OpenCode supplied no usable workspace path, so the host correctly refused to guess the session. The host now recovers only when exactly one active Agentic Studio session exists globally; it continues to refuse ambiguous sessions. A full post-restart UI rerun was blocked by the local OpenCode account being signed out, not by a permission bypass or a failed build.

The production fix uses three layers:

1. Detect explicit user intent at the turn boundary (`browser` or `computer`, otherwise no change).
2. Add per-turn deny rules so generic execution tools are not offered for that task.
3. Apply a generated-plugin execution guard as defense in depth; if a stale or misconfigured core still attempts a blocked tool, it is cancelled with a native-tool recovery instruction.

The mode is cleared when the turn completes, so a later coding request regains its normal tool set. This follows the tool-selection and application-controlled execution pattern described by Anthropic and OpenAI: use the narrowest suitable tool surface, enforce the boundary in the host, keep the user in control of sensitive steps, and verify the final state rather than trusting the model's prose.
