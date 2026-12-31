# Codex Master Task: Finish Missing Claude Desktop Features

Use this document as the execution brief for a new Codex chat working in:

`C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone`

The goal is to finish the missing, user-visible Claude Desktop-style features in
the existing OpenClaude Desktop clone. Preserve the clone's provider system and
existing UI. Do not start a new application and do not remove OpenCode, Codex,
DeepSeek, Kimi, Qwen, MiniMax, Gemini, MiMo, ZCode, or OpenAI-compatible
provider support.

## Non-negotiable rules

1. Read `AGENTS.md`, `SPEC.md`, `Difference.md`, `REVERSE.md`, `AUDIT.md`,
   `features.md`, and the installed-app findings before editing code.
2. Inspect the current worktree first. Existing changes belong to the user.
   Do not reset, revert, delete, or overwrite unrelated work.
3. Do not change working behavior merely for cleanup or personal preference.
   Change existing code only when it is broken, incomplete for the requested
   parity feature, unsafe, or failing a reproducible test.
4. Keep the existing provider architecture and provider connections intact.
   Test the app with the already configured OpenCode provider before and after
   each provider-related change.
5. Do not commit API keys, cookies, OAuth tokens, Claude session data, MSAL
   caches, private certificates, or machine-specific secrets.
6. Do not copy proprietary Claude source code or bypass authentication. Use
   observed behavior, compatible protocols, open-source libraries, and local
   substitutes. Reuse patterns only when they are independently implemented.
7. Do not claim live parity when only a fixture, mock, or static analysis was
   tested. Mark every result as `implemented`, `fixture-tested`, `live-tested`,
   `blocked`, or `not ported`.
8. Do not touch the installed Claude application or the user's real app-data
   folders. Treat the installed application as read-only.
9. Keep files LF formatted and run `git diff --check` before finishing.
10. Every changed behavior needs at least one focused test and one documented
    manual verification path.

## Current state and evidence

The repository already contains substantial compatibility work. Before adding
anything, verify the current state rather than duplicating it. Relevant areas
include:

- `new-2.42304.0/app/electron/`
- `new-2.42304.0/app/src/`
- `new-2.42304.0/app/native/computer-use/`
- `new-2.42304.0/app/tests/`
- `new-2.42304.0/harness/`
- `new-2.42304.0/docs/archive/installed-5.11492-features.md`
- `new-2.42304.0/docs/opencode-final-completion-handoff.md`
- `new-2.42304.0/docs/opencode-master-remaining-tasks-prompt.md`

The focused parity suites previously passed 126/126. Treat that as a baseline,
not as proof that all live integrations exist. Re-run the suites before editing
and record any regression separately from pre-existing failures.

The known external-runtime gaps are:

- Claude's signed Cowork service, VM image, guest SDK, and production delivery
  path are unavailable for redistribution.
- Claude's private signed SSH helper and its real remote-filesystem transcript
  are unavailable.
- The official Claude browser extension's live MCP catalog is not available as
  a source artifact.
- The packaged Office MCP executable and a consented Microsoft tenant are not
  available by default.
- The full repository build may require a missing reference asset under
  `reference/installed-2.42304.0-20261017/`.

The correct engineering response is to implement useful local/open-source
equivalents, not to invent that these proprietary artifacts are present.

## Phase 0 — baseline and inventory

Before changing code:

1. Run `git status --short` and save a baseline summary in the handoff log.
2. Read the documents listed above and extract every `missing`, `partial`,
   `blocked`, `unsupported`, and `TODO` item that is still user-visible.
3. Run the existing focused tests, `npx vite build`, and the provider smoke
   tests. Do not spend the whole task repeatedly rerunning the known hanging
   full suite.
4. Start the app using the existing OpenCode provider. Verify:
   - app starts and the main window renders;
   - a conversation can be created;
   - a prompt can be sent and a response streamed or returned;
   - cancellation works;
   - tool approval works;
   - files and attachments do not break the provider bridge;
   - switching provider does not erase conversation state.
5. Record exact failures before fixing them. Do not “fix” tests by weakening
   assertions or removing provider cases.

## Phase 1 — provider-preservation and application reliability

This phase is mandatory because the clone is a universal provider harness.

Inspect and test the provider boundary in:

- `new-2.42304.0/harness/`
- `new-2.42304.0/app/electron/`
- provider catalog/configuration files
- renderer provider selection and streaming components
- existing provider tests

Fix only reproducible bugs such as:

- broken OpenCode process startup or path quoting on Windows;
- lost stderr/exit codes;
- incomplete streaming, cancellation, or timeout handling;
- malformed tool-call or approval messages;
- provider switching that corrupts session state;
- secrets appearing in logs or UI;
- Windows path, shell, environment, or encoding errors.

Add regression tests for every fix. Run at least one real OpenCode-provider
smoke test using the user's existing configuration without printing secrets.
Do not replace the provider architecture with Claude-specific calls.

## Phase 2 — Cowork local equivalent

Target behavior: a local isolated work environment that can receive a task,
execute approved operations, expose files/results, and stream progress through a
stable transport.

Inspect existing code first:

- `app/electron/cowork*`
- `app/electron/*deliverables*`
- `app/electron/*session*`
- `app/electron/*transport*`
- `app/electron/*runtime*`
- `app/tests/cowork-*`

Implement a provider-neutral local backend using the safest available option:

- WSL2, Docker, or a clearly detected local worker process;
- named pipes or another local IPC mechanism with framed JSON messages;
- explicit handshake, protocol version, request id, progress, result, error,
  cancellation, and shutdown messages;
- workspace mount restrictions and path containment checks;
- approval before host-side file/process effects;
- deterministic fixture mode when the real runtime is absent.

Do not attempt to reproduce Claude's signed service or VM image. The UI should
show a clear unavailable/degraded state when the local runtime is missing.
Test startup, handshake, task delivery, progress, cancellation, crash restart,
path traversal refusal, artifact delivery, and clean shutdown.

Likely files to touch only if necessary:

- `app/electron/cowork*.cjs` or `.mjs`
- `app/electron/main.cjs`
- relevant renderer session/deliverable components
- `app/tests/cowork-*.test.mjs`
- a small local worker/fixture under an existing test or scripts directory

## Phase 3 — SSH / remote local sessions

Target behavior: connect to a user-selected local or remote machine, create a
session, stream stdout/stderr, send input, handle exit/cancel, and expose remote
files only through explicit approved operations.

Use standard OpenSSH and open-source Node libraries. Do not depend on Claude's
private helper executable. Preserve the existing `ssh_engine` abstraction if it
already exists.

Required behavior:

- Windows OpenSSH and ordinary `ssh.exe` path discovery;
- host, port, user, identity-file, and known-hosts configuration without
  logging private key contents;
- strict host-key policy with an explicit user decision;
- framed session events with correlation ids;
- stdout/stderr separation, exit status, signal/cancel, reconnect, timeout;
- remote command and bounded remote file transfer;
- safe quoting and refusal of ambiguous/untrusted paths;
- clear unsupported state when credentials or an SSH server are unavailable.

Test with a local fixture server or an ephemeral local OpenSSH server when
available. Never store a private key in the repository. Document which parts
are standard OpenSSH compatibility and which Claude-specific behavior remains
unknown.

## Phase 4 — real Windows computer use

Preserve the existing Win32 native binding if it works. Do not replace it with
a mock merely to make tests pass.

Required quality bar:

- desktop/foreground capture with correct display scaling;
- mouse move, click, double-click, buttons, wheel, drag, and modifier chords;
- Unicode keyboard input and guaranteed key-up cleanup on cancellation;
- UI Automation tree with stable per-snapshot indexes and runtime-id
  revalidation before acting;
- roles, names, enabled/checked state, bounds, and window ownership;
- Invoke, Value, Toggle, SelectionItem, and Scroll patterns;
- explicit unsupported errors when a pattern is absent;
- secure desktop, lock screen, password fields, elevated/unsafe window refusal;
- executable identity checks; caller-supplied bundle ids must not be trusted;
- fail-closed loading for unpacked or unexpected native binaries.

Test first with a harmless local Windows app such as Notepad or Calculator,
then run contract tests. Do not automate destructive actions. Keep the native
source, build script, Electron loading path, and capability policy aligned.
Document compiler/runtime prerequisites and the exact smoke-test result.

## Phase 5 — Office integration without hidden credentials

Implement the useful local contract without pretending Graph access exists.

Required layers:

- Office MCP process discovery and lifecycle management;
- JSON-RPC/MCP framing, request ids, progress, errors, cancellation, and
  shutdown;
- catalog and capability discovery;
- explicit account-required state;
- MSAL cache location and schema handling that never prints or commits tokens;
- OAuth/device-code or browser login flow only when the user intentionally
  starts it;
- token expiry, account switch, logout, and cache corruption handling;
- Graph permission scope display and least-privilege defaults.

Use a local deterministic Office MCP fixture for tests. Use Microsoft Graph
only in a manual test when the user supplies an account and explicitly starts
authentication. Do not add fake successful Graph results to production code.

## Phase 6 — browser extension compatibility

Do not claim the local fixture is the official Claude extension. Build a clean
extension bridge that supports an extension the user controls.

Required pieces:

- native-host manifest discovery and Windows registry/path handling;
- Chrome native messaging framing and size validation;
- extension connect/disconnect/reconnect;
- MCP `initialize`, `tools/list`, `tools/call`, errors, cancellation, and
  permission/approval routing;
- catalog validation: required fields, unique names, schemas, descriptions,
  safety metadata, and deterministic ordering;
- clear capability/version negotiation;
- redaction of cookies, auth headers, page content, and tokens from logs.

Use an open-source or locally created test extension. If the official extension
is not installed and logged in, mark live catalog validation blocked. Do not
scrape or copy private extension source.

## Phase 7 — deep links, media, simulator, account surfaces

Audit and finish only real gaps in:

- `claude://` registration, cold start, second-instance delivery, queued links,
  focused routing, and packaged/unpackaged behavior;
- `claude-media://` containment, HMAC validation, expiry, range requests,
  content type, and invalid-request errors;
- `claude-simulator://` behavior: implement only if a safe local equivalent is
  clearly useful; otherwise show an explicit unsupported state;
- settings/admin/memory/Spaces surfaces already represented by the clone;
- Buddy/BLE pairing only as a local capability/status surface unless a safe
  open-source implementation and hardware test are available.

Test every URL shape already documented in the installed-app findings. Never
accept arbitrary filesystem paths, unsigned media URLs, or unvalidated deep-link
commands.

## Phase 8 — UI quality and design language

Use the installed app and public Claude Desktop screenshots/documentation only
as visual references. Web research is allowed for current public behavior and
layout ideas, but do not copy proprietary source or private assets.

Preserve the clone's current design system. Improve only where a requested
feature is visibly incomplete or broken. Match the existing Claude-like
language for:

- spacing, typography, corner radius, neutral colors, focus rings;
- sidebars, sheets, dialogs, command menus, empty/error/loading states;
- approval prompts and safety explanations;
- keyboard navigation, escape/back behavior, resize behavior, and reduced
  motion/accessibility.

Avoid broad visual rewrites. Every visual change must have a before/after
reason, a screenshot or manual check, and a regression test where practical.

## Testing and completion gate

Run the following from the correct directories and record exact results:

1. Focused tests for every changed subsystem.
2. Full app tests with timeouts and a written classification of failures.
3. Harness tests with Windows-specific failures separated from regressions.
4. `npx vite build`.
5. `npm run build`; if blocked by a missing external reference asset, record the
   exact path and do not fabricate the asset.
6. `node --check` for changed JavaScript files.
7. Native addon rebuild and harmless Windows smoke test when computer use code
   changes.
8. OpenCode provider manual smoke test: launch, send, stream, cancel, tool
   approval, attachment/file operation, provider switch, restart.
9. `git diff --check` and a secret scan of changed files.

A task is complete only when:

- the feature works locally without Claude credentials where a local substitute
  is possible;
- unavailable live integrations fail clearly and safely;
- OpenCode and existing providers still work;
- tests cover success, cancellation, malformed input, unavailable runtime, and
  permission refusal;
- docs identify implementation status and remaining external blockers;
- no unrelated working behavior was changed.

## Required handoff document

Update or create:

`new-2.42304.0/docs/archive/codex-missing-features-progress.md`

After every meaningful work slice, append:

- timestamp;
- files changed;
- behavior added or bug fixed;
- tests run and exact result;
- OpenCode provider smoke-test result;
- evidence source (repository test, local runtime, REA, or web source);
- blocked items and why they cannot be verified;
- next smallest task.

At the end, include a table with one row per feature and these columns:

`feature | implementation status | local test | live status | files touched | remaining risk`

Do not report “1:1 complete” unless live behavior was actually observed. The
final response must plainly separate implemented local equivalents from Claude
proprietary integrations that remain unavailable.

## Suggested first command sequence for a new Codex chat

```powershell
Set-Location 'C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone\new-2.42304.0\app'
git -C .. status --short
Get-Content ..\AGENTS.md
Get-Content ..\docs\installed-5.11492-features.md
npm test -- --test-timeout=60000
npx vite build
```

Then inspect the provider smoke path and run the focused suites before making
any edit. Work phase by phase, keep the progress document current, and stop
only after all locally achievable work is tested and every external blocker is
explicitly documented.
