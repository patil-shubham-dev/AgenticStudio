# Animation lifecycle

The crab, landing background, and thinking indicator are renderer-owned visual surfaces.

| Animation | Current owner | Required lifecycle behavior |
| --- | --- | --- |
| Crab/pet | `source-pet.jsx` | Recreate on mode reset and explicitly restart its Lottie loop |
| Landing background | `generated/landing-texture/` | Recreate when the mode changes and stop when unavailable |
| Thinking indicator | `source-transcript-status.jsx` and generated working line | Remount when status identity changes and animate only while active |

Rules:

1. Visual animation state must not survive a stale Chat/Code mode host.
2. Reset keys may remount visual hosts, but must not reset user or session state.
3. Reduced-motion preferences must disable continuous motion.
4. Prefer `transform` and `opacity`; avoid animating layout properties.
5. Apply `will-change` only to active animated elements.
6. Remove listeners and destroy external animation instances during cleanup.
