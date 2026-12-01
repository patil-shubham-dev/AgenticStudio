// Indicator lifecycle harness: mounts the real SourceWorkingLine (generated w8 + clay WorkingMark) with controlled
// phase inputs, and exposes window.__harness so the Electron runner (run.cjs) can drive transitions and probe the
// mark's DOM/animation state over time. Dev only — not referenced by the production entry.
import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { SourceWorkingLine } from "../../src/source-working-line.jsx";
import {
  TurnActivityContext,
  TurnMarkBrokerContext,
} from "../../src/generated/working-line/morph.mjs";
import { transcriptStatusPresentation } from "../../src/transcript-status-model.mjs";
import { workingLineProps } from "../../src/working-line-model.mjs";

const ready = { sessionKey: "a", ready: true, connected: true };
const view = (state) => transcriptStatusPresentation({ ...ready, ...state });

const RETRY = {
  error: "Rate limited",
  errorType: "rate_limit",
  attempt: 1,
  maxRetries: 5,
  later: "Next try at 9:00 PM",
  detail: "Slow down",
  link: null,
};

// phase -> { state, extra, activity, held } : state/extra feed workingLineProps exactly like
// source-transcript-status.jsx does; activity/held come from the transcript's morph contexts (rows provide them in
// the real app; the harness provides them directly so tool transitions can be driven without a full transcript).
const PHASES = {
  streaming: { state: { running: true }, extra: { elapsed: 3, outputTokens: 120, waiting: "model" }, activity: null, held: false },
  tool: { state: { running: true }, extra: { elapsed: 8, outputTokens: 400, waiting: "tools" }, activity: "code", held: false },
  tool2: { state: { running: true }, extra: { elapsed: 12, outputTokens: 700, waiting: "tools" }, activity: "search", held: false },
  longcmd: { state: { running: true }, extra: { elapsed: 90, outputTokens: 900, waiting: "tools" }, activity: "code", held: false },
  held: { state: { running: true }, extra: { elapsed: 95, outputTokens: 950, waiting: "tools", markHeld: true }, activity: "code", held: true },
  released: { state: { running: true }, extra: { elapsed: 96, outputTokens: 980, waiting: "tools" }, activity: "code", held: false },
  stopping: { state: { running: true, stopping: true }, extra: { elapsed: 97 }, activity: null, held: false },
  error: { state: { running: true, retrying: RETRY }, extra: { elapsed: 97, retrying: RETRY }, activity: null, held: false },
  done: { state: {}, extra: {}, activity: null, held: false },
  newturn: { state: { running: true }, extra: { elapsed: 1, outputTokens: 5, waiting: "model" }, activity: null, held: false },
};

const HELD_BROKER = { subscribe: () => () => {}, held: () => true };

let store = { phase: "streaming", mounted: true };
const listeners = new Set();
function commit(next) {
  store = { ...store, ...next };
  for (const l of listeners) l();
}
function useStore() {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => listeners.delete(l);
  }, []);
  return store;
}

function StoreHarness() {
  const s = useStore();
  const current = PHASES[s.phase] ?? PHASES.streaming;
  const line = useMemo(
    () => workingLineProps(view(current.state), current.extra),
    [current],
  );
  const broker = useMemo(() => (current.held ? HELD_BROKER : null), [current.held]);
  if (!s.mounted) return <div id="unmounted" />;
  return (
    <TurnActivityContext.Provider value={current.activity}>
      <TurnMarkBrokerContext.Provider value={broker}>
        <div style={{ padding: 24 }}>
          <SourceWorkingLine line={line} textSize="m" />
        </div>
      </TurnMarkBrokerContext.Provider>
    </TurnActivityContext.Provider>
  );
}

function probe() {
  const rootEl = document.getElementById("root");
  const line = rootEl?.querySelector('[data-testid="code-working-line"]');
  const mark = rootEl?.querySelector('[data-testid="TurnStatusClayMark"]');
  const base = {
    t: Math.round(performance.now()),
    visibility: document.visibilityState,
    working: line?.getAttribute("data-turn-working") ?? null,
    quiet: line?.getAttribute("data-quiet") ?? null,
    text: (line?.textContent ?? "").slice(0, 120),
  };
  if (!mark) return { ...base, mark: false };
  const anims = typeof mark.getAnimations === "function" ? mark.getAnimations({ subtree: true }) : [];
  const strips = [...mark.querySelectorAll("span")].filter((s) => s.style.backgroundImage);
  return {
    ...base,
    mark: true,
    dot: !!mark.querySelector("span.rounded-full"),
    strips: strips.map((s) => ({
      tf: s.style.transform || null,
      bg: (s.style.backgroundImage || "").slice(0, 56),
    })),
    anims: anims.map((a) => ({
      ps: a.playState,
      ct: typeof a.currentTime === "number" ? Math.round(a.currentTime) : String(a.currentTime),
    })),
  };
}

const root = createRoot(document.getElementById("root"));
root.render(<StoreHarness />);

window.__harness = {
  probe,
  setPhase(name) {
    if (!PHASES[name]) throw new Error(`unknown phase: ${name}`);
    commit({ phase: name });
  },
  setMounted(flag) {
    commit({ mounted: !!flag });
  },
};
