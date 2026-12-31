# Agentic Studio architecture

```text
Electron main process (apps/desktop/electron)
        │ IPC, windows, native services, filesystem
        ▼
React renderer (apps/desktop/src)
        │ features, state, styles, animations, generated UI
        ▼
Runtime harness (runtime/harness)
        │ provider and tool processes
        ▼
External models and local tools
```

## Folder ownership

- `apps/desktop/electron/`: main-process and native integration code.
- `apps/desktop/src/`: renderer code and manually maintained UI adapters.
- `apps/desktop/src/generated/`: generated UI modules; change their extractor instead of editing them directly.
- `apps/desktop/scripts/`: extraction, build, validation, packaging, and UI-test scripts.
- `runtime/harness/`: provider/runtime code and its dependency graph.
- `releases/`: generated artifacts only.
- `docs/`: maintained project documentation.

## New renderer code

New manually written renderer code should move toward feature boundaries:

```text
app/src/
├─ features/       # feature-owned views and adapters
├─ components/     # reusable visual primitives
├─ animations/     # animation controllers and motion policy
├─ services/       # renderer-side service clients
├─ state/          # stores and transitions
├─ styles/         # shared tokens and global styles
├─ utils/          # pure helpers
└─ generated/      # generated code; kept separate
```

This is an incremental destination. Existing modules should be moved only when their imports, extractors, tests, and packaging rules can be updated together.
