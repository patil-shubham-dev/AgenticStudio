# Computer Use Control Specification

## State machine

```text
idle → observing → target_selected → approving
  → acting → settling → verifying → complete
                         ↘ failed / interrupted / takeover_required
takeover_required → user_control → returning → observing
```

## Target contract

- `app`, `window_id`, accessibility element index, screenshot ID, and coordinates must come from the same observation.
- A changed title, frame, focus, modal, display, DPI, or accessibility tree invalidates the target.
- If the native driver reports unknown outcome, do not retry the action. Reobserve first.

## Handoff contract

Pause and give the user control for passwords, OTPs, CAPTCHA, security dialogs, unexpected permission requests, payment, deletion, sending, uploading, or ambiguous dialogs. Preserve only non-sensitive metadata: application, window title, reason, last safe action, next planned action, status, and timestamps.

## Platform contract

- Windows: Windows.Graphics.Capture, UI Automation, guarded SendInput, native window identity.
- macOS: native capture, Accessibility actions, focus guard, and display lock.
- If the native driver is missing or unloadable, return an actionable error and do not claim success.

## Verification contract

After every meaningful action verify at least one of:

- expected accessibility state
- expected focused control
- expected window title or application
- expected screenshot change
- expected document text
- expected selection/value state

## Recovery contract

- Window moved: list windows, select the exact returned window, reobserve.
- Window changed: discard indexes and coordinates, capture a fresh state.
- Modal appeared: identify the owned modal, then pause if it is sensitive or consequential.
- Input failed: report the reason and reobserve; never blindly repeat.
- User stopped control: release locks, restore overlays, and stop issuing input.
