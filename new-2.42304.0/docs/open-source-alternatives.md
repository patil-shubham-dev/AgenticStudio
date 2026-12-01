# Open-source replacement plan

This project keeps the existing Claude-like renderer and replaces only backend
boundaries. The alternatives below are compatible building blocks, not claims
that they are Anthropic's proprietary services.

| capability | selected alternative | integration shape | current state |
|---|---|---|---|
| Browser extension | [Browser MCP](https://github.com/BrowserMCP/mcp) or [OpenBrowser](https://github.com/dylansantwani/openbrowser) | Browser MCP/extension becomes an optional browser backend; current browser tool names and approval UI remain | Existing local native bridge is implemented; optional external backend is not enabled by default |
| Cowork sandbox | [OpenHands](https://github.com/OpenHands/OpenHands) Docker sandbox; [OpenCowork](https://github.com/LeonGaoHaining/opencowork) is a visual reference | A Cowork provider talks to a local Agent Server or sandbox worker; current thread, approval, mount, and deliverable UI remains | Local Cowork runtime is implemented; Docker is not installed on this machine, and the signed Claude VM is intentionally not reused |
| SSH and remote files | [MCP SSH Server](https://github.com/liliangshan/mcp-server-ssh) patterns plus the built-in `ssh2` transport | Standard OpenSSH/SFTP adapter with host fingerprint approval, bounded transfer, and existing approval cards | Implemented and live-tested against an ephemeral `ssh2` server |
| Office | [Microsoft 365 MCP Server](https://github.com/lucasgfsvd/microsoft365-mcp-server) capability model | Delegated Microsoft Graph login is explicit; tools are exposed through the existing Office MCP lifecycle | Local Office MCP and PKCE flow are implemented; tenant consent is still required for live data |
| Hosted login | [Better Auth](https://github.com/better-auth/better-auth) for a small self-hosted deployment, or [Keycloak](https://github.com/keycloak/keycloak) for a full identity server | Generic OIDC/OAuth session provider behind the current account UI | Not enabled; Anthropic hosted login cannot be substituted transparently |

## Quality and visual decision

The current renderer is the visual source of truth. The open-source projects
are used for protocols, workers, sandboxing, and authentication boundaries—not
as replacement UIs. This preserves the current layout, spacing, typography,
approval cards, transcript rows, and deliverable cards.

The model itself is a separate quality decision. These replacements do not
provide Claude's model. Free or local providers can power the same interface,
but reasoning and coding quality depends on the selected provider/model.

## What needs user setup

- Browser MCP: install/load its extension and approve the local pairing code.
- OpenHands: install Docker Desktop or provide a reachable Agent Server.
- Microsoft 365: sign in and approve delegated Graph scopes.
- Better Auth/Keycloak: deploy the local or hosted identity service if a
  multi-user login is wanted.

No proprietary Claude assets or private Claude source are copied. Existing
repository assets and generated UI components remain in use.
