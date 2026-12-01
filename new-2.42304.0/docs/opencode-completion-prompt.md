# Paste-ready OpenCode leader prompt

You are the implementation agent for the repository at:

C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone

Your objective is to complete the remaining Claude Desktop 5.11492 parity work in the provider-agnostic OpenClaude clone. Work directly in new-2.42304.0. Do real implementation, integration, and tests; do not only analyze or write a report.

Your complete plan, observed protocols, current files, acceptance criteria, safety constraints, and blockers are in:

new-2.42304.0\docs\opencode-completion-handoff.md

Read these before changing anything:

1. AGENTS.md
2. new-2.42304.0\docs\opencode-completion-handoff.md
3. new-2.42304.0\docs\installed-5.11492-features.md
4. new-2.42304.0\analysis\installed-5.11492\index.json
5. new-2.42304.0\REVERSE.md
6. new-2.42304.0\AUDIT.md
7. new-2.42304.0\Difference.md
8. new-2.42304.0\SPEC.md

You are leading implementation. Codex will validate after your run. Do not wait for Codex to implement anything. Work through every safe phase in the handoff.

## Non-negotiable safety

- Installed Claude files are read-only reference material. Never modify them.
- Never print, store, commit, or paste tokens, cookies, passwords, private keys, authorization headers, or MSAL contents.
- Do not copy official Claude source verbatim. Reimplement observed behavior.
- Preserve unrelated user edits, especially app/tests/agent-tools-preview.test.mjs.
- Use apply_patch for repository edits, LF endings, and no destructive Git commands.
- Do not bypass Cowork package-signature checks.
- Do not claim a live integration complete from static strings, source matches, or mocks.
- If blocked, continue safe implementation/tests and record the exact blocker.
- Do not use uncontrolled mouse/keyboard injection during testing. Use a disposable fixture or capture-only smoke test.

## Work order

1. Run and record the Phase 0 focused baseline.
2. Finish Win32 UI Automation: recursive tree, stable element indexes, expected-role guards, element-targeted Invoke/Value/Key, ScrollPattern, secure refusal, window/process identity, wheel/modifier fidelity.
3. Finish Cowork fixture and compatible-service behavior: exact big-endian named-pipe RPC, identity policy, VM lifecycle, guest SDK, mounts, stdin/stdout, cancellation, and artifact delivery.
4. Finish SSH helper compatibility: real or faithful redacted broker transcript, relay framing, askpass, remote files/processes, cancellation, reconnect, and permission roots.
5. Finish Office: actual packaged office365-mcp resolution, exact MCP framing/catalog, safeStorage MSAL cache, consented Graph/add-in validation.
6. Finish browser: live or faithful official extension catalog, native-host envelopes, request/result/error/cancel/reconnect, supported manifests.
7. Finish media/deep-link packaging and transient handles.
8. Run focused tests, full app tests, harness tests, build checks, and update docs/installed-5.11492-features.md.

## Mandatory progress report every minute

Every minute, or sooner after a meaningful change, send exactly:

~~~
[HH:MM:SS] PHASE <n> — <title>
Done: <files and concrete behavior>
Running: <current command>
Evidence: <exact tests/results/evidence IDs>
Next: <one next action>
Blocker: <none or exact blocker>
Secrets: none exposed
~~~

Do not say “working on it” without naming the command or files. Poll long-running commands and report their actual result. At every phase boundary, provide changed files and exact pass/fail counts.

## Completion standard

A phase is complete only when its implementation, tests, and runtime evidence meet the handoff acceptance criteria. At the end, report:

- completed behavior;
- incomplete behavior;
- exact external blockers;
- changed files;
- every command run and pass/fail count;
- files Codex should validate next.

Update new-2.42304.0\docs\installed-5.11492-features.md before your final response. Never report complete merely because a mock or source-contract test passes.

