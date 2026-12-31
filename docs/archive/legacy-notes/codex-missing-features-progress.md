# Missing-features progress

## Open-source alternative decision

- The selected strategy is backend substitution with the current renderer
  preserved. The detailed comparison and setup gates are in
  `docs/architecture/open-source-alternatives.md`.
- No proprietary Claude source or private assets are copied. Existing local
  generated UI assets remain the visual source of truth.

## 2026-11-15 — SSH remote filesystem completion slice

- Files changed: `app/electron/ssh-remote-files.cjs`,
  `app/tests/ssh-remote-files.test.mjs`, and this document.
- Added bounded OpenSSH remote file reads, listings, and explicitly confirmed
  overwrites. All remote paths are absolute POSIX paths contained by an
  approved root; host-key checking defaults to strict mode; identities and
  known-hosts paths must be absolute; command output and file sizes are capped.
- Focused feature groups: **97/97 passed** sequentially (browser 38/38,
  Cowork 28/28, SSH 19/19, Office 12/12).
- Environment evidence: Windows OpenSSH client `9.5p2` is installed; no local
  `sshd.exe` is installed. The new integration test uses an ephemeral
  open-source `ssh2` server and the real OpenSSH client, with temporary keys.
- OpenCode provider smoke test remains blocked by the local service being down.
- Remaining external gates are unchanged: official extension session, signed
  Cowork service/guest VM, real Claude helper relay, consented Microsoft tenant,
  and hosted Anthropic login.
- Added `app/scripts/office-live-smoke.mjs` and the `office:live-smoke` script.
  It requires an explicitly configured Microsoft public-client registration,
  opens the PKCE consent page, keeps tokens in memory, calls only `get_me`, and
  prints no account payload or token. It is ready for a user-consented tenant
  run but was not started without tenant/client configuration.

## 2026-11-15 — baseline and verification slice

- Files changed in this slice: `app/electron/office/mcp-process.cjs`,
  `app/tests/office-mcp-process.test.mjs`, and this progress document. The
  existing worktree changes listed by `git status --short` were preserved as
  user work.
- Baseline: the worktree already contained the browser, SSH, Office, Cowork,
  Win32 computer-use, deep-link, and media implementations plus focused tests.
- Focused parity suites: **126/126 passed** when the four filesystem-sensitive
  suites were rerun outside the restricted sandbox. The in-sandbox run showed
  14/14 of those tests failing only because AppContainer temp paths reject
  `realpath`/same-volume `rename` with `EPERM`; no production assertion failed.
- `npx vite build`: blocked in the restricted sandbox by Vite worker resolution
  receiving `EPERM` from `realpath` on `src/highlight-worker.mjs` and
  `src/word-diff-worker.mjs`.
- `npm run build`: **passes** after adding a fail-closed prepared-asset
  fallback. When the external reference snapshot is absent, `prepare:ui`
  verifies the complete local prepared asset set and lets Vite build from it;
  it still fails with an actionable error if that fallback is incomplete.
- Harness `npm test`: started and passed the initial account tests, then hung in
  the known monolithic suite; it was stopped rather than allowed to run without
  a per-file timeout driver.
- OpenCode live smoke test: **blocked**. `node scripts/opencode-e2e.mjs` found no
  usable local OpenCode service registration (`attach: failed`, `service DOWN`)
  and did not read or print provider secrets. Existing provider code and
  configuration were not changed.
- Evidence: repository focused tests, local deterministic fixtures, installed
  feature-gap evidence in `docs/archive/installed-5.11492-features.md`, and the
  restricted-runner error output above. Fixture results are not live Claude
  integration evidence.
- External blockers: the signed Cowork service/VM, a live Claude SSH session,
  official browser extension session, consented Microsoft tenant/Graph calls,
  and the reference UI asset remain unavailable for live verification. The
  installed Office MCP JavaScript runtime is available and was protocol-probed
  read-only; the packaged signed Office binary was not driven.
- Next smallest task: start the user’s OpenCode service, then rerun the provider
  smoke path without exposing credentials; use per-file harness tests for any
  failures.
- Office runtime probe: the read-only extracted installed runtime initialized
  successfully through the clone adapter and returned **11 tools**. No tool
  call or Microsoft authentication was attempted. The resolver now supports
  the installed nested resource layout and launches `.mjs` resources through
  Node/Electron Node mode on Windows.
- Cowork installed-resource probe: the installed service and VHDX were found
  (`13,727,056` and `37,748,736` bytes); `readyToRun` remains false because
  the clone must not drive the signed Claude service without its own pinned
  service identity and guest protocol validation.
- SSH remote-files slice: added a provider-neutral OpenSSH filesystem adapter
  with strict host-key defaults, approved-root containment, bounded reads and
  listings, and explicit overwrite confirmation. OpenSSH is installed on this
  Windows host (`OpenSSH_for_Windows_9.5p2`); no local `sshd.exe` is installed,
  so live transfer testing remains unavailable.

## Feature status

| feature | implementation status | local test | live status | files touched | remaining risk |
|---|---|---|---|---|---|
| Browser extension bridge | implemented | 38 browser/bridge tests pass | not live-tested; official extension unavailable | existing browser bridge/catalog/host and fixture files | official envelopes/catalog may differ |
| SSH remote sessions/files | implemented locally / live-tested with ephemeral server | 20 SSH tests pass outside sandbox | OpenSSH client + ephemeral ssh2 server pass; signed helper session unavailable | SSH helper/broker/session, `ssh-remote-files.cjs`, `ssh2` dev dependency | remote host policy and helper deployment differences |
| Office MCP/MSAL | implemented locally / live protocol-probed | 12 fixture/auth tests pass; installed runtime returned 11 tools | Graph live-tested false; no consented tenant | Office adapter, resolver, fixture, tests | Graph permissions, token flow, tenant consent |
| Cowork local equivalent | fixture-tested | 28 Cowork tests pass outside sandbox | blocked; signed service and VM unavailable | existing Cowork runtime/service/fixture files | no isolated production guest |
| Windows computer use | implemented locally | 11 capability/native/UIA tests pass | harmless native smoke not run in this slice | existing Win32 native/policy files | native build and accessibility behavior |
| Deep links | implemented | 14 deep-link/model/protocol tests pass | packaged registration not live-tested | existing deep-link/main/renderer files | packaged AppX routing |
| Media protocol | implemented | 5 media tests pass | not live-tested in packaged app | existing media protocol files | deliverable integration and packaging |
| Claude simulator/account/Buddy surfaces | not ported | explicit unsupported-model tests pass | unavailable by product scope | existing provider-neutral account seams | requires a separate hosted/mobile/hardware product |

