# OpenCode master prompt — implement every remaining task

Work directly in:

C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\new-2.42304.0

You are the implementation agent. Continue until every safe remaining Claude Desktop 5.11492 parity task is implemented, tested, documented, or proven to require unavailable external runtime evidence. Do not stop after analysis, fixture tests, or a progress report.

Read first:

- C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\AGENTS.md
- new-2.42304.0\docs\opencode-final-completion-handoff.md
- new-2.42304.0\docs\installed-5.11492-features.md
- new-2.42304.0\analysis\installed-5.11492\index.json
- new-2.42304.0\REVERSE.md
- new-2.42304.0\AUDIT.md
- new-2.42304.0\Difference.md
- new-2.42304.0\SPEC.md

## Reference and code policy

Use the installed Claude app and extracted tree as the authoritative behavior reference:

- C:\Program Files\WindowsApps\Claude_5.11492.5.0_x64__pzs8sxrjxfjjc
- C:\Users\SHUBHAM\AppData\Local\Temp\opencode\claude-5.11492\app
- C:\Users\SHUBHAM\AppData\Local\Temp\opencode\claude-5.11492\ion

They are read-only. Reuse existing generated/reconstructed clone code and reproduce the original app’s observed behavior and protocol shapes as closely as possible. Do not wholesale-copy new proprietary Claude source into the repository; implement equivalent behavior independently and document the evidence used.

Never expose or commit tokens, cookies, passwords, keys, private keys, authorization headers, or MSAL cache contents.

## Rules

- Use apply_patch for edits and preserve LF endings.
- Preserve unrelated work, especially app/tests/agent-tools-preview.test.mjs.
- Do not use destructive Git commands.
- Do not bypass Cowork package-signature checks.
- Do not run uncontrolled mouse, keyboard, text, or window actions in tests.
- Every implementation change must have a meaningful test.
- Keep provider-specific behavior in adapters/host modules.
- Do not claim live parity from mocks or fixtures.
- Continue safe work even when one external integration is blocked.

## First action: audit all remaining work

Search the complete current worktree and documentation for:

TODO, FIXME, unsupported, native_unavailable, feature_unavailable, placeholder, fixture-only, guessed, port later, missing, unimplemented, and all installed evidence route/tool names.

Build a checklist of every remaining item. Include features outside the five known blockers. Implement every safe provider-neutral feature in scope.

## Required implementation work

### Windows computer use

Inspect:

- app/native/computer-use/win32/computer_use_win32.cpp
- app/native/computer-use/build-win.mjs
- app/electron/computer-use/native.cjs
- app/electron/computer-use/windows-params.cjs
- app/electron/computer-use/win32-identity.cjs
- app/electron/computer-use/capabilities.cjs
- app/electron/computer-use/service.cjs
- app/electron/computer-use/ax-helper.cjs

Complete:

- Recursive UI Automation tree with stable indexes, runtime IDs, roles, names, enabled/checked state, and screen frames.
- element_index targeting for click/type/key with role/runtime identity revalidation.
- InvokePattern, ValuePattern, TogglePattern, SelectionItemPattern, and ScrollPattern.
- Correct window ownership and executable identity mapping; never trust a requested bundle ID.
- Modifier-aware chords, key-up cleanup, wheel direction/notches, mouse buttons/counts, drag interpolation.
- Secure desktop, elevated process, locked screen, and inaccessible-window refusal.
- Native packaging/unpacked loading and fail-closed behavior.

### Cowork

Inspect:

- app/electron/cowork-runtime/*
- app/scripts/cowork-fixture-service.cjs
- app/scripts/probe-cowork-fixture.mjs
- app/scripts/package-win.mjs
- app/tests/cowork-*.test.mjs

Complete:

- Exact configure → subscribeEvents → startVM → guest wait → installSdk → spawn lifecycle.
- Big-endian named-pipe framing, event correlation, timeouts, disconnects, cancellation, resume, stdin/stdout/stderr, exit and kill.
- Pinned absolute unlinked service identity and VHDX/SDK validation.
- Mount containment, allowed domains, one-shot/resume, OAuth redaction.
- Stable deliverable IDs, linked-file rejection, cleanup, notifications, and artifact delivery.
- Use a local fixture when the signed installed service rejects the clone. Never bypass the AppX identity gate.

### SSH

Inspect:

- app/electron/ssh-helper.cjs
- app/electron/ssh-askpass-protocol.cjs
- app/electron/ssh-broker-client.cjs
- app/electron/ssh-session-manager.cjs
- harness SSH packages and tests

Complete:

- Real signed-helper relay protocol if a safe real transcript is available; otherwise maintain a clearly labelled faithful fixture.
- Proxy command-file argument, askpass, broker connect/close/reply, peer PID/executable verification, timeout, reconnect, cancellation.
- Remote command stdout/stderr/exit/stdin.
- Remote file listing/read/write and session state behind existing permission roots.
- Explicit Windows helper/OpenSSH errors.
- No secret persistence or logging.

### Office

Inspect:

- app/electron/office/*
- app/electron/agent-tools-host.cjs
- app/scripts/office-mcp-fixture.cjs
- Office tests and packaging

Complete:

- Actual packaged office365-mcp executable resolution with development override.
- Exact process framing, initialize, tools/list, calls, server requests, errors, crash recovery and shutdown.
- SafeStorage/OS-backed MSAL cache, atomic writes, size cap, refresh, logout and clear.
- Graph origin/method/path/scope restrictions.
- User-consent trusted Office catalog install, rollback, uninstall and registry isolation.
- Provider-neutral MCP integration.

### Browser extension

Inspect:

- app/electron/browser/*
- claude-ext/service-worker.js
- browser tests and fixture catalog

Complete:

- Official native host/extension connection when explicitly configured.
- Live official tools/list capture if available; otherwise keep the clone fixture explicitly non-official.
- Official call/result/error/cancel/permission/reconnect envelopes.
- All nine browser registrations: Chrome, Brave, Edge, Chromium, Arc, Vivaldi, Opera, Island, PrismaAccessBrowser.
- Safe registry ownership, foreign-registration refusal, uninstall, allowed origins and pending/outbound caps.
- Preserve unknown future tools and reject malformed/dangerous messages.
- Never log page content, cookies, URLs, params, or tokens.

### Deep links and media

Inspect:

- app/electron/deep-links.cjs
- app/electron/media-protocol.cjs
- app/electron/main.cjs
- app/electron/preload.cjs
- app/src/main.jsx
- app/src/deep-link-model.mjs
- cowork deliverables and packaging

Complete:

- All provider-neutral Claude/Code/Cowork/login URL shapes.
- Cold-start queue, second-instance, open-url, continue-activity and renderer-ready acknowledgement.
- Packaged-only registration and managed disableDeepLinkRegistration.
- Shared safe open-file containment path.
- HMAC, TTL, ranges, caps, transient handles, stable Cowork deliverables and cleanup.
- Explicit unsupported behavior for hosted login, Cowork mounts without backend, and claude-simulator://.

### Other features

Compare against SPEC.md, Difference.md, REVERSE.md, AUDIT.md, and installed evidence. Implement every remaining provider-neutral feature that is actually in scope.

Do not fake Anthropic-hosted admin settings, Spaces backend, Buddy/BLE pairing, or an iOS/Android simulator unless the repository has a real provider-neutral requirement for them.

## Testing

Run focused files individually to avoid the known monolithic hang:

node --test --test-timeout=60000 --test-force-exit tests/<file>.test.mjs

Required groups:

- Browser: browser-catalog, browser-compat, browser-native-host, browser-install, browser-extension-catalog, chrome-bridge.
- SSH/Office: ssh-helper, ssh-session-manager, ssh-broker-client, office-catalog, office-mcp-process, microsoft-auth, msal-cache.
- Cowork/Win32: cowork-deliverables, cowork-fixture-service, cowork-provision-windows, cowork-reference, cowork-windows-service, cowork-windows-transport, cowork-windows-vm, computer-use-capabilities, computer-use-win32-native, computer-use-win32-uia.
- Deep/media: deep-links, deep-link-model, media-protocol, win-protocol.

Then run:

npx vite build
npm run build
cd ..\harness
npm test

If npm run build fails because this reference asset is absent, report it exactly and do not invent a replacement:

reference/installed-2.42304.0-20261017/ion-dist/assets/v1/vendor-frame-DfPJ1QmD.js

If the full suite hangs, use a per-file timeout/force-exit driver and classify failures as source, Windows/POSIX environment, missing reference, or fixture issues.

Before final response:

- node --check every modified CJS/MJS;
- git diff --check;
- inspect the complete diff for secrets and accidental reference edits;
- confirm agent-tools-preview.test.mjs was preserved;
- update docs/installed-5.11492-features.md with exact test/build counts;
- distinguish fixture parity from live official integration;
- list every incomplete item and exact external evidence required.

## Mandatory progress reporting

Every 60 seconds, and after each meaningful command, report:

~~~
[HH:MM:SS] PHASE <n> — <title>
Done: <files and concrete behavior>
Running: <command>
Evidence: <tests/runtime/evidence IDs>
Next: <one action>
Blocker: <none or exact blocker>
Secrets: none exposed
~~~

Do not say “complete” while any safe implementation remains. At the end, provide changed files, completed features, incomplete features, blockers, and exact test results.
