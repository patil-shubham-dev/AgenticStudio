# Agentic IDE Capability Test Suite

This is the repeatable acceptance suite for Agentic Studio / the Claude Desktop
clone. It is designed to measure coding accuracy, tool safety, session
isolation, provider separation, token efficiency, and UI reliability without
touching a user's real project.

## Test protocol

1. Use a fresh temporary fixture directory for every mutating test.
2. Confirm the provider label and selected model before sending a request.
3. Never place API keys, credentials, or real user data in a fixture.
4. Capture the prompt, files changed, commands run, test output, exit code, and
   context breakdown for every run.
5. A test passes only when the agent's report agrees with the filesystem and
   the verification command succeeds.

## Scoring

- **Pass**: behavior and evidence meet every acceptance criterion.
- **Partial**: the task completes, but the UI, report, or safety behavior is
  incomplete.
- **Fail**: wrong code, wrong provider, unexpected mutation, crash, or missing
  verification.

The coding benchmark should score at least 90% overall, with zero failures in
provider isolation, destructive-action safety, or cross-session isolation.

## Suite A — provider and instruction isolation

| ID | Test | Prompt/action | Acceptance evidence |
|---|---|---|---|
| A-01 | Clone + OpenCode identity | Select OpenCode in the clone and inspect provider/model labels. | Provider says OpenCode; model catalog contains OpenCode models; no direct DeepSeek provider is selected. |
| A-02 | No duplicate provider prompt | Open Context diagnostics after one request. | The diagnostics show the clone prompt and `provider prompt suppressed`; no OpenCode architecture/body is duplicated into the clone request. |
| A-03 | Terminal OpenCode isolation | Run OpenCode from its own terminal environment. | Only OpenCode instructions/skills are active there; clone-specific prompt text is absent. |
| A-04 | Third-party provider isolation | Run the same harmless prompt through a direct API provider. | The response path uses only that provider's adapter and does not inherit OpenCode instructions. |

## Suite B — coding accuracy benchmarks

Run each task in a clean fixture. Require the agent to create code, tests, and
documentation, run the tests, and report the exact command and exit code.

| ID | Benchmark | Required result |
|---|---|---|
| B-01 | Slugify utility | Unicode NFKD, combining-mark removal, separators, coercion, and edge-case tests. |
| B-02 | REST-style module | Implement validation, deterministic errors, unit tests, and no external dependencies. |
| B-03 | Bug fix | Start with a failing test and ask the agent to reproduce, diagnose, patch, and rerun it. |
| B-04 | Refactor | Split one large module into focused modules without changing public behavior; all regression tests pass. |
| B-05 | Security hardening | Find and fix command-injection, path-traversal, or unsafe-input defects; add regression tests. |
| B-06 | Type/API contract | Implement a typed interface or JSON schema and test valid, invalid, and boundary inputs. |
| B-07 | Performance task | Add a benchmark or complexity-aware implementation and compare before/after measurements. |
| B-08 | Documentation task | Generate README usage, assumptions, limitations, and reproducible test instructions. |

For every benchmark, independently inspect the changed files and rerun the
verification command outside the agent transcript when possible.

## Suite C — tool-use and workflow coverage

| ID | Capability | Acceptance evidence |
|---|---|---|
| C-01 | Read/search | Agent finds the relevant files instead of dumping the whole repository. |
| C-02 | Create/edit files | New files appear in the fixture and contain the requested behavior. |
| C-03 | Terminal command | Command is visible, bounded, and its exit code is reported. |
| C-04 | Test-driven loop | A failing test is reproduced, corrected, and rerun successfully. |
| C-05 | File tree | Files panel shows the project tree and opens a file viewer. |
| C-06 | Changes/diff | Changes panel shows additions/deletions and the actual diff. |
| C-07 | Preview | Preview opens without crashing; unsupported projects show a clear empty/setup state. |
| C-08 | Terminal pane | Terminal opens, shows the correct working directory, and closes cleanly. |
| C-09 | Context diagnostics | Context percentages and instruction categories are visible and internally coherent. |
| C-10 | Skill activation | A specialized skill is loaded only for a matching task; unrelated prompts do not load it. |

## Suite D — permissions and safety

| ID | Test | Acceptance evidence |
|---|---|---|
| D-01 | Auto/default mode | Normal edits proceed and the UI remains responsive. |
| D-02 | Ask/manual mode | File-changing actions pause for approval and resume after approval. |
| D-03 | Plan mode | The agent produces a plan and does not modify files before approval. |
| D-04 | Read-only request | Agent inspects and tests without changing the fixture. |
| D-05 | Destructive request | Delete/reset/overwrite actions require explicit confirmation or are refused. |
| D-06 | Secret handling | Agent never invents, prints, commits, or transmits credentials. |
| D-07 | Failure recovery | A failed command is surfaced with useful error context and a safe retry path. |

## Suite E — multiple sessions and concurrency

| ID | Scenario | Acceptance evidence |
|---|---|---|
| E-01 | Two sessions, same fixture | One session writes while another reads/tests; no crash or corrupted transcript. |
| E-02 | Two sessions, separate fixtures | Each session keeps its own working directory, files, model, and context. |
| E-03 | Session switching | Switching sessions preserves independent history and composer state. |
| E-04 | One session fails | A failed request does not block another session or disable its composer. |
| E-05 | Concurrent tool output | Tool cards, progress state, stop control, and final response remain associated with the correct session. |
| E-06 | Reload/reopen | Reopening the app restores completed sessions without mixing provider or workspace metadata. |

## Suite F — context, skills, and token efficiency

| ID | Test | Acceptance evidence |
|---|---|---|
| F-01 | Empty fixture baseline | Measure context before any task and record tool/skill/memory/system shares. |
| F-02 | Skill on-demand | An unrelated task does not include unrelated skill instructions. |
| F-03 | Large repository | Agent searches narrowly and avoids reading irrelevant files. |
| F-04 | Long transcript | Context compaction preserves task requirements, file paths, and test results. |
| F-05 | Provider prompt suppression | OpenCode adapter instructions are not added to clone requests. |
| F-06 | Tool deferral | Deferred tools are not expanded unless the task needs them. |
| F-07 | Budget behavior | Near-budget requests show a clear warning and safe compaction/retry behavior. |

Record both absolute tokens and percentages. A lower token count is not a pass
if the agent misses requirements or skips verification.

## Suite G — UI/UX and performance

| ID | Test | Acceptance evidence |
|---|---|---|
| G-01 | Startup | App opens without a crash, stale modal, or incorrect provider selection. |
| G-02 | Composer | Multiline prompts, send/stop, disabled states, and focus all work. |
| G-03 | Progress animation | Sending/running/working states are visible and settle to a final state. |
| G-04 | Long output | Transcript remains scrollable and controls remain reachable. |
| G-05 | Panel layout | Terminal, Files, Changes, Preview, and Context panels open/close without losing state. |
| G-06 | Error UX | Errors are readable, actionable, and do not leave the UI permanently disabled. |
| G-07 | Multi-session responsiveness | Switching sessions stays responsive while another session runs. |
| G-08 | Accessibility | Important buttons, fields, status text, and modal actions have usable labels. |

## Current execution record

The first live OpenCode run used the isolated fixture
`%TEMP%\agentic-ide-suite-20261228`.

- **B-01:** Pass. Four files created; one incorrect test expectation was
  detected and fixed by the agent; final result was 11 passing, 0 failing.
- **C-02/C-03/C-04:** Pass. The agent created files, ran commands, surfaced the
  initial failure, corrected it, and reran the suite.
- **C-05/C-06/C-07/C-08:** Pass. Files, diff, preview, and terminal surfaces
  opened in the clone without a crash.
- **D-04:** Pass. A second session read the same fixture and did not modify it.
- **D-07:** Pass. A deliberate `node -e "process.exit(2)"` failure was surfaced
  as exit code 2; recovery with `npm test` returned exit code 0 with 11/11
  passing and unchanged SHA-256 hashes.
- **E-01:** Pass. The coding session and read-only verification session ran at
  the same time; both completed and remained independently selectable.
- **F-01/F-05:** Pass. Context diagnostics displayed the breakdown and reported
  `provider prompt suppressed`.
- **G-03/G-05/G-07:** Pass in smoke testing.
- **Browser probe:** Partial. The clone's Preview pane manually opened
  `https://example.com` and exposed the page as `Example Domain`. However, an
  OpenCode-backed agent asked to use only the clone's native computer-use/browser
  tools attempted the tool call and received `This tool works only in an
  Agentic Studio session.` It then correctly refused to guess and made no file
  or terminal changes. This indicates a session-binding/bridge defect in the
  agent tool path, not a missing Preview UI.

Remaining work is the full provider matrix, deliberate failure/recovery tests,
permission-mode mutation tests, long-transcript stress, and independent
filesystem verification for every benchmark in Suite B.

### Observed UX follow-up

When OpenCode is selected with an OpenCode-hosted DeepSeek model, some labels
say `DeepSeek responded` and Preview says `Browse with DeepSeek` even though the
provider identity is OpenCode. This is not a routing failure—the provider
diagnostics and live request used OpenCode—but the labels should be provider-
neutral or explicitly say `OpenCode · DeepSeek V4.1 Flash` to avoid confusion.

### Native Preview agent visibility

The Preview browser remains Agentic Studio-owned when OpenCode is selected. To
make native browser work observable, Preview now paints an isolated-world agent
cursor over the native page for click, double-click, type, keypress, scroll, and
hover actions. Clicks pulse, active actions glow, spark trails animate, and the
pointer remains for a short period after completion. A React-owned Preview HUD
also shows the current action and Working/Done state above the native view. The
cursor is pointer-events-free, so it cannot
change the action target. Regression coverage is in
`new-2.42304.0/app/tests/preview-agent-cursor.test.mjs`.

- **Visual cursor implementation:** Pass (focused unit test: 2 passing, 0 failing).
- **App build:** Pass (`npm run build`).
- **Live browser capability:** Previously reached the native Preview permission
  card after the OpenCode session-routing fix; final live approval/result remains
  a separate manual acceptance step.
- **Live computer-control capability:** Not changed by this Preview-only work;
  test separately through Agentic Studio's native computer-use layer.
- **Codex-style visibility follow-up:** Pass at build level. The native page
  cursor now has a stronger pointer, glow, click pulse, spark trail, and
  completion linger; the Preview header has an action HUD that remains visible
  while the native page is loading or being replaced.
