# Paste-ready OpenCode prompt — finish every remaining feature

Work directly in:

C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\new-2.42304.0

You are the implementation agent. Complete every safe remaining Claude Desktop 5.11492 parity item in the actual OpenClaude clone, not just tests or documentation.

Read and follow this complete execution plan first:

new-2.42304.0\docs\opencode-final-completion-handoff.md

Also read AGENTS.md, docs/installed-5.11492-features.md, analysis/installed-5.11492/index.json, REVERSE.md, AUDIT.md, Difference.md, and SPEC.md.

Use the installed/extracted Claude app as the behavior and protocol reference:

C:\Program Files\WindowsApps\Claude_5.11492.5.0_x64__pzs8sxrjxfjjc
C:\Users\SHUBHAM\AppData\Local\Temp\opencode\claude-5.11492\{app,ion}

The reference is read-only. Use existing generated clone code and observed behavior. Do not wholesale-copy new proprietary Claude source into the clone; independently reproduce behavior and protocol shapes. Never expose secrets.

## Do not stop at the already-passing fixture suites

Audit the entire current worktree for TODO, FIXME, unsupported, native_unavailable, feature_unavailable, port later, fixture-only, placeholder, guessed, missing route, missing tool, and missing packaging resource. Compare against SPEC.md, Difference.md, REVERSE.md, AUDIT.md, the installed evidence, and the handoff. Implement every safe provider-neutral feature that remains.

## Required work

1. Windows computer use:
   - recursive UIA tree and stable indexes/runtime IDs;
   - element-index click/type/key with role and identity revalidation;
   - Invoke, Value, Toggle, SelectionItem, Scroll patterns;
   - window/process identity from executable image, never caller-supplied identity;
   - key chords, wheel, mouse buttons/counts, drag interpolation;
   - secure/elevated/locked/inaccessible refusals;
   - native packaging and fail-closed loading.

2. Cowork:
   - exact configure/subscribe/start/guest wait/SDK install/spawn/stdin/stdout/exit/kill/resume ordering;
   - pinned absolute unlinked service identity and VHDX/SDK validation;
   - mounts, allowed domains, OAuth redaction, cancellation, delivery, stable artifacts;
   - local fixture if signed AppX service cannot accept the clone;
   - never bypass the installed service’s package-signature gate.

3. SSH:
   - real or faithfully redacted broker transcript;
   - proxy command-file boundary, askpass, relay framing, peer verification, reconnect, timeout, cancellation;
   - remote session state, remote files/processes behind existing permissions;
   - no secret persistence or logging.

4. Office:
   - actual packaged office365-mcp resolution;
   - exact MCP framing/tools/list/calls/server requests/crash recovery;
   - safeStorage/OS-backed MSAL cache, refresh/logout/clear/scope restrictions;
   - consented trusted Office catalog install/rollback;
   - provider-neutral MCP integration.

5. Browser:
   - official live tools/list if available, otherwise keep clearly labelled fixture;
   - official call/result/error/cancel/permission/reconnect envelopes;
   - all nine browser registrations and safe uninstall/foreign-entry handling;
   - preserve unknown future tools; reject malformed/dangerous messages;
   - never log page content, cookies, URLs, params, or tokens.

6. Deep links/media:
   - every provider-neutral observed URL shape;
   - cold-start/second-instance/open-url/renderer-ready;
   - packaged-only registration and managed disable;
   - open-file containment;
   - HMAC/TTL/range/cap/transient handles and stable Cowork deliverables;
   - explicit unsupported behavior for hosted login/missing backend/simulator.

7. Any other missing feature found by the audit:
   - implement it if provider-neutral and in scope;
   - keep Anthropic-hosted admin/Spaces/Buddy and mobile simulator as do-not-port unless the repository has a real provider-neutral requirement.

## Test and report discipline

Every change needs a meaningful test. Run focused files individually with:

node --test --test-timeout=60000 --test-force-exit tests/<file>.test.mjs

Run browser, SSH/Office, Cowork/Win32, and deep/media groups from the handoff. Run npx vite build, npm run build, and harness tests. If npm run build lacks the external reference asset, report that exact failure instead of inventing files. If the full suite hangs, use a per-file timeout driver and classify environment failures separately.

Every 60 seconds send exactly:

~~~
[HH:MM:SS] PHASE <n> — <title>
Done: <files and concrete behavior>
Running: <command>
Evidence: <tests/runtime/evidence IDs>
Next: <one action>
Blocker: <none or exact blocker>
Secrets: none exposed
~~~

Before finishing:

- node --check all modified CJS/MJS;
- git diff --check;
- inspect diff for secrets and installed-reference edits;
- preserve app/tests/agent-tools-preview.test.mjs;
- update docs/installed-5.11492-features.md with exact final counts;
- report complete versus incomplete behavior and every external blocker;
- do not claim 1:1 live parity without live evidence.

Start now by reading the handoff and running the baseline.
