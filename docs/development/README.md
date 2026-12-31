# Development workflow

The application lives under `apps/desktop` and the runtime harness under `runtime/harness`.

```powershell
cd apps/desktop
npm install
npm test
npm run build
```

For a Windows release:

```powershell
npm run package:win
npm run test:install:win
```

## Change rules

- Keep Electron-only logic under `app/electron/`.
- Keep renderer-only logic under `app/src/`.
- Do not hand-edit `app/src/generated/`.
- Keep extraction and packaging paths stable unless their callers are updated in the same change.
- Keep generated release artifacts out of source changes.
- Run tests and a production build after moving a feature.
