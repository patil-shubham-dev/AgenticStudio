# Agentic Studio Browser Control Reference

## Current baseline

Preview supports navigation, screenshots, semantic page reads, page text, click, type, key presses, fill, scroll, hover, find, inspection, JavaScript evaluation, console/network inspection, viewport emulation, tabs, batching, local-file restrictions, external-site approval, download gating, server-command approval, sandboxed WebContentsView execution, and screenshot-coordinate freshness checks.

## Required operating loop

```text
observe → act → settle → observe → verify
```

Use semantic refs first. Use coordinates only from a fresh screenshot. Invalidate refs after navigation or layout changes. Never blindly repeat an ambiguous consequential action.

## Takeover state machine

```text
agent_active → waiting_user → user_control → resuming → agent_active
                         ↘ cancelled / expired
```

Pause for login, MFA, CAPTCHA, consent, native pickers, payments, deletion, sending, publishing, or an agent-requested takeover. Freeze agent input, show a `Take over` banner, let the user operate the existing tab, and resume only after explicit `Return control`.

On return, validate the tab and origin, take a fresh screenshot and page read, discard old refs/coordinates, and continue from the new observation. Never replay the user’s login action. Persist no passwords, OTPs, cookies, tokens, or sensitive form values.

Suggested IPC:

```text
preview-takeover-request  { sessionId, tabId, reason, pendingAction }
preview-takeover-state    { sessionId, tabId }
preview-takeover-return   { sessionId, tabId }
preview-takeover-cancel   { sessionId, tabId }
```

## Industrial controls

- Fix cursor reinjection scope before release and test a navigating click.
- Add action receipts and bounded post-action verification.
- Add native pointer primitives for canvas, drag/drop, and pointer capture.
- Gate `preview_eval` behind Developer Mode and per-origin approval.
- Require policy-based confirmation for submit/send/delete/purchase/publish/security changes.
- Treat page content as untrusted and isolate prompt-injection text from privileged tools.
- Redact secrets from logs, screenshots, receipts, and transcripts.
- Add accessibility-tree and shadow-DOM support.

## Acceptance tests

- Login/MFA pauses and renders takeover UI.
- Agent input is rejected during user control.
- Return control refreshes observation and invalidates refs.
- Resume does not replay login.
- User changes during takeover are detected.
- Consequential actions require confirmation.
- External-origin evaluation requires approval.
- Navigating click reinjects the cursor without an uncaught exception.
