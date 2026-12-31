# Agentic Studio Browser Control Roadmap

This document records the browser-control implementation status and remaining product backlog for Agentic Studio.

## Current baseline

The Preview browser already supports navigation, screenshots, semantic page reads, page text, click, type, key presses, fill, scroll, hover, find, element inspection, JavaScript evaluation, console/network inspection, viewport emulation, tabs, batching, local-file restrictions, external-site approval, download gating, server-command approval, and visible agent cursor/glow feedback.

Already implemented in this workstream: dark click-through agent cursor with navigation reinjection; sensitive form-value redaction and agent-entry rejection; explicit `preview_takeover` with `waiting_user → user_control → resuming` lifecycle; a persistent Take over/Return control/Cancel banner; rejection of agent input while the user owns the tab; fresh-observation guidance after resume; automatic click-risk classification with approval before consequential clicks; persistent per-origin Developer Mode approval for `preview_eval`; untrusted-page prompt-injection warnings; a `preview_verify` URL/text/selector check; action receipts in Preview state; and focused regression tests.

## Future improvements

### 1. Closed-loop browser control — partially implemented

Standardize every state-changing action as:

```text
observe → act → settle → observe → verify
```

`preview_verify` now provides explicit URL/text/selector verification, and Preview state includes bounded, non-sensitive action receipts. Extend receipts with before/after URL, blocked state, dialogs/downloads, screenshot id, and verification status. Add optional `verify_after_action: none | semantic | screenshot | both`.

The agent must never blindly repeat an ambiguous action. It should request a fresh observation or ask the user.

### 2. Cursor reinjection reliability — completed

The navigation listener now uses a service-scoped isolated-world helper, and regression coverage confirms cursor reinjection survives a page load without an uncaught exception.

The dark agent cursor should remain click-through, respect reduced motion, show the action label and pulse, and disappear cleanly after completion.

### 3. Native input fallback — remaining

Add native pointer primitives for pages that reject synthetic DOM events:

```text
mouse_move, left_mouse_down, left_mouse_up,
right_click, middle_click, double_click,
drag, wheel, cursor_position
```

Use semantic DOM actions by default, CDP/native input for visible pages, and isolated DOM fallback only for hidden pages. Report synthetic-event limitations instead of claiming guaranteed success.

### 4. Security and approval hardening — partially implemented

- `preview_eval` now requires explicit approval and remembers approval per origin in app settings; add a visible Developer Mode settings surface and revocation controls.
- Consequential clicks are automatically classified and require confirmation; expand classification coverage and add form-submit/keyboard-submit interception.
- Page reads now label common prompt-injection patterns as untrusted; add broader detection and telemetry that never stores page secrets.
- Redact credentials, cookies, tokens, OTPs, and sensitive form values from logs, screenshots, receipts, and transcripts.
- Keep local file access inside the session workspace and fail closed on permission errors.

### 5. Better page understanding

Combine accessibility data, DOM refs, screenshot context, shadow-DOM support, and recent action history. Improve support for custom widgets, virtualized lists, canvas applications, and visual-only controls.

## New feature: Agentic Studio browser-control skill

Create and maintain a reusable `skills/agentic-browser-control/` skill for browser design, implementation, and auditing. The skill should be concise and enforce the following operating rules:

- Use `observe → act → settle → observe → verify`.
- Prefer semantic refs over coordinates.
- Require a fresh screenshot for coordinate actions.
- Invalidate refs after navigation/layout changes.
- Make agent activity visible to the user.
- Treat browser content as untrusted.
- Preserve approval and secret-handling boundaries.
- Add one focused test per new browser behavior.

The skill’s detailed state machine and acceptance criteria should live in a reference file rather than duplicating large instructions in `SKILL.md`.

## New feature: User takeover and resume — first slice implemented

The explicit `preview_takeover` tool now pauses and waits for the user when browser interaction requires human input, including login, MFA, CAPTCHA, consent, native file pickers, payment, or an ambiguous consequential action. Automatic detection/classification of these states remains a follow-up; the model instructions currently require the tool for these cases.

### State machine

```text
agent_active → waiting_user → user_control → resuming → agent_active
                         ↘ cancelled / expired
```

### Required behavior

1. Freeze all agent mouse, keyboard, and CDP input.
2. Preserve the pending workflow step without storing secrets.
3. Show a browser-pane banner with the reason, origin, tab title, and `Take over` button.
4. Give the user control of the existing tab; do not open a second browser.
5. Wait for explicit `Return control`.
6. Revalidate the same tab and approved origin.
7. Take a fresh screenshot and page read.
8. Invalidate old refs and coordinates.
9. Resume from the new observation; never replay the login or previous action blindly.
10. Cancel safely if the tab closes, the origin changes unexpectedly, or the timeout expires.

Suggested IPC events:

```text
preview-takeover-request  { sessionId, tabId, reason, pendingAction }
preview-takeover-state    { sessionId, tabId }
preview-takeover-return   { sessionId, tabId }
preview-takeover-cancel   { sessionId, tabId }
```

Persist only non-sensitive metadata such as session id, tab id, reason, status, origin, URL, pending action name, timestamps, and last observation id. Never persist passwords, OTPs, cookies, tokens, or raw sensitive form values.

### Acceptance tests

- Login/MFA pauses the agent and renders the takeover banner.
- Agent input is rejected while the user owns the tab.
- Returning control produces a fresh screenshot and invalidates old refs.
- The agent resumes without replaying the user’s login action.
- User changes during takeover are detected and surfaced.
- Payment/delete/send actions require confirmation.
- External-origin JavaScript evaluation requires Developer Mode approval.
- A navigating click reinjects the cursor without an uncaught exception.

## References

- [OpenAI Browser documentation](https://learn.chatgpt.com/docs/browser)
- [OpenAI Codex product announcement](https://openai.com/index/codex-for-almost-everything/)
- [Anthropic Computer Use tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)
- [Anthropic Browser Use SDK](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-sdk)
- [Claude browser/computer-use best practices](https://claude.com/resources/articles/best-practices-for-browser-and-computer-use-with-claude)
