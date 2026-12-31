# Renderer source

New renderer code should use feature boundaries:

- `app/` — application providers and composition
- `features/` — chat, code mode, composer, thinking, and preview behavior
- `components/` — reusable visual primitives
- `animations/` — animation hosts and lifecycle controllers
- `hooks/`, `stores/`, `services/`, `models/`, `styles/`, `assets/`, `utils/`

The existing flat modules and generated directory remain in place until each feature can be moved with its imports and tests together. Generated files under `generated/` must not be hand-edited.
