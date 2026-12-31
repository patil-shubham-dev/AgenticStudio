# Contributing to Agentic Studio

Agentic Studio combines an Electron main process, a React renderer, generated UI modules, and a separate runtime harness. Read [docs/architecture/overview.md](docs/architecture/overview.md) before changing a cross-process feature.

## Change ownership

- Renderer behavior: `apps/desktop/src/`
- Native, window, and IPC behavior: `apps/desktop/electron/`
- Generated UI changes: the matching extractor or preparation script in `apps/desktop/scripts/`
- Provider/runtime behavior: `runtime/harness/`
- Packaging: `apps/desktop/scripts/package*.mjs` and `win*.mjs`
- Documentation: `docs/`

## Validation

```powershell
cd apps/desktop
npm test
npm run build
```

Avoid unrelated cleanup in the same change. Generated files, platform binaries, and historical reports have different ownership and should be changed separately.
