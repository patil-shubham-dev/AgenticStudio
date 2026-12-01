# OpenCode-Integration.md — using the locally installed OpenCode as a model/provider backend

**Date:** 2026-11-13 · **Target:** installed OpenCode **v2.2.6** (Windows x64, npm global)
**Updated 2026-11-28:** the installed service is now **v2.3.2**; §15 records the attached-service client-mcp semantics verified live.
**Scope:** investigation + design (2026-11-13); §15 records the 2026-11-28 attached-service implementation and live verification.
Nothing was changed in OpenCode itself (no config writes, no plugin/MCP installs, no
session data touched). Read-only probes only.

---

## 1. How the installed OpenCode actually works

| Fact | Verified value |
|---|---|
| Version | `opencode v2.2.6` (`opencode --version`) |
| Install | npm global shim: `C:\Users\SHUBHAM\AppData\Roaming\npm\opencode.ps1` (+ `.cmd`/PowerShell shims) |
| Architecture | **Client–server.** The TUI/CLI are clients of a shared **background service**; sessions, config, plugins, permissions, and credentials live on the service |
| Service (now) | Running at a dynamic `127.0.0.1:<port>` (pid from `GET /api/info`; port is **ephemeral — never hardcode it**) |
| Service registration | `~/.config/opencode/service.json` — contains the local service **password**. Treat as a credential file; do not print, copy, or commit it |
| Storage | `~/.local/share/opencode/`: `opencode.db` (SQLite: sessions/state), `log/`, `repos/`, `shell/`, `snapshot/`, `tool-output/` |
| Config | `~/.config/opencode/opencode.jsonc` (currently: only the `rea` MCP server), `cli.json` (CLI-only prefs), `service.json` (registration + password) |
| Auth configured | **OpenCode Console credential, Personal plan** (`opencode auth list`). No third-party provider keys (OpenRouter/Gemini/Groq/…) are configured inside OpenCode today |
| Providers | One: `opencode` ("Personal / OpenCode" console gateway). Models are served via `https://opencode.ai/inference/...` base URLs recorded per model — the gateway relays to real providers, so **no user keys are needed for these models** |
| Models | **43 models** (`GET /api/model`), e.g. `gemini-4-carbon` (default), `claude-sonnet-5-5`, `deepseek-v4.1-flash-free`, `glm-5.3-flash-free`, `beam-free`, `flint-40b-free` — several are explicitly **free** gateway models |
| Model metadata | Per model: `type`, `family`, `name`, `capabilities` (tools, input media incl. image/pdf, output, temperature), `variants` (e.g. thinking low/medium/high), `cost` (USD per Mtok), `limit` (context 1,048,576 / output 65,536), `status`, `enabled` |
| Agents | Built-ins: `build`, `plan` (primary); `general`, `explore` (subagents); hidden maintenance agents (`compaction`, `title`, `summary`). No custom agents defined yet |
| MCP | One local server configured (`rea`) |

Key architectural consequences for us:

- **Credentials never need to leave OpenCode.** The app authenticates to the *local
  service*, and the service relays model traffic using whatever auth the user has
  configured inside OpenCode. The app sees only metadata (provider/model ids, usage
  numbers, connection state) — never key material.
- **The model catalog is dynamic.** Models come from the models.dev catalog plus the
  user's configured providers; change events are broadcast on the event stream.

## 2. Best integration point

**Official TypeScript client + local service API from the Electron main process.**

| Option (from the brief) | Verdict |
|---|---|
| A. Direct local API / SDK | ✅ **Chosen.** HTTP API on the local service via `@opencode/client` (generated from the same OpenAPI contract). The in-process "SDK" mode (hosting OpenCode inside our app, no HTTP listener) exists but is unnecessary here — the service model is lighter and shared with the user's other OpenCode clients |
| B. Lightweight server endpoint | ✅ The background service **is** it. Two inference routes (§4) |
| C. CLI with structured streaming | Fallback only. `opencode run` prints agent text but no token-level streaming contract; the server API supersedes it. `opencode acp` (Agent Client Protocol) exists but drives agents, not raw chat |
| D. Provider abstraction exposed by OpenCode | ✅ For **discovery**: `GET /api/provider` + `GET /api/model` + change events. Not a raw-completion proxy |
| E. Direct provider calls using user-configured auth | ❌ Rejected — would require reading OpenCode's credential store. Against the security model and unnecessary |

Packages (registry-verified 2026-11-13): `@opencode/client@2.2.7` — current V2 client.
**Do not use** `@opencode-ai/sdk@1.19.5` — that is the deprecated V1 SDK.

The client's Node-only service subpath handles the entire lifecycle:

```ts
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";

const endpoint = await Service.ensure();                 // discover healthy service, start one if needed
const client = OpenCode.make({
  baseUrl: endpoint.url,
  headers: Service.headers(endpoint),                    // builds local auth headers (reads registration file)
});
const info = await client.server.info();                 // GET /api/info → { version, ... }
```

`Service.ensure()` accepts `{ file, version, command, onStart }` — we will pass a
compatibility predicate (`(v) => v.startsWith("2.")`) and let it use the default
`opencode serve --service` command. `Service.stop()` stops only the instance it manages.

## 3. Discovered interfaces (all verified against the running v2.2.6 server)

Server API: **139 paths** in the OpenAPI 3.1 doc served at `/openapi.json` (fetched
from the installed server). List/get endpoints return an envelope `{ location, data }`.

### Discovery / metadata
| Endpoint | Returns |
|---|---|
| `GET /api/info` | `{ version, pid, urls, capabilities }` — version gate + liveness |
| `GET /api/provider` | provider map: id → `{ name, integrationID, activation, package, settings, headers }` (models listed separately) |
| `GET /api/model` | flat list of all models with full metadata (capabilities, variants, cost, limits, enabled) |
| `GET /api/model/default` | current default model object |
| `GET /api/agent` | agent list (`id`, `mode`) |
| `GET /api/config` | effective location config |
| `GET /api/experimental/usage/limits` | free-tier/usage budget + meter info |

### Chat / inference
| Endpoint | Shape |
|---|---|
| `POST /api/session` | body `{ id?, parentID?, title?, agent?, model?, location?, metadata?, permissions? }` — create a session bound to a specific **agent** and **model** |
| `POST /api/session/{id}/prompt` | body `{ text (required), files?, agents?, skills?, metadata?, delivery?, resume? }` → JSON response; **streaming arrives on the event stream** |
| `POST /api/session/{id}/model` · `/agent` | switch model/agent mid-session |
| `POST /api/session/{id}/interrupt` | stop the current turn |
| `GET /api/session/{id}/message` | full message history (resync after stream drop) |
| `POST /api/session/{id}/revert/stage|commit` · `DELETE …/revert` | rewind support |
| `GET /api/experimental/session/{id}/export` | export a session (our-side history backup) |
| **`POST /api/experimental/generate/text`** | body `{ prompt (required), model? (Model.Ref) }` → `{ data: { text } }`. **One-shot, sessionless generation — no agent loop, no session, no tools** |

### Streaming / events
| Endpoint | Shape |
|---|---|
| `GET /api/event` | `text/event-stream`. Typed V2 events including `session.text.delta`, `session.text.started/ended`, `session.step.first-token/ended/failed`, `session.usage.recorded`, `provider.updated`, `model.updated`, `credential.updated`, `models-dev.refreshed`, `config.updated`, `installation.update-available` |

### Auth / connection (app ⇄ service, and provider connections inside OpenCode)
| Endpoint | Shape |
|---|---|
| `POST /api/pair` → `{ code, expires_in }`; `GET /auth/connect/{code}` | official **pairing** flow for connecting an external app/browser with one-time codes |
| `GET /api/credential` | credential metadata list (connection state; **we will not read or surface values**) |
| `GET /api/integration` · `POST /api/integration/{id}/connect/oauth|key|command` | official provider-connection flows the app can drive so the user adds providers *inside OpenCode* without the app ever touching keys |

### CLI commands (installed build)
`opencode serve [--hostname --port --cors --service --stdio]`, `service status|restart`,
`api <METHOD> <path>`, `models`, `auth list|login`, `pair`, `acp`, `run`, `session`,
`mcp`, `plugin`, `stats`, `mini`. The `opencode api` CLI uses the same discovery/auth
as the TUI — useful for scripted verification from our test harness.

## 4. The two inference paths (what can and cannot be bypassed)

**Path 1 — one-shot generation (lowest overhead, sessionless):**
`POST /api/experimental/generate/text` with `{ prompt, model }`. No session, no agent
loop, no tool machinery. Returns the complete text. **Caveat: the `experimental/`
group is explicitly labeled experimental** in the API docs — treat as
feature-detectable (check `/openapi.json` for the path) and never the sole path.

**Path 2 — session chat (streaming, our main chat path):**
create session with `agent` + `model` → `prompt` → consume `session.text.delta` on
`GET /api/event`. This path **always runs OpenCode's session runner** — that part
cannot be bypassed (it is the product). But everything coding-specific about it
**can be neutralized by configuration**, using a dedicated chat agent:

```jsonc
// shipped in OUR OWN project directory (location), not in the user's global config:
{
  "$schema": "https://opencode.ai/config.json",
  "default_agent": "chat",
  "agents": {
    "chat": {
      "description": "Plain chat backend for the OpenClaude Desktop app",
      "mode": "primary",
      "system": "You are the assistant inside the OpenClaude Desktop app. Answer the user directly.",
      "permissions": [
        { "action": "*", "resource": "*", "effect": "deny" }   // no shell, no edits, no subagents, no webfetch
      ],
      "steps": 2
    }
  }
}
```

With deny-all permissions the agent **cannot execute any tool even if the model asks
it to** (defense-in-depth for rendering model output in our UI), and `system`
replaces the coding base prompt. V2 config notes: do **not** use legacy V1 agent
fields (`tools`, `disable`, `maxSteps`, top-level `temperature`) — permissions +
`steps` are the V2 mechanism; per-agent request body overlays are preserved but not
yet sent by the V2 session runner.

**Bypass summary:** tool orchestration ✅ bypassable (deny-all agent); coding system
prompt ✅ replaceable (custom `system`); the session/agent runner ❌ inherent for any
streaming, multi-turn, or session-scoped feature; token streaming ✅ via `session.text.delta`.
One-shot calls bypass *all* agent machinery but are non-streaming and experimental.

## 5. Recommended architecture

```
+--------------------------------+   spawn/adopt (Service.ensure)  +--------------------------------+
|  OpenClaude Desktop (our app)  | ------------------------------> |  OpenCode background service   |
|  Electron MAIN process only    |   @opencode/client (local)      |  (opencode serve --service,    |
|                                | <------------------------------ |   127.0.0.1 : ephemeral port)  |
|  - model selector (dynamic)    |   HTTP JSON + SSE /api/event    |                                |
|  - composer / transcript       |                                 |  - sessions (opencode.db)      |
|  - usage meters                |                                 |  - credentials (sealed inside) |
|  - fallback chain logic (N9)   |                                 |  - models.dev catalog          |
+---------------+----------------+                                 |  - provider relay              |
                |   renderer talks only to main (IPC, §1 harness)   +---------------+----------------+
                v                                                                   v
   JSON-RPC harness contract (SPEC §1)                        model providers (console gateway
   unchanged — OpenCode backend is just                       and/or any providers the user
   another N1 transport behind it                             connects inside OpenCode; keys
                                                              never cross into our app)
```

- The renderer never sees the OpenCode URL, port, or credentials — all traffic is
  brokered by the main process through the existing harness JSON-RPC seam.
- OpenCode backend = **one more provider source** alongside direct free-key adapters;
  the universal registry (N1) merges both, and N7 presets mark which models are free.

## 6. Dynamic model discovery flow

```
App starts
  → detect opencode binary (PATH / npm shim) — if absent, OpenCode section hidden, app still works
  → Service.ensure() (discover healthy service; else start; version predicate ^2.x)
  → GET /api/info → version gate
  → GET /api/provider + GET /api/model + GET /api/model/default + GET /api/agent
  → project into universal registry: provider/model ids, display names,
    capabilities (tools, media input, temperature), variants, context limit,
    cost, enabled — feed the model selector (N1/N6/N11)
  → subscribe GET /api/event filtered to provider.updated, model.updated,
    credential.updated, models-dev.refreshed, config.updated
  → on any of those: re-fetch and re-merge (selector always reflects OpenCode)
```

No hardcoded model list anywhere; the catalog is re-derived from the live API.

## 7. Chat/streaming flow

```
User selects model (providerID/modelID[, variant]) in our UI
  → renderer sends harness JSON-RPC "chat.send" (SPEC §1 contract)
  → main process: ensure OpenCode session exists for this conversation
      POST /api/session { agent: "chat", model: {providerID, model, variant?},
                          title: "<app-conversation-id>", location: <our app-data dir> }
      (title convention lets our sessions be identified/cleaned among the user's own)
  → POST /api/session/{id}/prompt { text: <user message> }
  → main subscribes GET /api/event, forwards matching session.text.delta /
    session.text.ended / session.step.failed / session.usage.recorded
  → renderer renders deltas into the transcript (same streaming row UI as every core)
  → abort button → POST /api/session/{id}/interrupt
  → rate-limit/error events → N10 retry mapping → N9 fallback chain
```

Auxiliary single-shot completions (side questions, quick rewrites) may use
`POST /api/experimental/generate/text` with graceful degradation to a session.

## 8. Security model

1. **Secrets stay inside OpenCode.** The app never reads auth storage, never calls
   value-bearing credential endpoints, never imports key material. (Note: the local
   service password lives in `~/.config/opencode/service.json` — a credential file we
   treat like a key and never print/commit; `Service.headers()` consumes it locally.)
2. **Loopback only.** Service binds `127.0.0.1` with an ephemeral port discovered at
   runtime; the password gates API access. Renderer is never given the URL.
3. **Pairing for external surfaces** (browser/remote): `POST /api/pair` one-time codes —
   no long-lived secrets shared.
4. **Permission net remains.** The chat agent denies all tool actions, so even a
   prompt-injected model response cannot cause file edits or shell commands through
   OpenCode while rendered in our UI.
5. **Untrusted-content rule.** Model output arriving via OpenCode is data, rendered
   as text; our app's own approval/permission rules are unchanged.

## 9. Fallback strategy

| Failure | Behavior |
|---|---|
| OpenCode not installed | Hide the OpenCode backend section; direct free-key adapters keep the app fully usable; optional "install OpenCode" hint |
| Installed but unsupported version | `GET /api/info` + `Service.ensure({ version: v => v.startsWith("2.") })`; show "update OpenCode" guidance; feature-detect experimental routes via `/openapi.json` |
| Service unhealthy / crashed | `Service.ensure()` re-adopt or restart; persistent failure → visible backend-status row, turn fails cleanly |
| No providers/models configured | Empty model section + onboarding: guide user to `opencode auth login` (or drive `POST /api/integration/{id}/connect/...` flows in-app) |
| Model removed/renamed mid-session | Catalog refresh on events; if a session references a dead model, error mapped to "model unavailable — pick another" (N10) |
| Network/API failures on model calls | N10 retry mapping + N9 fallback chain (OpenCode models can be chain members alongside direct-key models) |
| SSE stream drop | Events are live-only without replay: resubscribe + resync from `GET /api/session/{id}/message`; buffer deltas before slow work |
| Free-tier exhaustion | `GET /api/experimental/usage/limits` + `session.usage.recorded` events surface meters before hard failures |

## 10. Step-by-step implementation plan (maps onto SPEC Part 1)

1. **PoC (on approval — consumes one tiny free-model message):** `poc/opencode-poc.mjs`
   using `@opencode/client`: `Service.ensure()` → list providers/models → create
   `chat`-agent session pinned to a free model → prompt → print deltas → interrupt →
   one `generate/text` call → cleanup. Confirms end-to-end reality before app work.
2. **Universal registry + transport (N1):** add transport `opencode-backend` to
   `harness/packages/universal-core/`: adopt-or-start service, discovery projection
   (providers/models → registry rows), JSON-RPC bridge per SPEC §1.
3. **Chat agent config in our app-data location** (§4 config) + session lifecycle
   (create/prompt/stream/abort/resync) behind the §1 contract.
4. **Model selector UX:** dynamic list, capability-driven degradation (N6), default
   model, variant picker (thinking levels as "effort" menu).
5. **Usage metering (N11/N12):** map `usage/limits` + `session.usage.recorded` into the
   existing meters; mark free gateway models in the registry (N7).
6. **Fallback chains (N9) + retry mapping (N10)** include OpenCode models.
7. **Conformance tests:** reuse the no-network fake-model loopback rig — a scripted
   fake OpenCode service (same OpenAPI shapes) proving discovery, streaming, abort,
   resync, version gate, and fallback behavior (new N13 series in SPEC on approval).
8. **Legacy migration:** the repo's existing V1-era "OpenCode core" bridge becomes a
   thin projection of this transport (Difference.md §3.1) instead of a separate path.

## 11. Limitations and compromises

- `experimental/` routes (generate/text, usage limits, export) may change between
  minor versions; feature-detect and keep the session path primary.
- The session runner always runs the (restricted) agent loop — slight overhead and
  instruction assembly remain; acceptable, and the deny-all agent makes it safe.

---

## 12. PoC results (executed 2026-11-13)

Artifacts: `poc/opencode/` (`poc.mjs` full run, `poc-lifecycle.mjs` no-inference pass,
`probe-free.mjs` quota probe, `opencode.jsonc` isolated chat-agent config, results
JSONs). Isolation invariants held in every run: user's `~/.config/opencode/` and
`~/.local/state/opencode/service.json` hash-verified unchanged; only
`openclaude-poc-*` sessions created and deleted; user's own service (pid 32408, port
28894) kept running untouched throughout.

### 12.1 Validated

| Item | Result |
|---|---|
| Installed version | v2.2.6 (service API + `@opencode/client@2.2.7`) |
| Private app-owned service | `Service.ensure({command:[EXE,"serve","--service","--port",<free>], env:{XDG_STATE_HOME:<app-dir>/xdg-state}, file:<app-dir>/xdg-state/opencode/service.json})` — starts, healthy, stops cleanly; registration isolated from the user's (`xdg-state/` removed after stop) |
| Fixed managed port | `serve --service` defaults to **28894** (collides with the user's service); explicit `--port N` in the spawn command works; official knob is `opencode service set port <port>` |
| Windows spawn | plain `spawn("opencode")` fails; use the real exe `%APPDATA%\npm\node_modules\@opencode\cli\bin\opencode.exe` (npm shim `opencode.cmd` wraps it). Client spawns with `{...process.env, ...env}` + inherited cwd |
| Dynamic discovery | fully dynamic: 43 → **44 models** across runs, **11 free** (`*-free` ids incl. `deepseek-v4.1-flash-free`, `glm-5.3-flash-free`); a new free model (`longcat-2.5-free`) appeared between runs with zero code changes. Catalog fields: name, cost, limit, capabilities, variants, type, enabled |
| Model ref shape | `Model.Ref` = `{providerID, id}` (NOT `{providerID, model}` — client throws `InvalidRequestError: Missing key ["model"]["id"]` otherwise) |
| Session lifecycle | `session.create` (title/agent/model) → `session.prompt` (text) → `session.interrupt` → `session.remove` all accepted; steering delivery observed (`"delivery":"steer"`) when prompting a busy session |
| SSE event stream | **subscribe UNFILTERED** — `event.subscribe({types:[...]})` delivered **0 events** in v2.2.6 (filter semantics incompatible); unfiltered subscribe delivers: `session.created`, `session.deleted`, `project.updated`, `config.updated`, `mcp.status.changed`, `provider.updated`, `model.updated`, `agent.updated`, `command.updated`, `skill.updated`, `vcs.branch.updated`, `mcp.resources.changed`, `session.tool.failed`, `session.instructions.updated`. Create → `session.created`; remove → `session.deleted` |
| Usage limits endpoint | `usage.limits()` → `{workspace:{id,name,usageURL}, budgets:[]}` (org metadata; does NOT surface the gateway rate-limit state) |
| Rate limiting (live) | free gateway quota is **gateway-level, not per-model**: `ProviderRequestError` `{status:429, reason:"rate_limit", retryAfterMs:16071000}` — message "Free usage limit reached … subscribe to OpenCode Go". Confirmed with a second free model (`iceman-free`) after `deepseek-v4.1-flash-free` 429'd. `retryAfterMs` ≈ 4.4h — the integration MUST surface quota state and honor `retryAfterMs` |
| Error paths | one-shot `generate.text` throws the 429 synchronously; `session.prompt` delivers and resolves, execution failure surfaces async (no failure event observed with the filtered subscription — re-verify unfiltered after quota reset) |

### 12.2 Findings that change the recommended architecture

1. **App-owned private service is the right isolation model** (validated): cwd =
   app-data config dir, `XDG_STATE_HOME` redirected, explicit `--port`, full exe
   path on Windows. Zero mutations to the user's OpenCode (hash-verified).
2. **Event subscription must be unfiltered** (validated): server-side `types`
   filtering silently dropped everything in v2.2.6. Subscribe to everything, filter
   client-side, treat event names as version-sensitive (`session.created`,
   `session.deleted` confirmed; delta/usage/interrupt names pending live run).
3. **Project-local agent config caveat (open question):** the minimal `chat` agent
   defined in the service cwd's `opencode.jsonc` (`agents.chat`, schema-validated
   shape) was NOT discovered via `agent.list()`, and sessions created with no agent
   field show `agent: null` — project-local agents may need a different discovery
   path (e.g. `.opencode/agent/*.md` or global-config merge). Minimization fallback
   used: session-level `permissions` deny-all + prompt prefix. Re-test after quota
   reset; check the `session.created` event's agent field.
4. **Quota handling is a first-class requirement** (validated live): 429 shape,
   `retryAfterMs` (~4.4h), gateway-level pool. Surface quota state in the UI, honor
   `retryAfterMs`, never blind-retry; keep other free-key providers (Groq / Gemini /
   GitHub Models / Mistral / Cerebras / SambaNova) as fallback routes.

### 12.3 Blocked / pending (external)

- **Live text-delta streaming capture** is the one remaining unvalidated piece:
  every inference call in all runs hit the gateway-level 429 (quota pre-exhausted,
  ~4.4h window). The SSE pipeline itself is validated end-to-end (connect,
  `server.connected`, event delivery, event names) — only delta/usage/completion
  payloads await a live run.
- **Re-run when quota resets** (fully automated incl. cleanup):
  `cd poc/opencode && node poc.mjs` (~2 min; writes `poc-results.json`). If the
  gateway is still 429, the script records it and still completes cleanup.
- Harness-restart flakiness note: OpenCode session-server restarts killed several
  PoC runs mid-flight; the final pattern (detached run + guaranteed-cleanup script)
  survived. Orphan rule: kill only `opencode.exe` processes whose CommandLine
  matches `--port` (the user's own service runs plain `serve --service`).

### 12.4 Recommended integration architecture (final)

App spawns its **own private OpenCode service** (cwd = app-owned config dir with the
minimal chat-agent config; isolated `XDG_STATE_HOME`; explicit free port; real exe
path) → official client (`@opencode/client`) → **unfiltered SSE** + client-side
normalization into the app's stream contract → session-per-conversation with
`permissions` deny-all → `usage.limits` + quota/429 handling surfaced in UI →
`session.remove` teardown. The existing `harness/packages/opencode-bridge` (zero-dep
loopback HTTP + SSE) is the natural home for the adapter. The renderer never sees
credentials; `service.json` files are secrets.
- `generate/text` takes a single prompt string (not a messages array) → multi-turn
  conversation must use sessions; do not emulate history by string concatenation.
- Version coupling: client and API move together (2.2.x today); compat predicate +
  conformance suite protect us; pin tested version in CI.
- Catalog depends on the models.dev catalog and OpenCode's gateway availability;
  offline fallback = cached catalog (opencode.db) with clear "stale" marking.
- Local service is shared with the user's own TUI sessions — session-list hygiene via
  our title/metadata convention (e.g. `openclaude:<conversationId>`).
- Windows specifics: opencode is an npm shim → Electron must spawn with a PATH that
  resolves `opencode.cmd` (our app already spawns Node-based cores; same pattern).
- The 43 gateway models include paid ones; our N7 preset layer marks the free ones
  (`*-free` ids + explicit catalog flags) and the selector sorts free-first.

## 12. Proof-of-concept design (not yet built — no app changes made)

`poc/opencode-poc.mjs` (Node ≥22, deps: `@opencode/client` only):

```
1. const endpoint = await Service.ensure({ version: v => v.startsWith("2.") })
2. client.server.info()                     → assert version 2.2.x
3. client.model.list()                      → print providers + model count
4. pick first enabled model with "free" in id (fallback: default model)
5. client.session.create({ agent:"chat", model, title:"openclaude-poc" })
6. client.session.prompt({ sessionID, text: "Reply with exactly: PONG" })
7. for await (const e of client.event.subscribe({ types: ["session.text.delta",
      "session.text.ended", "session.usage.recorded"] })) … print deltas
8. one-shot: client.experimental.generate.text({ prompt:"Say OK", model })
9. cleanup: delete poc session; leave service running (it is shared)
```

Expected: PONG streamed via deltas; OK returned as `{ data: { text: "OK" } }`;
~a few hundred tokens of free-model usage. **Waiting on approval to run** (uses the
user's configured OpenCode credential for a tiny request).

## 13. Probe evidence log (2026-11-13)

| Probe | Result |
|---|---|
| `opencode --version` | v2.2.6 |
| `opencode service status` | healthy, loopback URL (port ephemeral) |
| `opencode api get /api/info` | `{version:"2.2.6", capabilities:{persistentPty:true}, …}` |
| `opencode models` | 43 models, provider `opencode` |
| `opencode auth list` | OpenCode Console — Personal — stored |
| `GET /api/provider` | 1 provider: "Personal / OpenCode" |
| `GET /api/agent` | build, plan, general, explore (+3 hidden) |
| `GET /api/model` + `/api/model/default` | full metadata incl. `limit.context=1048576`; default `gemini-4-carbon` |
| `GET /openapi.json` (installed server) | 139 paths; schemas for generate/text, session/prompt, pair verified (§3) |
| `npm view @opencode/client version` | 2.2.7 (current V2 client; V1 `@opencode-ai/sdk@1.19.5` rejected) |
| Files created | temp only: `probe.mjs`, `probe2.mjs`, saved JSON responses in `%TEMP%\opencode\` (nothing written into `~/.config/opencode` or the repo) |
| Secrets | none read, none printed (service password file intentionally untouched) |

## 14. Final live-inference validation (2026-11-13)

Scripts + evidence in `poc/opencode/`: `check-quota.mjs`, `inspect-route.mjs`, `debug-route.mjs`, `probe-variant.mjs`, `probe-session-path.mjs`, `probe-private-glm.mjs`, `sse-shape.mjs`, `sample-attribution.mjs`, `sanitize-evidence.mjs`, `run-detached.mjs` (breakaway launcher: survives harness restarts), and hardening of `poc.mjs` (v4). Evidence JSONs: `route-inspect.json`, `quota-check.json`, `variant-check.json`, `variant-session-check.json`, `private-glm-check.json`, `sse-shape.json`, `poc-results.json` (delta text redacted from samples of non-PoC sessions).

### 14.1 Why the interactive session generates while API probes got 429

The active session records route `{providerID: "opencode", id: "glm-5.3-flash-free", variant: "max"}` on the **session path** (`session.create` → `session.prompt`), served by the user's authenticated service. Findings, in causal order:

1. **The free-quota gate is account-wide and per-request-class, not per-model.** `generate.text` (stateless one-shot) 429'd for all 11 free models and both tested variants (`low`/`max`) with one shared `retryAfterMs` countdown (16.07M → 63.54M → 61.56M ms across the day; consistent with a daily window that gets re-exhausted — partly by this working conversation itself).
2. **The session path had a separate, depleting allowance**: at 06:37 UTC a minimal isolated session probe (glm, variant `max`, one tiny prompt, deny-all permissions, session removed after) recorded a real assistant message — `tokens {input: 17375, output: 3, reasoning: 11}, cost: 0` — while the one-shot endpoint was already 429 at the same moment. By ~07:30 UTC the session path was also returning `provider.free-limit` 429 for the PoC's prompts (the account's day quota fully re-exhausted; the interactive conversation's own traffic contributes).
3. **Variant placement is inline in the model ref**: `{providerID, id, variant}` is schema-accepted by both `session.create` and `generate.text`; it is the same shape the service itself records on sessions and echoes in `session.created` events. Catalog variants for glm: `low, high, max`.

### 14.2 Private-service credential gap (integration-critical)

A client-spawned private service (`Service.ensure` with isolated `XDG_STATE_HOME`) **cannot use the account's free-model quota**: three independent runs (deepseek/max, glm/max — same session path, same model as the working interactive route) all failed with `provider.free-limit` / `FreeUsageLimitError` (429). The machine has no `auth.json` at any standard OpenCode path, so the gateway credential context lives inside the user's running service state (likely `opencode.db` / service-local state); a bare spawned service runs effectively anonymous and lands in a different (exhausted) pool. Corollary for the harness: to use free-model inference, OpenClaude Desktop must either **adopt the user's already-authenticated service** (the PoC's shared mode) or **provision its own credential** (env key / `opencode auth login`) inside its private service's state. Also observed: the private service resolves its `location` to the user's home directory, not the spawn cwd, and skips the project-local `opencode.jsonc` (agents list = built-ins only, `chat` absent).

### 14.3 Event contract (live-validated)

Unfiltered SSE works on **both** service modes (an earlier "shared service is mute" conclusion was a sampling artifact — a 12 s window between turns). `client.event.subscribe()` yields **raw `V2Event` objects** (no wrapper): payload on the event itself — `data.sessionID`, `data.delta` (SDK types: `EventSubscribeOutput = V2Event`). Live samples captured 23 event types; normalization map verified:

| Contract role | v2.2.6 event(s) | Verified live |
|---|---|---|
| stream-start | `session.created`, `session.execution.started` | ✓ |
| text-delta | `session.text.delta` | ✓ (shape: `data.{sessionID, assistantMessageID, ordinal, delta}`) |
| thinking-delta | `session.reasoning.delta` | ✓ |
| usage | `session.usage.updated` (**not** `session.usage.recorded`) | ✓ (`data.{sessionID, cost, tokens}`) |
| stream-complete | `session.text.ended`, `session.execution.succeeded` | ✓ |
| stream-error | `session.step.failed`, `session.execution.failed` | ✓ (`data.error.{type,message,status}`) |
| stream-cancelled | `session.execution.interrupted` | ✗ not yet observed live |

`session.created.data` carries the full session record (slug, title, permissions, model ref, projectID). `session.prompt` returns immediately (~25–35 ms) with the **user** message record (delivery `steer`); assistant output arrives only via SSE + later `message.list`.

**Privacy-relevant service behavior**: the shared service broadcasts **all sessions' events** (every project, including other running conversations) to any client that holds the service password — delta *text* included. The PoC's unfiltered subscriber received other concurrent sessions' deltas. Any harness built on this must filter client-side by sessionID, and this is worth knowing as a property of the user's local service.

### 14.4 PoC matrix after the final runs

| Capability | Status |
|---|---|
| Private service spawn/version/isolation/cleanup | ✓ (stop + state removal verified each run) |
| Dynamic discovery (1 provider, 44 models, 11 free, agents) | ✓ |
| Hint-respecting model choice + inline variant wiring | ✓ (hint verified against live catalog each run) |
| Session lifecycle incl. deny-all `permissions` at create | ✓ (accepted; sessions deleted after) |
| SSE event capture + contract verification | ✓ (23 types; samples in `poc-results.json`) |
| Live streaming deltas on the PoC's own prompts | ✗ blocked by account free quota (session path closed at run time; minimal validation of the route itself succeeded earlier, §14.1) |
| Cancellation/concurrency isolation | partial — B failed on quota before interrupt could be exercised; recorded honestly (`interrupted: false`) |
| One-shot `generate.text` statelessness | ✗ endpoint 429 (documented finding) |
| User safety (registration files hash-unchanged, user service healthy) | ✓ after every run |

Readiness note: a freshly spawned private service answers session APIs immediately but 503s plugin-scoped catalog calls (`provider/model/agent.list`) with `Location plugins did not finish activating` until location plugins activate — `poc.mjs` retries bounded (20 s).

## 15. Attached-service client MCP (verified 2026-11-28, service v2.3.2)

When the app attaches to the user's running service (the free-quota path), per-session plugins are not loaded, so the app's own MCP tools must be hosted by the client over OpenCode's experimental client-mcp WebSocket.

- Endpoint: `GET /api/experimental/client-mcp?name=<server>&location[directory]=<folder>`; one JSON-RPC message per text frame; tools stay available while the socket is open.
- **Folder scoping key is `location[directory]`** (deepObject). `?directory=…` is accepted but scopes the connection to the service's default location, so sessions in the chosen workspace never see the tools. Verified from the TUI's own client-mcp host strings and live: after the fix, a fresh session's model found `tools.code_desktop.navigate` and used it.
- Auth: Basic auth in the URL userinfo (the global `WebSocket` in Electron 44 / Node 24 cannot set headers); the service accepts it. A wrong/missing credential returns 401; a malformed query returns 400.
- Host relay: spawn the app's stdio MCP server (`agent-tools-server.mjs`), forward its stdout lines as frames and service frames to its stdin; inject `__code_desktop_session` so tools target the running root thread. The service logs `mcp client attached server=code_desktop tools=84`.
- Overlay: set `tools.browser: false` so OpenCode's own `browser.*` namespace (which expects OpenCode's desktop client and reports `[browser.disconnected]`) is not offered; the native browser is the app's Preview pane, driven by `code_desktop` `navigate`/`snapshot`/`read_page`/`screenshot`.
- Failure isolation: if the socket or app server fails, session open/create still succeeds; the host retries with backoff and logs to `bridge.log`.
- Live turn: model searched its catalog → called `tools.code_desktop.navigate` through Code Mode `execute` → app raised the real site-permission prompt → approval → Preview pane loaded `https://example.com` ("Example Domain").

