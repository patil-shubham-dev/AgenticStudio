# Difference.md — SPEC vs this repo today

Read it as: **SPEC.md** = what the new universal app must have; **this repo**
(`new-2.42304.0/` + the packaged win32-x64 build) = what exists today. Evidence:
the two full inventories of `app/` (714 test files) and `harness/` (113 suites)
plus the shipped `app.asar`.

Verdict up front: **the UI surface is essentially complete** — this is not a
skeleton, it's a working recreation with dense test coverage. What's missing is
almost entirely the **universal model layer** and a set of **Windows realities**.
What's extra is the multi-core machinery this project invented — which is exactly
the part worth improving rather than deleting.

---

## 1. MISSING — in SPEC, not in the repo

| Spec item | Status today | Where it would go |
|---|---|---|
| **N1 Provider registry** | Not built. Only per-core catalogs exist: `codex-app-server/src/models.js` (over dsh `listProviders`), `opencode-bridge/src/models.js` (`GET /config/providers`), ACP throwaway-session probing | `harness/packages/universal-core/` |
| **N2 OpenAI-compatible adapter** | Enabled for the DeepSeek core (P2, `8d8f226`): the dormant `llm-pi-ai` row is written through the managed overlay for every custom provider (`{api: 'openai-completions'\|'openai-responses'\|'anthropic-messages', baseURL, apiKeyEnv\|inert headers, models}`); preset rows cover Groq/Cerebras/Mistral/OpenRouter/Gemini/Anthropic/OpenAI plus local servers | extend adapter coverage to the other cores |
| **N3 Anthropic Messages adapter** | Partial: `dsh-llm-deepseek` already speaks Anthropic Messages (baseURL `api.deepseek.com/anthropic`) — a generic Anthropic adapter is a config row away; custom providers can select `anthropic-messages` today | Part 1 |
| **N4 Gemini native adapter** | Missing. Gemini today = Gemini CLI via ACP bridge (OAuth or saved key), not the free-tier API; the P2 preset reaches the Gemini OpenAI-compatible endpoint instead | Part 1 |
| **N5 Local engine adapter** (Ollama/LM Studio) | **Shipped (P2)**: keyless first-class presets on `http://127.0.0.1:11434/v1` / `:1234/v1` through the `llm-pi-ai` row; `isLocalEndpoint` decides keyless server-side; a dedicated local core is not needed for the Chat Completions path | Part 1 |
| **N6 Capability detection/degradation** | Partial: image-input is a per-route catalog flag; no systematic capability→UI-hiding layer | Part 1 |
| **N7 Free-key presets** | **Shipped (P2, `8d8f226`)**: Groq/Cerebras/Mistral rows with verified endpoints/models, OpenRouter `:free` note, keyless local rows; GitHub Models retired 2026-07-30 and deliberately absent. Live free-key streaming proof still pending | Part 1 + `features.md` |
| **N8 Key store** | Partial: `provider-keys.bin` (Electron safeStorage) + `CODE_DESKTOP_PROVIDER_KEY_<ROUTE>` env exist; but bridges also write plain config files (e.g. Gemini saved key as 0600 file — meaningless on Windows) | Part 1 |
| **N9 Fallback chains** | Missing — one model per session; a rate-limit fails the turn | Part 1 |
| **N10 Provider-aware retry mapping** | Partial: `dsh-llm-retry` exists with stable failure codes, but only DeepSeek routes are wired to it | Part 1 |
| **N11–N12 Usage/pricing/catalog for many providers** | Partial: pricing table is DeepSeek-shaped (`aliases bill as deepseek-flash`) | Part 1 |
| **Windows computer use** | Entire `native/computer-use/**` is Swift/macOS; no Windows driver; settings page gated to darwin | Part 3 — **decided 2026-11-13: build a Win32 driver** |
| **App auto-updater** | None ("update items have no local updater"); only per-core updates | Part 3 |
| **Verified Windows packaging** | `app/scripts/package-win.mjs` exists, unverified on this machine; `npm run package` targets darwin-arm64; node-pty prebuilds are darwin-arm64 in the package script | Part 2 |
| **Real Windows sandbox** | Shell commands run UNCONFINED on Windows (documented trade-off; file fence intact, read-only shell asks first) | Part 3 |
| **Deliberately absent official features** (fine to keep absent): `/feedback /bug /share /ultrareview`, Claude-account sign-in, rich native tray popover (approximated) | Preserved absence, tested | none |
| **`old-2.31226.0/` decision** | Removed from disk and git — deletion committed `0dee8b0` (2026-11-13) | resolved: commit the deletion |

## 2. EXTRA — in the repo, beyond the Claude app spec

These are OpenClaude's own inventions (the official app has none of them). They're
the reason this repo is the right starting point for a universal harness:

| Extra | What it is | Keep? |
|---|---|---|
| Multi-core system | 9 cores (DeepSeek built-in, Codex, ZCode, OpenCode, MiMo, Kimi, Qwen, Gemini, MiniMax), core registry/manager, install/switch/update UI | Yes — this IS the universality mechanism |
| Extension Packs | Any folder/zip with `{core, bridge/}` becomes a new core at boot | Yes |
| `providers.json` + managed overlay rows | App-side way to add endpoints/keys to the DeepSeek core with zero core changes | Yes — extend into the universal registry (N1) |
| Cordis profile layering | `cordis.yml` → `cordis.patch.yml` → runtime `overlay.patch.yml`/`user.patch.yml` (SAFE_MODE skips) | Yes, document it |
| ACP per-thread overlay homes | Copies + rewrites each agent's config dir per thread so agents "own" their config | Yes (adapter plumbing) |
| ZCode provider-proxy | Loopback HTTP proxy rewriting system prompt/maxTokens/temperature per thread — exists because ZCode exposes no prompt seam | Yes; spec should require engines expose a prompt seam (§1) |
| zh-CN i18n (17 namespaces), OpenDyslexic font, 26 code themes | Recreation additions | Keep (cheap, tested) |
| Harness settings page | Numeric/URL fields for dsh rows with reset-to-default | Keep |
| Fake-model loopback test rig | Scripted Anthropic-Messages model proving full turns with no key/network — the pattern every new adapter test reuses | Yes — foundation for Part 1 tests |
| DeepSeek account flows (device-code/browser login, plan meters, privacy toggles) | Built-in-core specifics | Keep as one provider among many |
| Attached-service agent tools (client-mcp relay) | On an attached OpenCode service, the app hosts its own MCP server over `GET /api/experimental/client-mcp` (scoped by `location[directory]`) so the model can drive the native Preview pane | Yes — this is what makes the free-key attached service usable |

## 3. IMPROVEMENTS — scope inside the extra parts

Ranked; each is small, concrete, and preserves the §1 invariants.

1. **One adapter contract instead of four.** Codex app-server (`dsh-llm`), ACP
   agents, opencode `@ai-sdk` rows, and ZCode provider configs all model "a
   provider" differently. Define the universal interface once (N1) and make each
   bridge a thin projection of it. This is Part 1, and it removes the biggest
   maintenance risk.
2. **Deduplicate `win-process.js`** — three byte-identical copies
   (`packages/*/src/win-process.js`) with a test whose whole job is asserting
   they stay identical. One shared module deletes the problem, not just the test.
3. **Extract a protocol conformance suite.** Each bridge got its own regression
   rounds (acp round3–10, opencode cross-r4, zcode…). Pull the common cases
   (initialize, turn lifecycle, approvals, usage, errors) into one suite every
   new core must pass before it can register.
4. **Promote the dormant `llm-pi-ai` row to first-class** (spec N2) — the no-code
   provider path already exists; document it, test it, and build N5/N7 on it.
5. **Windows key hygiene.** Keys written as "0600 files" are unprotected on
   Windows; route all bridge key storage through safeStorage/DPAPI (`provider-keys.bin`
   pattern).
6. **Windows sandbox honesty → real sandbox.** Restricted-token/AppContainer or
   Constrained-Language pwsh profile for the `pwsh-sandbox` row; keep the current
   ask-first behavior as the fallback.
7. **Vendor payload diet.** `vendor-packages/` ships 66 tarballs (34 packages × 2
   builds) plus an 8.3 MB source patch that is not runtime-wired. Pin one build
   set; move the patch to a branch or drop it.
8. **Kill the external feature-flag dependency.** `src/host-growthbook.mjs` gates
   UI on a GrowthBook host flag; replace with a local flag file (no network).
9. **Minimal updater.** Even a "check latest release on GitHub → notify" row beats
   the current no-op update menu.
10. **Packaging script parity.** Make `package:win` the tested default on this
    machine (win32 node-pty prebuilds, icon, `package-win.mjs` verification).
11. **Computer use: extract the JS service layer** (`electron/computer-use/*`, 37
    modules) so the tool contract (`capture/click/type/…`) is driver-swappable;
    then a Win32 driver becomes Part 3 work instead of a rewrite.
12. **Test-suite sharding.** 714 files forced through `--test-concurrency=1`;
    shard by directory for CI/local speed (isolation is per-file already).
13. **Sync the docs.** SPEC.md §2N/Difference are living docs — update in the
    same commit as behavior changes (AGENTS.md convention).

## 4. What already matches SPEC

- The entire §2A–2M surface exists with its tests: windows/popouts/tray, sidebar,
  composer, transcript/plan/tool cards, all panes (diff/files/terminal/preview/
  tasks/btw), 35 slash commands, full shortcut catalog, every settings page,
  permission modes + approvals, cores/MCP/skills/plugins/hooks, workflows,
  routines, usage/storage, i18n/themes.
- The harness already speaks the §1 protocol uniformly across 4 archetypes with
  113 suites, including no-network e2e (`codex-thread-lifecycle`,
  `fake-model-smoke`) — the pattern Part 1's adapter tests will reuse.
- The shipped win32-x64 build (Electron 44.4.3, app v0.2.187) proves the app runs
  on Windows today with `resources/harness/` alongside the asar.

## 5. Decisions — ANSWERED by the user (2026-11-13)

1. **Free keys held:** OpenRouter, Google Gemini, Groq, Mistral La Plateforme,
   Cerebras/SambaNova → these are the N7 presets (P2 shipped Groq/Cerebras/Mistral
   plus the existing OpenRouter/Gemini rows; GitHub Models was retired on
   2026-07-30 and is not wired). Plus a **new requirement:** integrate the locally
   installed **OpenCode (v2.2.6) as a model/provider backend** — investigated, see
   `OpenCode-Integration.md`.
2. **Local models in v1:** Yes — Ollama/LM Studio shipped (P2) as keyless
   first-class presets through the OpenAI-compatible adapter path.
3. **Branding:** **Agentic Studio** — renamed from **"OpenClaude Desktop"** on
   2026-12-01; the data folder keeps the old name so existing sessions carry over.
4. **Windows computer use:** Build a Win32 driver in Part 3 (not just a "macOS only" row).
5. **`old-2.31226.0/`:** Commit the deletion → done, `0dee8b0`.
