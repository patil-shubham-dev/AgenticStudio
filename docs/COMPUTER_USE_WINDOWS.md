# Agentic Studio Computer Use on Windows

## Status

Agentic Studio has a Windows-native Computer Use path. It is separate from Preview browser automation and can control granted desktop applications through screenshots, Windows UI Automation, and guarded native input.

The Windows native driver is shipped at `new-2.42304.0/app/native/computer-use/build/win32-x64/computer_use.node` and is loaded by `electron/computer-use/native.cjs`.

## Capability parity

| Capability | Agentic Studio | Windows implementation |
|---|---:|---|
| Window capture | Yes | Windows.Graphics.Capture/native driver |
| Accessibility tree | Yes | UI Automation |
| Click and selection | Yes | UIA actions with coordinate fallback |
| Text input | Yes | UIA value path plus guarded SendInput fallback |
| Key input | Yes | Native key path with policy gates |
| Scroll and wheel | Yes | UIA/native input |
| Drag | Yes | Native pointer path |
| Agent cursor | Yes | Phantom cursor overlay |
| Agent activity glow | Yes | Computer-use glow overlay |
| App permissions | Yes | Per-session grants and capability tiers |
| Full-screen control | Yes | Explicit takeover approval and display lock |
| Emergency stop | Yes | Escape/stop handling and lock release |
| Teach mode | Yes | Step-by-step user-guided execution |

## Product contract

Computer Use follows the same closed loop as browser control:

```text
observe → select target → act once → refresh observation → verify
```

The agent must use a fresh `app_screenshot` before coordinates or element indexes, discard them after layout changes, and stop when the outcome is unknown. User authentication, passwords, OTPs, CAPTCHA solving, security prompts, destructive actions, and external transmissions require user control or action-time confirmation.

The visible experience should match Preview: dark phantom cursor, action pulse, screen-edge glow, persistent “Agent is using your computer” status, takeover controls, clear active/complete states, and reduced-motion support.

## OpenAI/Codex alignment

OpenAI describes Codex Computer Use as background control across desktop applications with its own cursor, while keeping the user in control of access and approvals. The Windows rollout supports seeing, clicking, and typing in Windows applications. Agentic Studio follows the same product principles: explicit grants, visible activity, background operation, fresh observations, and approval boundaries.

## Verification checklist

- Native module loads on the target Windows architecture.
- `computerUseCapabilities({ platform: "win32", nativeAvailable: true })` reports capture, input, accessibility, UIA actions, wheel, and drag.
- Tool descriptions and permission cards use platform-neutral language.
- The agent cursor never participates in hit testing.
- The user can stop computer control immediately.
- No password, OTP, cookie, or sensitive text is written to receipts or logs.
- Windows smoke tests run on a real desktop session before packaging.

## Sources

- [OpenAI: Codex for (almost) everything](https://openai.com/index/codex-for-almost-everything/)
- [OpenAI: Windows Computer Use release notes](https://help-lb.openai.com/en/articles/10128477-chatgpt-enterprise-and-edu-release-notes)
- [OpenAI: Manage browser and computer use](https://help-lb.openai.com/en/articles/20001510-manage-browser-and-computer-use-in-your-enterprise-workspace)
