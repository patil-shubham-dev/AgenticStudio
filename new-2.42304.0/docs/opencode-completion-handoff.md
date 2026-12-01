# OpenCode completion handoff: Claude Desktop parity

Purpose: OpenCode is the implementation agent. Codex is the validation agent. Implement the real project in new-2.42304.0, then report exact evidence so Codex can validate. Do not only analyze or write mocks.

Repository: C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone
App: C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\new-2.42304.0\app
Harness: C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\new-2.42304.0\harness
Installed Claude reference, read-only: C:\Program Files\WindowsApps\Claude_5.11492.5.0_x64__pzs8sxrjxfjjc
Extracted scratch reference, read-only: C:\Users\SHUBHAM\AppData\Local\Temp\opencode\claude-5.11492\{app,ion}

## Rules

Read AGENTS.md, this file, docs/installed-5.11492-features.md, analysis/installed-5.11492/index.json, REVERSE.md, AUDIT.md, Difference.md, and SPEC.md first.

- Never modify installed or extracted Claude files.
- Never print/commit passwords, tokens, cookies, private keys, authorization headers, or MSAL cache contents.
- Do not copy official source verbatim. Reimplement observed behavior and protocol shapes.
- Preserve unrelated work, especially app/tests/agent-tools-preview.test.mjs.
- Use apply_patch for repository edits, LF endings, and no destructive Git commands.
- Keep provider-specific logic in host/provider adapters, not renderer code.
- Every slice needs a test that fails without it.
- Do not bypass Cowork package-signature checks.
- Do not call a live VM method that starts/stops/spawns or sends guest data unless a legitimate compatible service/client is available.
- Do not claim a live integration complete from static strings, source contracts, or mocks alone.
- If blocked, continue safe implementation/tests and record the exact blocker.

## Already implemented; improve, do not redo

- deep-links.cjs/main.cjs: Claude/Code/Cowork parsing, cold-start and second-instance forwarding.
- media-protocol.cjs: HMAC signed claude-media URLs, containment, MIME checks, 10 MiB cap, range requests.
- browser/compat.cjs, native-host.cjs, bridge-client.cjs, install.cjs: compatibility host/alias support and observed official IDs fcoeoabgfenejglbffodgkkbkcdhcgfn and dihbgbndebgnbjfmelmegjepbnkhlgni.
- browser/catalog.cjs: strict live-style tools/list response validation without guessed tool names.
- ssh-helper.cjs, ssh-askpass-protocol.cjs, ssh-session-manager.cjs: helper path/env/lifecycle seam and non-secret state.
- cowork-runtime/windows-transport.cjs, windows-service.cjs, windows-vm.mjs, provision.mjs, runtime-worker.mjs: Windows service framing and runtime adapter.
- office/microsoft-auth.cjs, trusted-catalog.cjs, mcp-process.cjs, msal-cache.cjs: PKCE/Graph, consent plan, MCP child, safeStorage cache.
- native/computer-use/win32/computer_use_win32.cpp: GDI capture, cursor/display queries, click/drag, Unicode typing, common keys, focused UIA Invoke/Value, UIA tree.
- native/computer-use/build-win.mjs and scripts/probe-computer-use-native.cjs: Windows build and Electron smoke probe.

Current smoke evidence: Electron loaded the native addon and returned screenCapture:true, axTrusted:true, and a non-empty UIA element list. Focused parity suite is 32/32 green.

## Evidence facts

Raw evidence: analysis/installed-5.11492/. Curated evidence: docs/installed-5.11492-features.md. Evidence IDs include:
SSH: ssh.mode-selector, ssh.native-binaries, ssh.appx-aliases.
Computer use: cu.dependency, cu.native-binding, cu.permission-surface.
Cowork: cowork.native-assets, cowork.guest-contract, cowork.clone-runtime.
Office: office.manifest-virtualization, office.mcp-runtime, office.tool-families.
Browser: browser.native-host-binary, browser.native-messaging-registration, browser.mcp-dependency.
Deep links: deep.appx-registration, deep.action-shapes, deep.cowork-shapes, deep.cold-start, deep.policy.
Media: media.hmac-range, media.transient-handles. Simulator: simulator.protocol, simulator.scope.
Accounts: account.admin-routes, account.settings, account.spaces, account.buddy.

### Observed Cowork contract

Service name CoworkVMService; pipe \\\\.\\pipe\\cowork-vm-service; 4-byte big-endian JSON length; request {method,id,params}; response {id,success,result|error}; events have no normal request id.

Observed methods: configure, subscribeEvents, startVM, stopVM, isRunning, isGuestConnected, spawn, kill, writeStdin, isProcessRunning, sendGuestResponse, installSdk.

startVM fields: bundlePath, memoryGB, cpuCount, apiProbeURL, guestProxy, ipv6.
spawn fields: id, name, command, args, isResume, cwd, env, additionalMounts, allowedDomains, oneShot, mountSkeletonHome, oauthToken.
Events: stdout, stderr, exit, error, networkStatus, apiReachability, startupStep, guestLog, kernelLog, guestConnectionChanged, vmStopped.

A read-only probe from node.exe reached the live pipe but was rejected because the client was not part of the signed Claude AppX package. This is a real identity gate, not a bug to bypass.

### Observed SSH facts

Helpers are Go builds associated with github.com/anthropics/ssh-askpass. Proxy expects exactly one command-file argument. Environment names: CLAUDE_SSH_ASKPASS_RELAY, CLAUDE_SSH_ASKPASS_BROKER, SSH_ASKPASS, SSH_ASKPASS_PROMPT, SSH_ASKPASS_REQUIRE. Static field names include chain, frame, reply, close, conn, pipe, client_pid, pid, exe, v, id, ok, answer, proof, gone, pid_elsewhere, ancestors. Static strings do not prove private frame semantics; real helper/faithful transcript is required.

### Observed browser and Office facts

Browser ships chrome-native-host.exe, host name com.anthropic.claude_browser_extension, depends on @ant/claude-for-chrome-mcp, and registers native messaging for Chrome/Brave/Edge/Chromium/Arc/Vivaldi/Opera/Island/PrismaAccessBrowser. Obtain the actual catalog through live tools/list; do not guess names.

Office ships office365-mcp, MSAL/Graph functionality, and trusted Office WEF catalog virtualization. The clone has secure cache/process seams but not the bundled executable or live tenant proof.

## Phases and exact work

### Phase 0: baseline

From app run:

~~~
node --test tests/deep-links.test.mjs tests/media-protocol.test.mjs tests/ssh-helper.test.mjs tests/ssh-session-manager.test.mjs tests/cowork-windows-service.test.mjs tests/cowork-windows-transport.test.mjs tests/cowork-windows-vm.test.mjs tests/cowork-provision-windows.test.mjs tests/microsoft-auth.test.mjs tests/msal-cache.test.mjs tests/office-catalog.test.mjs tests/office-mcp-process.test.mjs tests/browser-compat.test.mjs tests/browser-catalog.test.mjs tests/computer-use-capabilities.test.mjs tests/computer-use-win32-native.test.mjs
~~~

Record count before editing.

### Phase 1: Win32 computer use

Touch primarily:
app/native/computer-use/win32/computer_use_win32.cpp
app/native/computer-use/build-win.mjs
app/electron/computer-use/native.cjs
app/electron/computer-use/capabilities.cjs
app/electron/computer-use/service.cjs
app/electron/computer-use/ax-helper.cjs
app/tests/computer-use-*.test.mjs

Implement recursive UIA traversal with stable indexes/roles/frames; element-index targeting and expected-role validation for axClick/axType/axKey; ScrollPattern; listWindows/focus/foreground ownership; executable identity mapping (never trust an arbitrary requested bundle id); modifier-aware chords, wheel, mouse button/count, drag interpolation; explicit refusal for secure/elevated/inaccessible/unsupported controls. Keep addon Electron-hosted and fail closed.

Acceptance: Electron capture/UIA smoke; unit tests for index/role guard, unsupported patterns, chords, wheel, refusal. Do not inject uncontrolled input in tests; use disposable fixtures or mocked UIA.

### Phase 2: Cowork

Touch:
app/electron/cowork-runtime/windows-transport.cjs
windows-service.cjs
windows-vm.mjs
provision.mjs
runtime-worker.mjs
deliverables.mjs
app/scripts/package-win.mjs
Cowork tests.

Implement service executable/hash/package identity policy; configure -> subscribeEvents -> provision disk/SDK -> start VM -> wait guest -> install SDK -> spawn; mounts/domains/OAuth without logging token; stdin/stdout/cancel/resume/exit; artifact containment/cleanup; staging diagnostics.

Do not use the installed signed service from an untrusted clone. If unavailable, build a local fixture implementing the observed protocol and keep live validation blocked.

Acceptance: fragmented/coalesced frame fixture, correlation/events/cancel/delivery, and a compatible-service harmless echo integration.

### Phase 3: SSH

Touch:
app/electron/ssh-helper.cjs
ssh-askpass-protocol.cjs
ssh-session-manager.cjs
harness/packages/deepseek-ai-dsh-ssh/
provider bridge packages
SSH app/harness tests.

Implement redacted real/faithful broker transcript; framing, askpass, broker connection/close/reply, PID/executable checks, reconnect/timeouts/cancel; provider-neutral remote state; remote file and process operations behind existing permission roots/approvals.

Acceptance: command, askpass, stdout/stderr, exit, cancellation round-trip; no secret state; explicit Windows errors.

### Phase 4: Office

Touch:
app/electron/office/microsoft-auth.cjs
msal-cache.cjs
mcp-process.cjs
trusted-catalog.cjs
app/electron/agent-tools-host.cjs
app/scripts/package-win.mjs
Office tests.

Resolve actual packaged office365-mcp with development override; confirm its framing and initialize/tools/list; use safeStorage/OS credential provider for serialized MSAL cache; consent login/refresh/logout/clear; Graph origin/scope restrictions; shutdown; explicit trusted catalog consent/executor.

Acceptance: fake MCP lifecycle/error/crash/cache tests and one consented harmless Graph read plus catalog registration/rollback. Redact all auth material.

### Phase 5: browser

Touch:
app/electron/browser/catalog.cjs
compat.cjs
native-host.cjs
install.cjs
bridge-client.cjs
chrome-bridge-service.cjs
claude-ext/service-worker.js
browser tests.

Use explicit configured official host and allowed origins; capture live tools/list and store redacted fixture; map official call/result/error/cancel/permission; validate manifests/registry for all observed browsers; preserve unknown future tools and reject malformed/dangerous messages.

Acceptance: live or faithful fixture catalog/call/result/error/cancel/reconnect; no cookies/page content/auth logging.

### Phase 6: media/deep links

Touch deep-links.cjs, media-protocol.cjs, main.cjs, preload.cjs, cowork-runtime/deliverables.mjs, package-win.mjs. Complete transient handles, expiry/cleanup, stable deliverables, all URL shapes, cold-start forwarding, and disableDeepLinkRegistration in packaged Windows. Keep claude-simulator explicitly unsupported unless scope changes.

### Phase 7: verification

Run from app:

~~~
npm test
npm run build
~~~

Then from harness:

~~~
npm test
~~~

Missing reference asset currently blocks app build: reference/installed-2.42304.0-20261017/ion-dist/assets/v1/vendor-frame-DfPJ1QmD.js. Do not invent/copy arbitrary assets. Separate source failures from Windows/POSIX fixture failures.

Update docs/installed-5.11492-features.md after each phase with changed files, behavior, evidence IDs/runtime results, exact test counts, remaining gaps, and verdict.

## Progress reporting

Every 60 seconds use exactly:

~~~
[HH:MM:SS] PHASE <n> — <short title>
Done: <concrete files/behavior>
Running: <current command>
Evidence: <tests/runtime/evidence id>
Next: <one action>
Blocker: <none or exact blocker>
Secrets: none exposed
~~~

At phase end provide changed files and test counts. Final response must separate complete, incomplete, external blockers, commands/results, and Codex validation targets. Never call anything complete solely because a mock/source-contract test passed.

