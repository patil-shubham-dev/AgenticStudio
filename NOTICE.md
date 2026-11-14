# NOTICE

AgenticOS is an independent desktop client that recreates the Claude Desktop Code
interface and drives the AI models the user chooses. It is not affiliated with,
endorsed by, or sponsored by Anthropic. "Claude" is a trademark of Anthropic, used
only to describe the interface this project recreates.

## Upstream lineage

This repository's source tree derives from the MIT-licensed **OpenClaude Desktop**
project. The original MIT license and copyright notice are preserved verbatim in
[`LICENSE`](LICENSE) and apply to the portions of this work that originate there.
AgenticOS is a continuation that generalizes the harness and re-brands the product;
authorship of the original work is not claimed or altered.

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

## Third-party components

Bundled third-party code and assets retain their own licenses and notices. The
highlight.js grammar notices under
`new-2.42304.0/app/public/third-party/highlight/` and the license files shipped
inside `new-2.42304.0/harness/vendor-packages/` are not modified here.
