# NOTICE

This repository (Agentic Studio, formerly OpenClaude Desktop) is an independent client. It drives the
OpenCode agent through its published HTTP interface; it does not copy or
redistribute OpenCode source code.

## OpenCode

- Package: `@opencode/cli` 2.2.6 (installed globally as `opencode`), license
  [MIT](https://spdx.org/licenses/MIT.html). The installed package declares no
  author field and ships no bundled LICENSE file; the authoritative license is
  the one published with its source repository.
- Source: https://github.com/anomalyco/opencode (`repository` field of the
  installed `package.json`).
- What this repository uses: the agent's runtime behavior only — the `serve`
  HTTP API (1.x and 2.x generations, measured on 2.2.6 in `poc/opencode/`),
  its SSE event vocabulary, its service registration (`service.json`) and its
  public npm package as an optional core backend.
- Where it appears: `new-2.42304.0/harness/packages/opencode-bridge/` (the
  adapter), `poc/opencode/` (measurement probes and the `@opencode/protocol`
  and `@opencode/schema` type packages, used read-only under their own MIT
  terms), and the OpenCode core the user installs themselves
  (`npm i -g @opencode/cli`). Nothing from OpenCode is committed into this
  repository's source trees.
