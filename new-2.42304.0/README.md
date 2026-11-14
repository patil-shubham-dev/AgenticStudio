<div align="center">

# AgenticOS — source tree

### New UI (recreated from Claude Desktop 2.42304.0)

**English** · [简体中文](README.zh-CN.md) · [Project README](../README.md)

[![MIT License](https://img.shields.io/badge/license-MIT-2EA44F)](../LICENSE)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/session-dark-en.png">
  <img src="docs/images/session-en.png" alt="AgenticOS" width="100%">
</picture>

</div>

<br>

This folder is the complete source tree for AgenticOS. It contains two halves:

- **`app/`** — the Electron + React desktop application. The UI components in
  `app/src/generated/` are sliced out of the official Claude Desktop 2.42304.0
  build by the generators in `app/scripts/extract-*.mjs` and driven by a thin host
  layer in `app/electron/`.
- **`harness/`** — the provider-agnostic engine. Each provider is an adapter
  package; the app talks to a stable bridge protocol and never to a vendor SDK
  directly.

For the product overview, architecture, roadmap, and license, see the
[root README](../README.md).

## Requirements

- Node.js 22.19 or newer
- Windows 10/11 x64 or macOS on Apple Silicon
- An API key for a provider, or a local OpenAI-compatible server (Ollama / LM Studio)

## Install and run

```bash
cd harness && npm ci
cd ../app && npm ci
npm run dev          # development
npm run build        # renderer build
npm start            # Electron against the build
npm test             # app suite
```

Harness tests: `cd harness && npm test`.

> `npm run build` runs `prepare:ui`, which needs the `reference/` assets (fonts,
> icons) used to slice the interface. They are intentionally not committed. See
> `docs/windows.md` and `../AUDIT.md`.

## Package

- macOS: `npm run package` (Apple Silicon; writes to `../releases/`).
- Windows: `npm run package:win`.

Packaging requires the `reference/` assets and is a release action — do not run it
silently.

## Configuration and data

- Configure providers in **Settings › Models**.
- Provider keys are stored with Electron `safeStorage`; definitions live in
  `providers.json` and never contain keys.
- User data stays local (`%APPDATA%\AgenticOS\` on Windows,
  `~/Library/Application Support/AgenticOS/` on macOS).

## License and attribution

[MIT](../LICENSE). AgenticOS is not affiliated with or endorsed by Anthropic.
"Claude" is a trademark of Anthropic, used only to describe the recreated
interface. Third-party notices are in [`../NOTICE.md`](../NOTICE.md).
