# Desktop main process

This folder is being migrated toward explicit Electron boundaries:

- `main/` — application startup and lifecycle orchestration
- `services/` — native and filesystem services
- `ipc/` — typed renderer/main message handlers
- `windows/` — BrowserWindow creation and window state
- `preload/` — isolated renderer bridge code

Existing root-level Electron modules remain supported during the incremental migration. New code should use the appropriate boundary folder.
