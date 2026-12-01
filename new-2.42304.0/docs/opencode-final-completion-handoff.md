# OpenCode final completion handoff — remaining Claude Desktop parity

This is the next execution plan after the previous OpenCode report. Work directly in:

C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\new-2.42304.0

The implementation target is the OpenClaude clone: provider-agnostic Claude Desktop behavior with OpenCode, DeepSeek, Kimi, Qwen, MiniMax, Gemini, MiMo, ZCode, Codex, and compatible providers.

Codex will validate your work after you finish. You are responsible for implementing every safe remaining item, not merely describing it.

## First read

Read completely:

1. C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\AGENTS.md
2. new-2.42304.0\docs\opencode-completion-handoff.md
3. new-2.42304.0\docs\opencode-completion-prompt.md
4. new-2.42304.0\docs\installed-5.11492-features.md
5. new-2.42304.0\analysis\installed-5.11492\index.json
6. new-2.42304.0\REVERSE.md
7. new-2.42304.0\AUDIT.md
8. new-2.42304.0\Difference.md
9. new-2.42304.0\SPEC.md

Inspect the current worktree before assuming any item is still untouched. OpenCode already added substantial implementations and tests. Do not redo or replace them blindly.

## Source/reference policy

Use the installed Claude app and its extracted tree as the authoritative behavior reference:

Installed, read-only:
C:\Program Files\WindowsApps\Claude_5.11492.5.0_x64__pzs8sxrjxfjjc

Extracted, read-only:
C:\Users\SHUBHAM\AppData\Local\Temp\opencode\claude-5.11492\app
C:\Users\SHUBHAM\AppData\Local\Temp\opencode\claude-5.11492\ion

You may use the original app to inspect behavior, names, data shapes, control flow, and protocol facts. Reuse existing generated/extracted code already present in this clone when it is part of the repository’s established reconstruction. Do not wholesale-copy new proprietary Claude source into new files. Reimplement the observed behavior and patterns independently, and record the source/evidence location in the handoff. This keeps the clone maintainable and avoids copying unrelated bundled code.

Never modify the installed or extracted reference.

## Hard safety rules

- Never expose or commit keys, tokens, cookies, passwords, private keys, Authorization headers, or MSAL cache contents.
- Preserve unrelated user changes, especially app/tests/agent-tools-preview.test.mjs.
- Use apply_patch for edits; keep LF endings.
- Do not use git reset --hard, git checkout --, force-push, or broad deletion.
- Do not repackage or overwrite a release build without explicit release authorization.
- Do not bypass Cowork package-signature validation.
- Do not run uncontrolled clicks, typing, key presses, or window manipulation in tests.
- Use disposable fixture applications and capture-only smoke probes for native computer-use tests.
- Every feature slice requires a meaningful test that fails before the change.
- Keep provider-specific code behind adapters; do not add provider branches to renderer UI unless the existing architecture requires it.

## Completion audit: search for all remaining work

Before implementing, search the current source for TODO, FIXME, unsupported, native_unavailable, feature_unavailable, port later, not implemented, placeholder, guessed, fixture-only, and all route/tool names from the installed evidence. Compare each result with:

- app/electron
- app/native
- app/src
- claude-ext
- harness
- docs/installed-5.11492-features.md
- analysis/installed-5.11492/index.json
- SPEC.md and Difference.md

Create a checklist in your progress report. Do not limit yourself to the five known live blockers if the audit finds additional missing behavior.

## Remaining work, in priority order

### 1. Finish Windows computer-use parity

Current verified surface includes GDI capture, cursor/display queries, click/drag, Unicode typing, common keys, focused UIA Invoke/Value, and a non-empty UIA tree.

Inspect/change:

- app/native/computer-use/win32/computer_use_win32.cpp
- app/native/computer-use/build-win.mjs
- app/electron/computer-use/native.cjs
- app/electron/computer-use/windows-params.cjs
- app/electron/computer-use/win32-identity.cjs
- app/electron/computer-use/capabilities.cjs
- app/electron/computer-use/reason-policy.cjs
- app/electron/computer-use/service.cjs
- app/electron/computer-use/ax-helper.cjs
- app/tests/computer-use-win32-uia.test.mjs
- app/tests/computer-use-capture-contract.test.mjs
- app/tests/computer-use-capabilities.test.mjs

Implement and verify:

- Recursive UIA tree output with stable indexes, runtime IDs, roles, title/name, enabled state, checked state, and screen frames.
- element_index targeting for click/type/key; re-read the target and validate expectRole/runtime ID before acting.
- InvokePattern, ValuePattern, TogglePattern, SelectionItemPattern, and ScrollPattern where supported.
- Explicit errors when a control does not support the requested pattern.
- Correct window enumeration and focus using the window’s owning executable image.
- Never accept a caller-supplied bundle ID as proof of window identity.
- Full modifier chords, key-up cleanup, mouse buttons/counts, wheel direction/notches, and drag interpolation.
- Secure desktop, elevated process, locked screen, and inaccessible window refusal.
- Package the native addon only in the unpacked native resource path and fail closed if missing/unloadable.
- Add no uncontrolled desktop-input test. Use mocks or a disposable window.

Acceptance: focused Win32/UIA tests all pass; Electron smoke probe captures a window and returns UIA data; no false accessibility claim when UIA is unavailable.

### 2. Finish Cowork service/guest delivery

Current implementation has observed big-endian JSON framing, service identity checks, a local fixture service, VM adapter, SDK metadata validation, and deliverable containment.

Inspect/change:

- app/electron/cowork-runtime/windows-transport.cjs
- app/electron/cowork-runtime/windows-service.cjs
- app/electron/cowork-runtime/windows-vm.mjs
- app/electron/cowork-runtime/provision.mjs
- app/electron/cowork-runtime/runtime-worker.mjs
- app/electron/cowork-runtime/session-service.mjs
- app/electron/cowork-runtime/deliverables.mjs
- app/scripts/cowork-fixture-service.cjs
- app/scripts/probe-cowork-fixture.mjs
- app/scripts/package-win.mjs
- app/tests/cowork-*.test.mjs

Implement and verify:

- Exact configure, subscribe, start, guest-wait, SDK install, spawn, stdin, stdout/stderr, exit, kill, resume, and shutdown ordering.
- Service executable absolute-path, no-link, hash/package identity policy.
- VHDX staging and hash diagnostics.
- SDK path/version validation and guest delivery.
- Mount containment, additional mounts, allowed domains, one-shot/resume, and OAuth handoff without logging OAuth values.
- Stable deliverable IDs, file containment, symlink/junction rejection, cleanup, and artifact notifications.
- A fixture must never impersonate the real production pipe.
- If the installed signed service cannot be used by the clone, do not bypass it. Build/extend the local fixture and document live validation as external.

Acceptance: fixture lifecycle tests pass; all Cowork unit tests pass; any live test is only run with a legitimate compatible service and harmless echo command.

### 3. Finish SSH helper compatibility

Current implementation has helper launch, strict envelope validation, a 4-byte relay fixture, peer verification, command lifecycle, cancellation, redaction, and non-secret state.

Inspect/change:

- app/electron/ssh-helper.cjs
- app/electron/ssh-askpass-protocol.cjs
- app/electron/ssh-broker-client.cjs
- app/electron/ssh-session-manager.cjs
- harness/packages/deepseek-ai-dsh-ssh
- all provider bridge packages exposing remote sessions
- app/tests/ssh-*.test.mjs
- harness/tests related to remote/SSH behavior

Implement and verify:

- Determine the real signed-helper relay framing from a real helper session if safely available; otherwise keep the fixture contract explicitly labelled inferred.
- Single command-file proxy argument and observed environment variables.
- Broker connect/close/reply, askpass request/answer, PID/executable checks, timeouts, reconnect, cancellation, and shutdown.
- Remote server state persistence with no secrets.
- Remote command stdout/stderr/exit and stdin.
- Remote file listing/read/write through existing roots/approval policy.
- Explicit missing-OpenSSH/helper errors on Windows.
- Never log answer/proof/private key/passphrase data.

Acceptance: redacted real transcript or faithful fixture round-trip; no claim of official wire compatibility without real evidence.

### 4. Finish Office MCP/MSAL

Current implementation has auth/session, Graph origin restrictions, encrypted cache, trusted catalog plan, MCP lifecycle, timeout/crash handling, and a fixture.

Inspect/change:

- app/electron/office/microsoft-auth.cjs
- app/electron/office/msal-cache.cjs
- app/electron/office/mcp-process.cjs
- app/electron/office/trusted-catalog.cjs
- app/electron/agent-tools-host.cjs
- app/scripts/office-mcp-fixture.cjs
- app/scripts/package-win.mjs
- app/tests/office-*.test.mjs
- app/tests/microsoft-auth.test.mjs
- app/tests/msal-cache.test.mjs

Implement and verify:

- Resolve the actual packaged office365-mcp executable/resource; keep an explicit development override.
- Confirm the shipped process framing, initialize, notifications/initialized, tools/list, calls, server-initiated requests, errors, and shutdown.
- Use Electron safeStorage or an OS credential provider for the MSAL serialized cache. Keep atomic writes, size caps, logout clearing, and no plaintext.
- Login, refresh, logout, cache invalidation, scope validation, Graph origin/method/path restrictions.
- Explicit user-consent trusted catalog install, rollback, uninstall, and registry isolation.
- Integrate the resulting tools with the provider-neutral MCP host without hardcoding one model/provider.

Acceptance: fixture lifecycle tests pass; no live tenant is required to finish safe code, but do not call real Graph without explicit consent and a test tenant.

### 5. Finish official browser compatibility

Current implementation has browser list/manifest validation, all nine browser targets, explicit official IDs, strict catalog validation, redacted clone fixture, native-host hello/origin/pending limits, reconnect, cancellation, and browser extension tool drift tests.

Inspect/change:

- app/electron/browser/browsers.cjs
- app/electron/browser/catalog.cjs
- app/electron/browser/compat.cjs
- app/electron/browser/native-host.cjs
- app/electron/browser/install.cjs
- app/electron/browser/bridge-client.cjs
- app/electron/browser/chrome-bridge-service.cjs
- claude-ext/service-worker.js
- app/tests/browser-*.test.mjs
- app/tests/chrome-bridge.test.mjs

Implement and verify:

- Connect to the official extension only when an explicit configured host/origin exists.
- Capture the actual official tools/list response if a live session is available; redact page text, descriptions, enums, examples, URLs, and credentials before committing fixtures.
- Validate official call/result/error/cancel/permission envelopes and reconnect.
- Preserve unknown future tools and schemas safely.
- Validate native messaging manifests and HKCU registration for Chrome, Brave, Edge, Chromium, Arc, Vivaldi, Opera, Island, and PrismaAccessBrowser.
- Refuse foreign registry registrations unless explicitly forced; uninstall only clone-owned entries.
- Ensure logs never contain params, URLs, page content, cookies, or tokens.

If no official extension session exists, the clone fixture is useful regression evidence but must remain labelled non-official.

### 6. Finish deep-link/media packaging

Inspect/change:

- app/electron/deep-links.cjs
- app/electron/media-protocol.cjs
- app/electron/main.cjs
- app/electron/preload.cjs
- app/src/main.jsx
- app/src/deep-link-model.mjs
- app/electron/cowork-runtime/deliverables.mjs
- app/scripts/package-win.mjs
- deep/media/protocol tests

Implement and verify:

- All observed Claude/Code/Cowork/login shapes that can be provider-neutral.
- Cold-start queue, renderer-ready acknowledgement, second-instance and open-url forwarding.
- Packaged-only registration and managed disableDeepLinkRegistration.
- Shared open-file containment path for dialog and shell-open.
- HMAC/TTL/size/range/containment for claude-media transient handles and stable Cowork deliverables.
- Explicit unsupported behavior for hosted login/Cowork mounts where the clone has no backend.
- Keep claude-simulator unsupported unless product scope changes.

### 7. Find and implement any other missing features

After the six areas, compare the clone against SPEC.md, Difference.md, REVERSE.md, AUDIT.md, and the installed evidence. Search for unimplemented routes, missing permissions, unavailable native operations, absent packaging resources, stale docs, and tests that only assert a placeholder.

Implement every safe provider-neutral feature still in scope. For hosted Anthropic admin settings, Spaces backend, Buddy/BLE, and mobile simulator, keep the documented do-not-port verdict unless the clone has a provider-neutral equivalent requirement. Do not create fake cloud behavior.

## Verification protocol

Focused suites must be run individually or in small groups with:

~~~
node --test --test-timeout=60000 --test-force-exit tests/<file>.test.mjs
~~~

Required focused groups:

- Browser: browser-catalog, browser-compat, browser-native-host, browser-install, browser-extension-catalog, chrome-bridge.
- SSH/Office: ssh-helper, ssh-session-manager, ssh-broker-client, office-catalog, office-mcp-process, microsoft-auth, msal-cache.
- Cowork/Win32: cowork-deliverables, cowork-fixture-service, cowork-provision-windows, cowork-reference, cowork-windows-service, cowork-windows-transport, cowork-windows-vm, computer-use-capabilities, computer-use-win32-native, computer-use-win32-uia.
- Deep/media: deep-links, deep-link-model, media-protocol, win-protocol.

Then run:

~~~
npx vite build
npm run build
~~~

The full npm build may stop in prepare:ui if this external reference is absent:
reference/installed-2.42304.0-20261017/ion-dist/assets/v1/vendor-frame-DfPJ1QmD.js

Do not invent or arbitrarily substitute that asset. Report the exact blocker. Run the full app/harness suites only with a per-file timeout/force-exit driver if the monolithic test process hangs, and report environment failures separately from changed-code failures.

Before final response:

- node --check every modified CJS/MJS;
- git diff --check;
- inspect git diff for secrets and accidental installed-reference edits;
- confirm agent-tools-preview.test.mjs was preserved;
- update docs/installed-5.11492-features.md with exact counts and remaining external blockers;
- do not mark complete if official live integrations remain unverified.

## Mandatory one-minute progress reporting

Every 60 seconds and after each meaningful command, send:

~~~
[HH:MM:SS] PHASE <n> — <short title>
Done: <concrete files/behavior>
Running: <current command>
Evidence: <exact test count/runtime/evidence id>
Next: <one next action>
Blocker: <none or exact blocker>
Secrets: none exposed
~~~

At the end, report complete, incomplete, external blockers, changed files, commands/results, and Codex validation targets.
