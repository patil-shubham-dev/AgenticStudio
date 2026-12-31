# Shared packages

Reusable code belongs here when it is consumed by more than one application boundary.

- `shared/` — platform-neutral types and pure helpers
- `ui/` — reusable renderer primitives
- `animation-system/` — shared motion policy and animation helpers
- `protocol/` — IPC and runtime message contracts
- `config/` — shared build and environment configuration

Keep feature-specific code inside `apps/desktop` until a second consumer exists.
