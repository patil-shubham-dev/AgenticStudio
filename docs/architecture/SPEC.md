# SPEC.md — the Claude app surface, specified feature-by-feature

Target of this spec: **one app, our own engine and our own window, universal to any
model available, running on free keys** — built by modifying Agentic Studio
(formerly OpenClaude Desktop, `new-2.42304.0/`), not from scratch.

Every feature below has exactly **one test** that proves it. Existing tests are in
`app/tests/` or `harness/tests/` (relative to `new-2.42304.0/`). A test that does not
exist yet is marked **NEW** with its intended name. Build plan is in §4.

---

## 0. Study targets and evidence

| Target | What it is | Evidence |
|---|---|---|
| Repo source `new-2.42304.0/app` | Electron+React UI, components sliced from official Claude Desktop 2.42304.0 by 48 `scripts/extract-*.mjs` generators | Full inventory; **714** `*.test.mjs` files |
| Repo source `new-2.42304.0/harness` | Backend cores: DeepSeek Harness (dsh runtime, 34 vendored packages), ACP bridge (Gemini/Qwen/Kimi/MiniMax), OpenCode bridge (OpenCode/MiMo), ZCode bridge, Codex app-server protocol | Full inventory; **90** `*.test.mjs` suites (`npm test`) / 105 files incl. 14 smokes (REVERSE.md §4.8) |
| Shipped build `OpenClaude Desktop-win32-x64/` | Packaged Windows build: `app.asar` (48.4 MB) + `resources/harness/`, Electron 44.4.3, app v0.2.187 | REA `analyze_javascript_application` on the asar (module graph + integrity; see §5) |
| Official Claude Desktop | **Not installed on this machine** (only data folders `%LOCALAPPDATA%\Claude*` remain). Its feature surface is recovered via the extracted components, their generators, and the 714 parity tests (e.g. `composer-claude-parity`, `transcript-parity-models`) | Indirect via the above |

Rule for reading this spec: the UI feature set IS the official Claude Desktop Code
surface (components run as extracted), so "the Claude app" = what §2 catalogs; the
harness contract (§1) is what the app already speaks and what every new provider must
preserve.

---

## 1. The universal harness contract (must not change)

The app ↔ engine protocol is newline-delimited JSON-RPC (no `jsonrpc` field) over
stdio, launched as `<binary> app-server --stdio`:

- **Requests the app makes**: `initialize`, `model/list`, `account/*` (read,
  rateLimits/read, rateLimitResetCredit, login/start|cancel, logout, usage/read),
  `config/*`, `mcpServerStatus/list`, `skills/list|config/write`, `plugin/installed|read`,
  `hooks/list`, `thread/*` (start, resume, read, turns/list, items/list, list, name/set,
  archive/unarchive, delete, unsubscribe, close, fork, revert, compact/start, queue/*,
  goal/*, backgroundTerminals/*), `turn/start|steer|interrupt`, `review/start`,
  `codeDesktop/*` (appTools/changed, stats/read, systemPrompt/preview,
  contextUsage/read, sideQuestion, tools/list, agents/list, coreSettings/*,
  thread/permissions, workflow/*, thread/move).
- **Streaming notifications every core must emit**: `thread/started`, `turn/started`,
  `item/started`, `item/agentMessage/delta`, `item/reasoning/summaryTextDelta`,
  `item/commandExecution/outputDelta`, `item/completed`, `turn/plan/updated`,
  `thread/tokenUsage/updated`, `thread/name/updated`, `turn/completed`
  (completed|interrupted|failed + TurnError), `account/rateLimits/updated`.
- **Reverse channel**: the app runs the `code_desktop` agent-tools MCP server and
  hands it to the core via `CODE_DESKTOP_AGENT_TOOLS_SERVER/SOCKET/TOKEN`
  (`harness/tests/app-tool-names-sync.test.mjs`).
- **Adapter archetypes** (all three must stay possible): in-process adapter
  (`dsh-llm`), per-thread process adapter (ACP), per-bridge server adapter
  (opencode/zcode).
- **Invariants**: model-agnostic app layer; no secrets in profile rows (env /
  OS credential store only); image input is a per-route catalog property; no `top_p`
  in model params (temperature/maxTokens clamped); provider-aware retry
  (`dsh-llm-retry`); stable failure codes (`NO_ADAPTER`, `MISSING_CREDENTIAL`,
  `AUTH`, `RATE_LIMIT`, `CONTEXT_WINDOW_EXCEEDED`, `QUOTA`, …).
- **Reference tests**: protocol shape `harness/tests/zcode-bridge.test.mjs`,
  cross-core parity `harness/tests/bridge-agent-parity-r2.test.mjs`,
  fake-model e2e `harness/tests/codex-thread-lifecycle.test.mjs` +
  `harness/tests/fake-model-smoke.mjs` (scripted loopback model — the pattern all
  new provider tests reuse: no key, no network, private HOME).

---

## 2. Feature catalog — every feature, one test each

### 2A. Window shell & multi-window

| # | Feature | One test |
|---|---|---|
| A1 | Main window; up to 8 windows; layout persisted + restore | `app/tests/window-registry.test.mjs` |
| A2 | Window state (bounds, zoom 0.25–5×) restore on launch | `app/tests/window-state.test.mjs` |
| A3 | Windows titlebar overlay (40px WCO) vs macOS traffic lights | `app/tests/window-chrome.test.mjs` |
| A4 | Application menu with Windows-adapted accelerators | `app/tests/app-menu.test.mjs` |
| A5 | Tray icon + plan/usage rows + close-to-tray | `app/tests/menu-bar.test.mjs` |
| A6 | Quit guard (confirm with running/unsaved work) | `app/tests/quit-guard.test.mjs` |
| A7 | Clean shutdown/flush of file edits | `app/tests/shutdown.test.mjs` |
| A8 | Session popout windows (cap 16, restore after relaunch) | `app/tests/session-popout-windows.test.mjs` |
| A9 | Pane popouts (own window, dock back) | `app/tests/popout-window.test.mjs` |
| A10 | Popout controls (keep-on-top, open-in-main) | `app/tests/popout-controls.test.mjs` |
| A11 | Single instance lock (second launch focuses) | `app/tests/boot-events.test.mjs` |
| A12 | Zoom clamp + menu binding | `app/tests/r4e-zoom-menu.test.mjs` |
| A13 | Custom protocol handlers `oc-file-preview:` / `oc-mcp-sandbox:` | `app/tests/file-preview-frame.test.mjs` + `app/tests/mcp-app-sandbox.test.mjs` |
| A14 | Split view grid (up to 5×2), drag reorder, resizer keys | `app/tests/split-view-model.test.mjs` + `app/tests/tile-layout-model.test.mjs` |
| A15 | Split-window wiring (sessions split across windows) | `app/tests/split-windows-wiring.test.mjs` |
| A16 | Boot event ordering | `app/tests/boot-events.test.mjs` |

### 2B. Navigation shells

| # | Feature | One test |
|---|---|---|
| B1 | Sidebar sections (projects/sessions, menus, palette) | `app/tests/sidebar-model.test.mjs` |
| B2 | Sidebar drag-reorder + width resize handle | `app/tests/sidebar-reorder-current.test.mjs` (generated via `extract-sidebar-reorder`) |
| B3 | Sidebar filter/sort/status/PR rows | `app/tests/sidebar-filter-current.test.mjs` |
| B4 | Command palette (⌘K search-or-start) | `app/tests/sidebar-palette.test.mjs` |
| B5 | Session rail (context breakdown, changes, servers, background tasks) | `app/tests/session-rail-i18n.test.mjs` + generated rail tests (`source-plan-pane` family) |
| B6 | Context breakdown bar (messages/buffer/free space/categories) | `app/tests/context-usage-model.test.mjs` |
| B7 | Titlebar (What's new, fold, tooltips) | `app/tests/titlebar-fold.test.mjs` |
| B8 | App switch (Chat ⇄ Code ⇄ Cowork surfaces) | `app/tests/source-nav-buttons.test.mjs` (via `source-home-render`) |
| B9 | Code home (greeting, stats card, ideas) | `app/tests/home-model.test.mjs` |
| B10 | Action center (attention rows, PR entries) | `app/tests/home-model.test.mjs` |
| B11 | Onboarding: welcome → requirements (Node 22.19+, git) → agent picker → sign-in | `app/tests/setup-requirements.test.mjs` |
| B12 | Sessions page (list/search) | `app/tests/sessions-page-current.test.mjs` |
| B13 | Resume dialog + thread history import | `app/tests/thread-history-model.test.mjs` |
| B14 | What's new release notes | `app/tests/whats-new-model.test.mjs` |
| B15 | Cowork surface (scheduled/calendar home) | `app/tests/cowork-home-model.test.mjs` |

### 2C. Composer

| # | Feature | One test |
|---|---|---|
| C1 | Composer editor model (drafts, submit, focus handoff) | `app/tests/composer-editor-model.test.mjs` |
| C2 | Composer keys/keystrokes | `app/tests/composer-keys-model.test.mjs` |
| C3 | Attachments (files, images, folder intake, skill chips) | `app/tests/composer-attachments-model.test.mjs` |
| C4 | Draft persistence per session | `app/tests/composer-draft-store.test.mjs` |
| C5 | Placeholder + env pickers (folder/branch/model chips) | `app/tests/composer-placeholder.test.mjs` |
| C6 | Slash menu (autocomplete, ranking, argument hints) | `app/tests/session-command-model.test.mjs` |
| C7 | @-mention dropdown | `app/tests/mention-model.test.mjs` |
| C8 | Queued messages (queue while running, reorder, steer drop) | `app/tests/queued-messages-model.test.mjs` |
| C9 | Model menu + effort submenu + fast mode | `app/tests/model-menu-model.test.mjs` |
| C10 | Permission menu (chin) | `app/tests/source-permission-menu.test.mjs` (via `permission-mode-resolution`) |
| C11 | Usage popover in composer | `app/tests/usage-cost-render.test.mjs` |
| C12 | Send/stop cell, ⌘Enter queue semantics | `app/tests/composer-submit-request.test.mjs` |
| C13 | Claude parity of composer behavior | `app/tests/composer-claude-parity.test.mjs` |
| C14 | Copy reply / rich copy | `app/tests/rich-copy-html.test.mjs` |

### 2D. Transcript & rendering

| # | Feature | One test |
|---|---|---|
| D1 | Transcript rows + states (working line, streaming) | `app/tests/transcript-rows.test.mjs` |
| D2 | Turn box (next-actions, plan model) | `app/tests/turn-box-generated.test.mjs` |
| D3 | Stop request / Esc | `app/tests/stop-request-model.test.mjs` |
| D4 | Steer a running turn | `app/tests/steer-turn.test.mjs` |
| D5 | Interrupt turn | `app/tests/interrupt-turn.test.mjs` |
| D6 | Turn edits (edit user message → rewind lineage) | `app/tests/turn-edits-model.test.mjs` |
| D7 | Turn errors + retry decision | `app/tests/retry-decision.test.mjs` |
| D8 | Question cards (ask-user elicitation, receipts) | `app/tests/async-questions-model.test.mjs` |
| D9 | Plan card + plan pane + checklist + comments | `app/tests/plan-comments-model.test.mjs` |
| D10 | Task list (update_plan/wrap_up tools → plan rows) | `app/tests/turn-plan-generated.test.mjs` (generated by `extract-turn-plan`) |
| D11 | Markdown: blocks, tables, math, images, footnotes | `app/tests/response-blocks.test.mjs` (+ `response-math`, `response-table`) |
| D12 | Streaming pacing + reveal animation | `app/tests/response-pacing.test.mjs` |
| D13 | Syntax highlighting stack (Shiki workers, coalescing) | `app/tests/highlight-service.test.mjs` |
| D14 | Code block run button | `app/tests/code-block-run.test.mjs` |
| D15 | Tool rows (generic/file/shell cards, groups) | `app/tests/tool-cards-f07.test.mjs` |
| D16 | Shell command display (incl. command summary) | `app/tests/shell-command-display.test.mjs` |
| D17 | Subagent cards + lineage/fork markers + chapters | `app/tests/source-agent.test.mjs` (via `agent-model`) |
| D18 | Transcript find + feed navigation | `app/tests/transcript-find-model.test.mjs` |
| D19 | Runtime stats (tokens/speed) | `app/tests/transcript-runtime-stats.test.mjs` |
| D20 | Reasoning display (summary deltas) | `app/tests/reasoning-model.test.mjs` |
| D21 | Message feedback RPC | `app/tests/message-feedback-rpc.test.mjs` |

### 2E. Panes

| # | Feature | One test |
|---|---|---|
| E1 | Changes pane: diff model, file list, headers, commits, whitespace, image diffs, change nav | `app/tests/diff-model.test.mjs` (+ `diff-file-list-model`, `diff-commits-model`) |
| E2 | Diff inline comments | `app/tests/diff-comments-model.test.mjs` |
| E3 | Files pane: tabs, tree, reveal, selection, overflow menus | `app/tests/file-tree-row-model.test.mjs` (+ `file-tab-overflow-model`) |
| E4 | File editor (CodeMirror core, language, selection, commands) | `app/tests/file-editor.test.mjs` |
| E5 | File autosave + dirty guard + quit flush | `app/tests/file-autosave.test.mjs` |
| E6 | File find / name search / content search / go-to-line | `app/tests/file-find-model.test.mjs` |
| E7 | Markdown preview of files | `app/tests/file-markdown-model.test.mjs` |
| E8 | Image viewer | `app/tests/image-input-models.test.mjs` |
| E9 | File live refresh | `app/tests/file-live-refresh.test.mjs` |
| E10 | Terminal pane (xterm, find, selection, navigation, colors) | `app/tests/terminal-model.test.mjs` |
| E11 | Terminal service (node-pty, event routing, shell integration) | `app/tests/terminal-service.test.mjs` |
| E12 | Open in system terminal; quit menu; drop titles | `app/tests/terminal-quit-menu.test.mjs` |
| E13 | Preview pane (tabs, address bar, link routing, copy URL) | `app/tests/preview-model.test.mjs` |
| E14 | Preview service (dev-server control, page scripts, ports) | `app/tests/preview-service.test.mjs` |
| E15 | Preview allowed origins/sites + cookies | `app/tests/preview-allowed-origins.test.mjs` |
| E16 | Preview select element / annotate (sketch canvas) | `app/tests/preview-element-detail.test.mjs` |
| E17 | Background tasks pane + task events + output follow | `app/tests/background-tasks-model.test.mjs` |
| E18 | Side chat (/btw) pane (geometry, keyboard, recovery, store) | `app/tests/side-chat-store.test.mjs` |
| E19 | /btw sessions (queue, read-state, archive, popout) | `app/tests/btw-sessions.test.mjs` |
| E20 | MCP App widget cards (ui:// resources render interactive) | `app/tests/mcp-app-model.test.mjs` |
| E21 | Pane states/keys/shortcuts | `app/tests/pane-keys-model.test.mjs` |
| E22 | View tabs | `app/tests/view-tabs-generated.test.mjs` |

### 2F. Slash commands (35 built-ins)

One test for the catalog: `app/tests/session-command-model.test.mjs`
(per-command gating: `app/tests/core-gated-commands.test.mjs`; custom templates:
`app/tests/custom-commands.test.mjs`).

`/compact /clear /recap /btw /review /fork /subtask /cd /rename /model /effort /fast
/plan /permissions /resume /status /usage /diff /workflow /workflows /tasks /config
/theme /sandbox /add-dir /export /rewind /skills /mcp /plugin /help /copy /login
/update /import`

Explicitly absent (Claude-official, refused with copy): `/feedback /bug /share
/login /logout /ultrareview` — preserved absence, tested by
`app/tests/session-command-model.test.mjs` negative cases.

### 2G. Keyboard shortcuts

One test: `app/tests/shortcuts-dialog-model.test.mjs` (General/Panes/Composer
sections + Windows remapping cmd→Ctrl, ⌥⌘→Ctrl+Alt, F11 fullscreen). Chin keys:
`app/tests/chin-shortcuts.test.mjs`; pane keys: `app/tests/pane-shortcuts.test.mjs`;
card hotkeys: `app/tests/card-hotkeys-model.test.mjs`.

### 2H. Settings (every page)

| # | Page | One test |
|---|---|---|
| H1 | General (appearance, profile, persona, account sign-in rows) | `app/tests/settings-pages.test.mjs` |
| H2 | Usage (plan meters, resets, credits, spend charts) | `app/tests/usage-credits-actions.test.mjs` |
| H3 | Theme page + accent/code-theme preview | `app/tests/settings-theme-preview.test.mjs` |
| H4 | Code page (appearance, sessions, browser, visuals, model & permissions, memories, remote control, beta, imports, privacy) | `app/tests/settings-core-pages.test.mjs` |
| H5 | Instructions (custom/AGENTS.md/project) | `harness/tests/instructions.test.mjs` + `app/tests/instructions-prefs.test.mjs` |
| H6 | Commands (slash templates, global + project) | `app/tests/customize-list-model.test.mjs` |
| H7 | Models (connections, endpoints, base URL, pricing overrides, renames) | `app/tests/model-settings.test.mjs` |
| H8 | This computer › System (startup, tray, storage meter + cleanup, computer use) | `app/tests/storage-meter.test.mjs` |
| H9 | This computer › Developer (local MCP servers, engine status) | `app/tests/developer-server-actions.test.mjs` |
| H10 | This computer › Cores (catalog, install, update) | `app/tests/core-manager.test.mjs` |
| H11 | Customize › Skills / Connectors / Plugins | `app/tests/customize-model.test.mjs` |
| H12 | Advanced › Core options / Harness / Hooks / Profiles | `app/tests/settings-complete-model.test.mjs` |
| H13 | Settings search + anchors + focus return | `app/tests/settings-search.test.mjs` |

### 2I. Permissions & approvals

| # | Feature | One test |
|---|---|---|
| I1 | Permission modes: Auto / Manual / Accept edits / Plan / Bypass (opt-in + org validation) | `app/tests/permission-policy.test.mjs` |
| I2 | Mode resolution layers + kept-bypass after plan | `app/tests/permission-mode-resolution.test.mjs` |
| I3 | Approval cards (transport, focus, draft gate) | `app/tests/approval-card-model.test.mjs` |
| I4 | Approval elicitation protocol (state machine) | `app/tests/approval-elicitation.test.mjs` |
| I5 | Core-side approval waterfall (allowed-once/rejected/cancelled/unavailable) | `harness/tests/approval.test.mjs` |
| I6 | Sandbox presets (read-only/workspace-write/danger-full-access) + FS fence | `harness/tests/sandbox.test.mjs` |
| I7 | Windows honesty: read-only session's shell asks instead of running unconfined; file fence intact | `harness/tests/win-readonly-shell.test.mjs` |
| I8 | Sub-agents pinned approval `never` (workflow-runner client) | `harness/tests/subagents.test.mjs` |
| I9 | Background turn permission narrowing | `app/tests/permission-policy.test.mjs` (backgroundTurnPermission cases) |

### 2J. Extensions

| # | Feature | One test |
|---|---|---|
| J1 | Core registry (9 built-ins: DeepSeek, Codex, ZCode, OpenCode, MiMo, Kimi, Qwen, Gemini, MiniMax) | `app/tests/core-registry.test.mjs` |
| J2 | Core install/update/switch | `app/tests/core-manager.test.mjs` |
| J3 | Extension Packs (import folder/zip, boot registration) | `app/tests/extension-packs.test.mjs` |
| J4 | MCP servers (config, status, OAuth login) | `harness/tests/catalog.test.mjs` |
| J5 | MCP Apps widgets + apps directory | `app/tests/mcp-app-host-generated.test.mjs` |
| J6 | Skills (list, chips, file viewer, enable/disable) | `app/tests/skill-file-model.test.mjs` |
| J7 | Plugins (marketplace, detail, manage) | `app/tests/plugin-manage.test.mjs` |
| J8 | Hooks (lifecycle, trust) | `harness/tests/instructions.test.mjs` (hooks rows) + `app/tests/hooks rows` in settings tests |
| J9 | Built-in `code_desktop` agent-tools server (all tools incl. AskUserQuestion, Cron*, Monitor, session tools, reveal/open-in-editor) | `app/tests/agent-tools-host.test.mjs` |
| J10 | Agent tool name sync between app and every core | `harness/tests/app-tool-names-sync.test.mjs` |
| J11 | Chrome bridge (browser tool via native host) | `app/tests/chrome-bridge.test.mjs` |
| J12 | Worktrees (prepare, dispose dialog, bulk actions) | `app/tests/worktrees.test.mjs` |
| J13 | Git rail (status, PR rows, GitHub issues, branch switch) | `app/tests/git-rail-model.test.mjs` |
| J14 | UNC/batch-file Windows paths for cores | `app/tests/win-unc-paths.test.mjs` + `app/tests/win-batch-file.test.mjs` |

### 2K. Workflows, tasks, routines

| # | Feature | One test |
|---|---|---|
| K1 | Dynamic workflow engine (agent()/parallel()/phase() scripts, PTC sandbox) | `harness/tests/workflow-executions.test.mjs` |
| K2 | Workflow card render + configure-while-running | `app/tests/workflow-card-render.test.mjs` |
| K3 | Workflow resume across core restart (no zombie "running") | `harness/tests/workflow-core-restart.test.mjs` |
| K4 | ZCode/MiMo native workflow projection | `harness/tests/zcode-bridge-workflows.test.mjs` |
| K5 | Task backlog (suggested tasks, spawn/dismiss) | `app/tests/task-backlog.test.mjs` |
| K6 | Routines/scheduled prompts (Cron tools, schedule service, missed-run notes) | `app/tests/local-routines.test.mjs` |
| K7 | Proposals (preset launch cards) | `app/tests/proposal-group-model.test.mjs` |
| K8 | Goals (thread goal states) | `harness/tests/goals.test.mjs` |
| K9 | Artifacts/deliverables library | `app/tests/workflow-artifacts-model.test.mjs` (via artifact-index in harness) |

### 2L. Data & accounting

| # | Feature | One test |
|---|---|---|
| L1 | Session engine: turns, queue, steer, questions, fork, revert, compact | `harness/tests/fork.test.mjs` + `harness/tests/compact.test.mjs` + `harness/tests/queue.test.mjs` |
| L2 | Usage accounting (per-day folds, streaks, fork cuts) | `harness/tests/usage.test.mjs` |
| L3 | Pricing table + overrides | `harness/tests/pricing.test.mjs` |
| L4 | Rate limits (watch, reset credit consume) | `harness/tests/account.test.mjs` |
| L5 | Side questions (aux read-only stream) | `harness/tests/side-question.test.mjs` |
| L6 | Review mode (read-only turn per target) | `harness/tests/review-rewind.test.mjs` |
| L7 | Session log export (ZIP) | `harness/tests/session-log-export` (via store/projection suites) |
| L8 | Import sessions from Claude Code / Codex / OpenCode | `app/tests/thread-history-model.test.mjs` |
| L9 | Subagents (one-shot, continuable, lineage, usage) | `harness/tests/subagents.test.mjs` |
| L10 | Compaction hides, never deletes | `harness/tests/compact.test.mjs` |

### 2M. Appearance, i18n, misc

| # | Feature | One test |
|---|---|---|
| M1 | 3 app themes + reduced motion | `app/tests/theme-prefs.test.mjs` |
| M2 | 26 code themes + custom theme + type tokens | `app/tests/code-theme-catalog.test.mjs` |
| M3 | i18n en-US/zh-CN (17 namespaces, ICU) | `app/tests/i18n.test.mjs` |
| M4 | Secret redaction in UI/logs | `app/tests/secret-redaction-model.test.mjs` |
| M5 | Storage meter + cleanup of inactive sessions/worktrees | `app/tests/storage-cleanup-model.test.mjs` |
| M6 | Keep awake + battery row | `app/tests/source-kept-awake-notice.test.mjs` (via reduced-motion/style suites) |
| M7 | Relative time / infotips / tooltips / dialogs | `app/tests/relative-time-model.test.mjs` |
| M8 | Persona (name, image, directives) | `app/tests/persona-model.test.mjs` |

### 2N. The NEW universal provider layer (added by this project)

These are the features this project adds to make the harness universal. Each ships
with a NEW test in `harness/tests/`:

| # | Feature | One test (NEW) |
|---|---|---|
| N1 | Provider registry (metadata: models, context window, image input, tool-call style, rate limits) loaded from gitignored `providers.json` + managed overlay row | `harness/tests/universal-provider-registry.test.mjs` |
| N2 | OpenAI-compatible adapter (chat completions + responses streaming, tool calls, usage) | `harness/tests/universal-openai-adapter.test.mjs` (scripted loopback HTTP, no key) |
| N3 | Anthropic Messages adapter (streaming SSE, tool use, thinking) | `harness/tests/universal-anthropic-adapter.test.mjs` |
| N4 | Gemini native adapter (streamGenerateContent, function calling) | `harness/tests/universal-gemini-adapter.test.mjs` |
| N5 | Local engine adapter (Ollama / LM Studio discovery via `/api/tags` / `/v1/models`) | `harness/tests/universal-local-adapter.test.mjs` |
| N6 | Capability detection + graceful degradation (hide image input / effort / tools the model lacks) | `harness/tests/universal-capabilities.test.mjs` |
| N7 | Free-key presets (one row per free-tier provider; only providers with a configured key are listed) | `harness/tests/universal-free-presets.test.mjs` |
| N8 | Key storage: Electron safeStorage file (`provider-keys.bin`), never in profile rows, redacted in `profile/read` | `harness/tests/profile.test.mjs` (existing) + `harness/tests/universal-key-store.test.mjs` |
| N9 | Fallback chains (session names a model chain; rate-limit error → next model same turn) | `harness/tests/universal-fallback-chain.test.mjs` |
| N10 | Provider-aware retry mapping to stable failure codes | `harness/tests/universal-retry.test.mjs` |
| N11 | Usage/pricing per provider and per key | `harness/tests/pricing.test.mjs` (extended) |
| N12 | Model catalog merge (native engines + registry) with display names | `harness/tests/models.test.mjs` (extended) |

---

## 3. Free-key wiring (contract with features.md)

- Default state: zero keys configured → app runs, shows provider setup, local
  adapter (Ollama) available with no key at all.
- Free-tier presets listed in `features.md` §"Free keys" map 1:1 to `providers.json`
  rows; each row carries `{api, baseURL, apiKeyEnv, models[]}` and its own retry
  policy. Route id `deepseek` stays reserved for the built-in core.
- No provider may require a paid account for the default experience (AGENTS.md
  rule 5). Anything paid needs a free alternative documented.

## 4. Three-part build plan

**Part 1 — Universal engine (the harness core).**
Replace the single-provider bias with the universal provider layer (§2N): adapter
interface modeled on `dsh-llm` (`llm.stream` chunk protocol, stable failure codes,
no `top_p`), the four adapters (OpenAI-compatible / Anthropic / Gemini-native /
local), the registry + capabilities + free-key presets + key store, and fallback
chains. Implement as a new core `harness/packages/universal-core/` speaking the
exact §1 protocol (reuse `codex-app-server` surface, swap `models.js`/LLM wiring),
so the app needs zero changes. Existing DeepSeek core keeps working untouched.
Exit criteria: §2N N1–N12 tests green; `codex-thread-lifecycle` pattern proves a
full turn against a scripted loopback model for each adapter; app boots and lists
free providers.

**Part 2 — Window & full app surface, Windows-first.**
Carry the complete §2A–2M surface into the new app identity; fix the Windows gaps:
verify `npm run package:win` (`app/scripts/package-win.mjs`), tray/close-to-tray,
UNC + batch-file paths, `pwsh-sandbox` honesty (I7), titlebar overlay, and the
Windows node/git discovery in `electron/setup-requirements.cjs`. Brand and rename
(features.md open decision 3), keep i18n, themes, What's-new. Exit criteria: full
`npm test` green in `app/` (all 714) with the win-* suites passing on this machine;
packaged win32-x64 build launches and completes onboarding against a free key.

**Part 3 — Depth: extensions, workflows, parity.**
Re-enable the deep features on the universal core: agent-tools server (J9/J10) for
the new core, MCP + skills + plugins + hooks surfaces, dynamic workflows (K1–K4)
running against any provider, usage/pricing for multi-provider sessions (L2/L3),
side questions, review mode, subagents, computer-use decision (macOS-only native
layer; on Windows either defer with a visible "macOS only" row or build a
Win32 input/capture driver — needs a user decision), Chrome bridge optional.
Exit criteria: `npm test` green in `harness/` (86 + new), fake-model e2e covers
workflows + subagents + approvals on a free model end-to-end.

## 5. REA evidence (shipped artifact)

- Subject: `OpenClaude Desktop-win32-x64/resources/app.asar`, format `asar`,
  sha256 `1744ce457a3a4f0bad058eb3af36580b43323a213a99eadbe757e71def6c657d`.
- Analysis: REA `analyze_javascript_application` (CLI, 20-min budget), Evidence id
  `ev_abb6a5631b20fd1c6c0bc91273e50666e41896aa22ae5295a0549478bf6daa48`, complete
  record kept at `%TEMP%\opencode\rea-app-asar-utf8.json` (~237 MB; paged, not inlined).
- **Integrity: zero contradictions.** The shipped asar is internally consistent.
- Graph: **5136 JavaScript module nodes** from **967/967 sources retained**;
  Electron main-process surface fully present — 5120 references into
  `electron/*.cjs` modules, `electron/main.cjs` as the hub (797 refs), preload
  surface present, renderer entry `index.html` + `dist/assets/*` (Vite build).
- Known partials (honest coverage): 4 Electron-loading sources not fully
  examined; the main renderer bundle `dist/assets/index-Cl9WbCmK.js` exhausted
  the worker's default 1024 MiB heap during static analysis (facts from it are
  partial, not absent — re-running with `--source-path` on first-party
  `electron/*.cjs` + a larger heap closes this); runtime registration/reachability
  is unproven by static analysis, as always.
- The packaged build's `resources/harness/` ships the bridges described in §1;
  Electron runtime is 44.4.3, app version 0.2.187.

> Note: official Claude Desktop is not installed on this machine; §2 is therefore
> anchored in the extracted official components (generators `scripts/extract-*.mjs`,
> parity tests) plus the shipped artifact above. If the official app is later
> installed, re-run the REA asar comparison to refresh the evidence.
