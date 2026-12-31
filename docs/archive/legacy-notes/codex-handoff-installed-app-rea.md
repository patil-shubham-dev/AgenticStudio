# Handoff: finish the REA pass over the installed Claude Desktop (Codex session)

**Why this file exists.** The comparison of this clone against the *newer*
Claude Desktop installed on this machine (MSIX **5.11492.5.0**) is only partly
done. The UI side is settled — the clone's `app/src/generated/` was sliced from
the same frontend build (383 of the 421 chunk hashes exist in the installed
`ion-dist/assets/v1`), so the gap is the **host** (Electron main) and the
subsystems the newer build added on top. Those subsystems were located by
reading the installed package, but they have **not** been analysed with REA's
semantic engine: the one whole-artifact analysis hit the server's 300 s budget
(`javascript.analysis_timeout_ms`) and was interrupted, and only one chunk
(`index.chunk-BfRVXOt3.js`, the local-agent/SSH engine) was analysed
successfully with a caller-selected source scope.

This file is the brief for that work. It is written so a **Codex** session can
run it, and so the results can be migrated back into **OpenCode** afterwards:
every finding lands in a repository document, and the raw evidence lands in the
gitignored `analysis/` tree.

---

## 1. Paste this into the Codex session

> You are analysing the **installed Claude Desktop app** on this Windows machine
> to find out what it does that our clone (`C:\Users\SHUBHAM\Desktop\Claude-Desktop-Clone`)
> does not. You are **not** implementing anything: the findings are the
> deliverable, because the implementation is done separately by OpenCode.
>
> **Target (read-only reference; do not modify it):**
> `C:\Program Files\WindowsApps\Claude_5.11492.5.0_x64__pzs8sxrjxfjjc`
> - `app\resources\app.asar` — the Electron main process (88.8 MB)
> - `app\resources\ion-dist.asar` — the renderer frontend (208 MB)
> - `app\resources\cowork-svc.exe`, `smol-bin.x64.vhdx` — the Cowork VM
> - `app\resources\claude-ssh-proxy.exe`, `claude-ssh-broker.exe`, `claude-ssh-askpass.exe`
> - `app\resources\chrome-native-host.exe`, `app\resources\office365-mcp\`
> - `AppxManifest.xml` — the registered protocol (`claude://`), file types, capabilities
>
> **Already extracted (scratch, safe to read, may be deleted):**
> `C:\Users\SHUBHAM\AppData\Local\Temp\opencode\claude-5.11492\app` (main process,
> unpacked) and `...\ion` (renderer, unpacked). If they are gone, re-extract:
> `node new-2.42304.0\app\node_modules\.bin\asar.cmd extract <file.asar> <dir>`
> (the `.asar.unpacked` members cannot be extracted; ignore those files).
>
> **Our clone (read-only for you):** `new-2.42304.0\app\electron` (host),
> `new-2.42304.0\app\src` (renderer), `new-2.42304.0\harness` (engine).
> The host's own docs are `AUDIT.md` (§5.4 holds the comparison so far),
> `REVERSE.md` (§5 is the feature map), `Difference.md` (the gap table),
> `SPEC.md` (the feature catalog).
>
> **Task — analyse these eight areas of the installed app and say, for each,
> what it does, how it is implemented, and whether our clone can carry the same
> behaviour with the code it already has:**
> 1. **SSH / remote local sessions** — `claude-ssh-proxy.exe`, `claude-ssh-broker.exe`,
>    `claude-ssh-askpass.exe`, the `ssh_engine` mode in the local-agent manager
>    (`index.chunk-BfRVXOt3.js` has the mode names `ssh_off`, `ssh_engine`,
>    `local_sessions_off`), `ssh-remote-server-state.json` in the app data folder.
> 2. **Computer use on Windows** — `@ant/computer-use-mcp` (in `app.asar.unpacked`),
>    the `computer_use.node` binding, the permission model (`cu-side-panel`,
>    `cu-esc`, `cu-app-indicator`, `cu-glow`, `cu-teach`), what the driver can
>    actually do (capture, input, AX tree) and how a host without a native
>    driver could get the same behaviour.
> 3. **The Cowork VM** — `cowork-svc.exe`, `smol-bin.x64.vhdx`, the session
>    lifecycle (`cowork-runtime/` in our clone is the counterpart) and what the
>    VM provides (the guest SDK, the file sandbox, the delivery path).
> 4. **Office add-ins** — `office365-mcp` (MSAL runtime), the Office trusted
>    catalog in `AppxManifest.xml`, what the add-in surface does.
> 5. **The browser extension** — `chrome-native-host.exe`, the
>    `com.anthropic.claude_browser_extension` native-messaging host, the
>    `[claude-in-chrome] MCP server registered` line in the app's own log, and the
>    extension's tools. Our clone has its own bridge (`app/electron/browser/`,
>    `claude-ext/`) — say what the official one does that ours does not.
> 6. **Deep links** — the `claude://` protocol: which URL shapes it understands
>    (`claude://claude.ai/...`, `claude://code/new`, `claude://cowork/new`,
>    `claude://cowork/shared-artifact?uuid=`, `claude://login/...`), how a link
>    that arrives while the app is closed is handled, and the
>    `disableDeepLinkRegistration` setting.
> 7. **Media and simulator protocols** — `claude-media://` (HMAC-signed image
>    URLs with range requests, `SessionMedia` in the main log) and
>    `claude-simulator://` (the iOS/Android simulator bridge).
> 8. **The account surfaces** — `/admin-settings/*` (85 routes), `/settings/memory`,
>    `/settings/browser-extension`, Spaces (`spaces-present` in the app data
>    folder), and Buddy (the BLE device pairing: `buddy-ble`, `buddy.js`).
>
> **How to analyse.** Prefer the REA MCP server if it is registered:
> `analyze_javascript_application` with `input_path` = the extracted tree and
> `source_paths` = the files that matter (a caller-selected scope is fast: one
> chunk was analysed in seconds); `inspect_analysis_view` with
> `source: { kind: 'retained-evidence', evidence_id: … }` to page the result.
> The whole 88 MB artifact does **not** fit the default budget: raise
> `javascript.analysis_timeout_ms` with `update_analysis_settings`
> (`changes: [{ setting: 'javascript.analysis_timeout_ms', action: 'set', value: 1500000 }]`)
> and, if the REA MCP is not available at all, use the CLI fallback
> `npx -y rea-agents@6.9.0 analyze-javascript-application <path> --analysis-timeout-ms 1500000 --json`
> (run it in the background; it takes minutes).
> Cheap static helpers already exist and are often faster: `strings.mjs` (dump
> the string literals of a file), `find-string.mjs` (print the context around a
> string in a tree), `route-diff.mjs` (the route sets of two trees) — all in
> `C:\Users\SHUBHAM\AppData\Local\Temp\opencode\`.
>
> **Deliverables (write them; do not only report them in chat):**
> - `new-2.42304.0\analysis\installed-5.11492\<area>.json` — the raw REA
>   evidence per area (this folder is gitignored).
> - `new-2.42304.0\docs\installed-5.11492-features.md` — the curated findings:
>   one section per area with (a) what the installed app does, (b) the evidence
>   ids / file + offset, (c) what our clone already has, (d) the gap, (e) the
>     smallest honest way to close it (reuse an existing module, or say why it
>     is out of scope), (f) a verdict: `port now` / `port later` / `do not port`.
>   Name the clone files you would touch (`new-2.42304.0\app\electron\…`) so
>   the implementation can start without re-reading the installed app.
> - `new-2.42304.0\analysis\installed-5.11492\index.json` — a machine-readable
>   index: `{ area, verdict, evidence_ids, clone_files, notes }` per area.
>
> **Rules.** Read-only on the installed app and on the clone's source: do not
> edit `app/electron/**`, `app/src/**` or `harness/**` (OpenCode is working
> there in parallel and conflicts would cost more than they save). Copying
> official code verbatim is not wanted either: record the *behaviour* and the
> pattern, and let the clone reuse its own modules. Never print or store a
> token, cookie or key from the installed app's data folder; refer to it by
> name only. Follow `AGENTS.md` (the repository's rules) and keep the working
> tree LF (`\.gitattributes`).
>
> **When you are done**, say so in chat with the paths you wrote and the
> verdicts per area, and note anything you could not resolve.

---

## 2. What is already done (do not redo it)

| Commit | What it changed |
|---|---|
| `086695f` | The MCP App widget model context: the `<widget_context_hint>` now goes into the next `turn/start` and `read_widget_context` is served as an app tool (`app/electron/agent-tools/widget-context.mjs`). The installed app's counterpart is `ui/update-model-context` → `noteAcceptedSend` → `B5tintml Wx` / `BPh06o4s r`. |
| `e0b7759` | `.gitattributes` (`* text=auto eol=lf`): the sources are LF on every platform, so the CRLF-only test failures are gone. |
| `f5109a3` | The Windows test-harness path bug (`new URL(…).pathname` → `fileURLToPath`): the app suite no longer hangs, and the SSR/fixture failures are gone. `CodexClient` now takes `options.serverArgs` so a fixture can be a script under Node. |
| `c26c9f9` | The preview's port identity check on Windows (`netstat -ano` + one PowerShell process-table query), where the host used to answer nothing. |
| `ae2a4c7` | `AUDIT.md` §5.4 — the comparison so far, and P3's status. |

Open items in the clone (not REA work, but they are where the findings land):
the app test suite still stalls in `app/tests/agent-tools-preview.test.mjs`
(the terminal test hands the service a macOS-only environment, so Windows
PowerShell fails with `8009001d`); `app/scripts/package-win.mjs` still ends in
`ditto`; there is no auto-updater and no Win32 computer-use driver.

## 3. Where the clone's counterpart lives (reuse targets)

| Installed app | Clone counterpart |
|---|---|
| main process (`app.asar`) | `new-2.42304.0/app/electron/main.cjs` (+ `preload.cjs`, `prefs/`, `agent-tools/`, `computer-use/`, `cowork-runtime/`, `browser/`) |
| renderer (`ion-dist.asar`) | `new-2.42304.0/app/src` (the official chunks are sliced under `app/src/generated/`) |
| the model engines | `new-2.42304.0/harness/packages/` (`codex-app-server`, `acp-bridge`, `opencode-bridge`, `zcode-bridge`, `code-desktop-app`) |
| the deep-link / protocol surface | `app/electron/main.cjs` (`protocol.registerSchemesAsPrivileged`, the `file-preview` and `mcp-app-sandbox` schemes) |
| the browser extension | `app/electron/browser/` + `new-2.42304.0/claude-ext/` |

## 4. Rules of engagement

- The installed app is a **reference**: read it, never run it, never modify it.
- Do not commit anything from the installed app's package (its assets are
  Anthropic's). Findings and behaviour only.
- Raw evidence goes to `new-2.42304.0/analysis/` (gitignored); the curated
  document goes to `new-2.42304.0/docs/` (committed).
- When the Codex limit expires, the curated document plus the raw JSON is
  everything OpenCode needs to continue: it is written to be migrated as-is.
