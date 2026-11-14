# features.md — our own engine and our own window, on free keys

The goal: a desktop app where **the window is ours** (not Claude's app, not a browser
tab) and **the engine is ours** (a universal harness that can drive any model
available), running on the user's **free-tier API keys**. This repository (derived
from the MIT-licensed OpenClaude Desktop project) is the starting point — we modify
it rather than rebuild from scratch.

## Product in one paragraph

One native window with the Claude Desktop Code workflow (composer, transcript, tool
rows, diffs, panes, settings) backed by an engine that treats **every model as a
pluggable core**. Provider logic lives behind adapters; the app never knows which
provider it is talking to. The default path must work with zero cost: free-tier keys
or a local model.

## The window (our own shell)

- Electron window owned by our app: own process, own titlebar, own tray, own menus,
  own auto-update story. No dependency on the official Claude app being installed.
- Full feature surface carried from the Claude Desktop Code UI (see SPEC.md):
  sidebar + session rail, composer with model/effort menus, transcript with working
  line/tool rows/diffs, task list and next-step box, terminal/preview/files/changes
  panes, side chats, popouts, permission/approval cards, settings.
- Windows-first: the original targets macOS/Apple Silicon; we maintain a
  `win32-x64` build (one already exists in this repo) and treat Windows paths,
  titlebar, and shortcuts as first-class.
- Local-only data: settings and history on the user's machine; nothing relayed
  through a server we run.

## The engine (universal harness)

1. **Provider adapters.** One interface, many adapters:
   - OpenAI-compatible HTTP (covers most providers and self-hosted gateways)
   - Anthropic Messages protocol (for Claude-family models via key)
   - Gemini native protocol (free tier)
   - Local engines (Ollama / LM Studio) — no key, zero cost (shipped as
     first-class keyless presets in P2)
   A provider = metadata (name, models, context window, image input, tool-call
   style, rate limits) + auth + endpoint. Adding one must not require app changes.
2. **Capability detection.** Per model: context window, image input, reasoning/
   effort control, tool calling, prompt caching. Features degrade gracefully —
   the UI hides what the model can't do instead of erroring.
3. **Key management.** Keys stored in OS credential storage (or a gitignored local
   config); redacted everywhere in logs and UI; never synced.
4. **Session engine.** Streaming turns, tool execution loop, queued messages,
   subagents, compaction, rewind/branching, side questions — independent of the
   provider so any model gets the same UX.
5. **Permissions and approvals.** The same approval cards, permission modes, and
   tool gating for every core; sandbox rules enforced in the harness, not the app.
6. **Usage and rate-limit metering.** Track tokens/credits per provider and key;
   free-tier limits visible before they are hit.
7. **Fallback routing.** A session can name a model *chain* (e.g. primary free
   model → alternate free model → local) so rate-limit errors degrade instead of
   failing a turn.
8. **Workflows and tasks.** Dynamic multi-phase workflows and background tasks run
   against whichever core(s) the user selected, with the same status UI.

## Free keys (confirmed by the user 2026-11-13)

Adapters listed in priority order; the registry shows only providers with a
configured key:

| Provider | Access | Notes |
|---|---|---|
| OpenCode backend (local install) | No app-side key | **v2.2.6 service**; 43 gateway models incl. free ones (`*-free`); keys stay inside OpenCode — see `OpenCode-Integration.md` |
| Ollama / LM Studio (local) | No key | **Shipped (P2)**: first-class keyless presets (`127.0.0.1:11434` / `:1234`), models via Fetch models |
| Google Gemini API | Free tier | OpenAI-compatible preset (native protocol adapter still planned); good tool calling |
| Groq | Free tier | **Shipped (P2)** OpenAI-compatible preset; fast; rate-limited |
| OpenRouter | Free tier on many models | **Shipped**: OpenAI-compatible preset; one key, many models; `:free` ids noted |
| GitHub Models | **Retired 2026-07-30** | Not added — the service was retired (docs.github.com/en/github-models) |
| Mistral La Plateforme | Free tier | **Shipped (P2)** OpenAI-compatible preset |
| Cerebras / SambaNova | Free tiers | Cerebras **shipped (P2)**; SambaNova not yet a preset |
| DeepSeek | Pay per use (cheap) | Built-in harness already supports it |

> Exact free-tier terms change; verify each provider's current free tier before
> wiring it as a default. No key for any provider must ever be committed.

## Non-goals

- No Claude account, no official app, no Anthropic subscription required.
- No cloud service of our own; no telemetry, no license server.
- Not a pixel-perfect clone of Claude branding — same workflow, our identity.
- No paid-key-only defaults.

## Decisions (answered 2026-11-13 — see `Difference.md` §5)

1. Free keys held: OpenRouter, Gemini, Groq, Mistral, Cerebras/SambaNova
   (GitHub Models was retired on 2026-07-30, so its free tier is no longer a
   target) — plus the **OpenCode v2.2.6 backend** as a zero-key provider source
   (`OpenCode-Integration.md`).
2. Local models: Ollama/LM Studio shipped (P2) as keyless presets via the OpenAI-compatible path.
3. Branding: **AgenticOS**. Upstream authorship and the original MIT license are
   preserved in `LICENSE`/`NOTICE.md`; internal runtime identifiers are kept where
   renaming would break on-disk data paths.
