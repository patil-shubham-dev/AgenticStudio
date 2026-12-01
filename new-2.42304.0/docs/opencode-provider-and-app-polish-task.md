# OpenCode Provider Connection and OpenClaude Desktop Polish Task

## Role

You are working inside the existing OpenClaude Desktop repository. Do not replace the application or build a separate clone. Inspect the current implementation first and make focused, testable changes.

Repository root:

```text
C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\new-2.42304.0
```

The app is an Electron + React desktop application. It supports multiple model cores. OpenCode is one provider/core and must remain isolated behind the existing provider/bridge boundary.

## Primary goal

Make the OpenCode provider connect reliably and behave as a simple model provider:

```text
OpenClaude Desktop input
        ↓
OpenCode provider/model
        ↓
raw streamed model text and final response back to OpenClaude Desktop
```

The user wants OpenCode models, especially free models, to work from the OpenClaude Desktop UI. The user does not want OpenCode’s own terminal UI, tool harness, MCP tool execution, sub-agents, or OpenCode-specific tool workflow to be required for ordinary chat.

## Non-goals

- Do not copy the complete OpenCode application into OpenClaude Desktop.
- Do not replace the existing universal provider architecture.
- Do not require a Claude subscription.
- Do not commit API keys, OAuth tokens, passwords, or service credentials.
- Do not silently alter the user’s existing OpenCode configuration.
- Do not remove advanced OpenCode capabilities if they are already implemented; instead, make the plain chat path safe and independent from them.
- Do not claim that a live provider works without a real executable, server, credentials, or a deterministic fixture test.

## Required work

### 1. Inspect the current OpenCode integration

Read and understand these areas before changing code:

- `app/electron/cores/opencode.mjs`
- `app/electron/core-registry.mjs`
- `app/electron/codex.cjs`
- `harness/packages/opencode-bridge/src/index.js`
- `harness/packages/opencode-bridge/src/server.js`
- `harness/packages/opencode-bridge/src/models.js`
- `harness/packages/opencode-bridge/src/config.js`
- `harness/packages/opencode-bridge/src/flavor.js`
- `harness/scripts/opencode-e2e.mjs`
- `OpenCode-Integration.md`

Write down the actual current connection path, executable discovery behavior, service attach behavior, model-list route, prompt route, streaming route, and error path before implementing changes.

### 2. Make executable discovery reliable

OpenCode should work when it is:

- already available on `PATH`;
- installed in its normal per-user location;
- selected through the app’s provider settings;
- downloaded by the app’s existing core manager, if that manager supports downloads.

Requirements:

- Use platform-specific paths correctly on Windows, macOS, and Linux.
- Detect `opencode.exe` on Windows.
- Show a clear actionable error when the executable is missing.
- Never hang indefinitely while probing `opencode --version` or `opencode --help`.
- Preserve the current binary override/environment-variable behavior.
- Add tests for PATH discovery, explicit binary discovery, missing binary, and Windows executable naming.

### 3. Make model fetching reliable

The provider must fetch models from the live OpenCode API when available.

Requirements:

- Support the current OpenCode model-list API used by the bridge.
- Support provider/model IDs in the form `provider/model`.
- Preserve provider display names, model display names, context limits, image input capability, variants, and default model information when available.
- Refresh the list after connection, provider configuration changes, and an explicit refresh action.
- Cache only for a short bounded period; never permanently cache a failed or empty response.
- If one optional endpoint fails, keep usable model entries from the other endpoints.
- Clearly distinguish:
  - usable free models;
  - models requiring a configured provider/API key;
  - unavailable/deprecated models.
- Do not hard-code a stale list as the only source of truth.
- Add fixture tests for both the OpenCode 1.x provider response and OpenCode 2.x flat model response.

### 4. Implement plain chat mode

Add or preserve a provider mode in which the normal OpenClaude Desktop chat sends only user/model conversation input to OpenCode and receives model output.

In plain chat mode:

- OpenCode’s terminal UI is not required.
- OpenCode MCP servers are not required.
- OpenClaude Desktop’s app tools are not automatically injected.
- OpenCode tool definitions are not sent to the model unless the user explicitly enables an advanced tool mode later.
- OpenCode sub-agents are not required.
- The model’s text deltas stream back to the OpenClaude Desktop transcript.
- The final assistant text is returned even when the provider emits multiple event shapes.
- Reasoning or metadata events must not replace the assistant’s visible text.
- Abort/cancel from OpenClaude Desktop must stop the active OpenCode request/session.
- A second prompt must not accidentally reuse a stale request or stale session ID.

Use an explicit capability or mode flag rather than scattered provider-name checks. A reasonable name is `plainChat` or `rawChat`, but match the repository’s existing conventions.

Advanced OpenCode tools may remain available behind a separate capability, but the default OpenCode path must be plain chat and must work without them.

### 5. Authentication and free models

The app must not pretend that all OpenCode models are free.

Requirements:

- Detect whether OpenCode has usable credentials without exposing credential values.
- Treat the OpenCode free tier/catalog as usable only when the live provider reports it as available.
- Treat missing keys, expired login, quota exhaustion, and provider errors as separate states.
- Show a clear UI action for configuring a provider/API key or signing into OpenCode when needed.
- Never write secrets into the repository, logs, test fixtures, or Markdown documentation.
- Use environment variables or the user’s existing OpenCode credential store only through the supported adapter path.
- Add tests for no credential, configured credential, unauthorized response, rate limit, and free-tier model availability.

### 6. Connection lifecycle and errors

Implement or verify:

- connect;
- reconnect;
- disconnect;
- refresh models;
- request timeout;
- cancellation;
- provider unavailable;
- unauthorized;
- rate limited/free quota exhausted;
- malformed model response;
- OpenCode process exits unexpectedly;
- OpenCode service attach fails and private fallback is attempted when appropriate.

Every user-facing failure must include a short explanation and a useful next action. Do not swallow errors or leave the UI permanently stuck in “Connecting” or “Loading models”.

### 7. Installer and application polish

After the provider path is stable, improve the Windows app packaging without changing the app’s core architecture.

Required Windows polish:

- Branded installer for `OpenClaude Desktop`.
- Existing OpenClaude icon used by the executable, installer, shortcuts, and uninstaller.
- Installation location selection or a documented default.
- Start Menu shortcut.
- Optional desktop shortcut.
- Launch-after-install option.
- Proper Add/Remove Programs entry.
- Branded uninstaller.
- Upgrade installation must preserve user settings, sessions, and credentials.
- Uninstall must clearly distinguish application files from user data and ask before deleting user data.
- Do not delete user conversations by default.
- Portable ZIP build may remain available separately.
- Record product name, publisher, version, executable name, and application ID consistently.
- Add a repeatable Windows packaging command and document prerequisites.

Use the repository’s existing `app/scripts/package-win.mjs` as the packaging foundation. Do not silently overwrite user `.env` files, app-data folders, or existing release artifacts. If an installer tool such as NSIS, electron-builder, or Inno Setup is selected, document why and keep the configuration in the repository.

### 8. First-run and update-friendly behavior

Add or verify a polished first-run experience:

- provider selection;
- OpenCode executable status;
- model discovery status;
- free model/API-key explanation;
- test connection action;
- clear recovery when setup is skipped.

Do not require OpenCode setup for using other providers. Do not block the entire app when OpenCode is unavailable.

## Testing requirements

Every behavior change needs a test that fails without the change.

At minimum add or update:

1. OpenCode executable discovery tests.
2. OpenCode model normalization tests for 1.x and 2.x responses.
3. Plain chat request tests proving no app-tool/MCP/tool-harness payload is injected by default.
4. Streaming text projection tests.
5. Cancellation and timeout tests.
6. Unauthorized, rate-limit, and missing-provider tests.
7. A deterministic mock OpenCode HTTP/SSE server test.
8. Installer configuration/package smoke tests.
9. Windows path and executable-name tests.
10. A live E2E test that runs only when a real OpenCode executable/service is present; otherwise it must skip with a clear reason.

Run, as applicable:

```powershell
cd C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\new-2.42304.0\app
npm test
npm run build
```

```powershell
cd C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\new-2.42304.0\harness
npm test
node scripts/opencode-e2e.mjs
```

Do not report the live E2E as passed when it was skipped because OpenCode was not installed, not running, unauthenticated, or rate limited. Report each condition separately.

## Security and data-safety requirements

- No credentials in source, fixtures, screenshots, logs, or commits.
- Keep OpenCode config overlays isolated from the user’s original config.
- Bind local services to loopback only.
- Use the existing authenticated service registration mechanism where applicable.
- Validate model/provider IDs received from the service before using them in paths or requests.
- Avoid shell-string interpolation for executable arguments.
- Preserve user data on upgrade and default uninstall.

## Required final report

Before handing the work back, provide:

1. Files changed.
2. OpenCode connection architecture after the changes.
3. Whether plain chat works without OpenCode tools/harness features.
4. How models are fetched and how free models are identified.
5. Installer and uninstaller commands.
6. Tests run and exact results.
7. Live E2E status: passed, skipped, or failed, with the reason.
8. Any remaining limitation that requires a real OpenCode installation, provider credential, or Windows signing certificate.

Do not claim “fully working” unless the deterministic tests pass and the live status is reported honestly.

---

## Addendum — 2026-11-16: tools are now the default for OpenCode

This task's original premise ("the user does not want OpenCode's own tool harness for ordinary chat")
set the plain-chat default for the OpenCode core. That decision is **superseded**: ordinary chat also
needs tools (web research, the app's own tools), which is how upstream `next-4.16336.0` behaves.

- `resolveCore()` now spawns plain-chat-capable cores with `CODE_DESKTOP_CHAT_MODE=tools` unless the
  environment says `plain` (`app/electron/codex.cjs`). Plain chat remains fully implemented and is the
  explicit opt-out; no code path was removed.
- The bridge is unchanged: it still runs plain chat only when the env says `plain`
  (`opencode-bridge/src/index.js`). The sole opt-in used to be launching the app with
  `CODE_DESKTOP_CHAT_MODE=tools`; the default is now that mode.
- Tests updated: `app/tests/opencode-plain-chat.test.mjs` asserts tools-by-default and the `plain`
  opt-out. The harness-side plain-chat suite is unchanged (it sets the mode explicitly).
