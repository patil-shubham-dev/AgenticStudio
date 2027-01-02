// Chat lane (0.3 → 0.2 port): a Chat conversation's thought labelled by its duration ("Thought for 12s"), from
// src/chat-thinking-model.mjs, drawn by source-session.jsx's thought row inside ChatThinkingSurface (main.jsx).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chatThinkingLabel, chatThoughtState, thinkingDurationLabel, thinkingDurationMs } from '../src/chat-thinking-model.mjs';
import { thinkingChangeAt, thinkingState, createThinkingReader, subscribeThinkingClock, THINKING_MIN_ACTIVE_MS, THINKING_DONE_MS } from '../src/transcript-runtime-stats.mjs';
import zh from '../electron/i18n/zh-CN/index.mjs';

const app = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(app, file), 'utf8');

test('the duration label: seconds, minutes, hours, and "Thought process" without a duration', () => {
  assert.equal(thinkingDurationMs(1000, 13400), 12400);
  assert.equal(thinkingDurationMs('2026-01-01T00:00:00Z', '2026-01-01T00:00:05Z'), 5000);
  assert.equal(thinkingDurationMs(5, 5), undefined, 'no time passed');
  assert.equal(thinkingDurationMs(null, 5), undefined);
  assert.equal(thinkingDurationLabel(400), undefined, 'rounds to 0 s');
  assert.equal(thinkingDurationLabel(12400), 'Thought for 12s');
  assert.equal(thinkingDurationLabel(60_000), 'Thought for 1m');
  assert.equal(thinkingDurationLabel(125_000), 'Thought for 2m 5s');
  assert.equal(thinkingDurationLabel(3_600_000), 'Thought for 1h');
  assert.equal(thinkingDurationLabel(3_900_000), 'Thought for 1h 5m');
  assert.equal(chatThinkingLabel([{ startedAtMs: 1000, completedAtMs: 13_400 }]), 'Thought for 12s');
  assert.equal(chatThinkingLabel([{ startedAtMs: 0, completedAtMs: 4000 }, { startedAtMs: 10_000, completedAtMs: 20_000 }]), 'Thought for 14s', 'a run sums');
  assert.equal(chatThinkingLabel({ id: 'replayed' }), 'Thought process', 'history without lifecycle times');
  assert.equal(chatThoughtState({ startedAtMs: 1 }, true), 'busy');
  assert.equal(chatThoughtState({ startedAtMs: 1, completedAtMs: 2 }, true), 'done');
  assert.equal(chatThoughtState({ startedAtMs: 1 }, false), 'done');
  for (const key of ['Thought for {seconds}s', 'Thought for {minutes}m {seconds}s', 'Thought for {minutes}m', 'Thought for {hours}h {minutes}m', 'Thought for {hours}h', 'Thought process'])
    assert.equal(typeof zh[key], 'string', key);
});

let server, S, surface;
before(async () => {
  server = await createServer({ configFile: false, root: app, plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'error' });
  S = await server.ssrLoadModule('/src/source-session.jsx');
  surface = await server.ssrLoadModule('/src/chat-thinking-surface.mjs');
});
after(() => server?.close());

test('SSR: in Chat a thought is a folded step named by its duration, shown in the Normal view too; Code keeps its rows', () => {
  const thought = { id: 'r', type: 'reasoning', turnId: 't', summary: ['Weigh **both**'], startedAtMs: 1000, completedAtMs: 13_400 };
  const render = (props, chat = true) => renderToStaticMarkup(React.createElement(surface.ChatThinkingSurface.Provider, { value: chat },
    React.createElement(S.SourceMessage, { item: thought, sessionKey: 's', transcriptView: 'normal', ...props })));
  const step = render({});
  assert.match(step, /data-cds="TurnStatusStep"/);
  assert.match(step, /aria-expanded="false"[^>]*><span class="source-step-label ">Thought for 12s<\/span>/, 'folded until opened');
  assert.match(step, /source-chat-thought/);
  assert.match(render({ item: { ...thought, completedAtMs: undefined } }), />Thought process<\/span>/);
  const open = render({ transcriptView: 'verbose' });
  assert.match(open, /aria-expanded="true"/, 'Verbose opens it');
  assert.match(open, /<div class="source-reasoning-step-text"><bdi>Weigh both<\/bdi><\/div>/);
  assert.match(open, /aria-label="Thinking actions"><button aria-label="Copy as quote"/);
  assert.equal(render({}, false), '', 'Code: hidden in the Normal view as before');
  assert.match(render({ transcriptView: 'thinking' }, false), /source-reasoning-block/, 'Code: the classic block as before');
  assert.equal(render({ item: { ...thought, summary: [' '] } }), '', 'a blank thought renders nothing');
});

test('wiring: main.jsx provides the Chat surface around the transcript rows', () => {
  const main = read('src/main.jsx');
  assert.ok(main.includes('<ChatThinkingSurface.Provider value={mode === "chat"}>'));
  assert.ok(main.includes('</ChatThinkingSurface.Provider>\n                  </FindingsCardHost.Provider>'));
});

test('wiring: mode switch bumps the animation reset key only when the mode changes; hosts are keyed by it', () => {
  const main = read('src/main.jsx');
  assert.match(main, /if \(modeRef\.current !== value\) setAnimationResetKey\(\(key\) => key \+ 1\);/);
  assert.match(main, /<LandingTextureHost key=\{`landing:\$\{animationResetKey\}`\}/);
  assert.match(main, /<SourceTranscriptStatus key=\{`status:\$\{current\}:\$\{animationResetKey\}`\}/);
  assert.match(read('src/source-composer.jsx'), /<SourcePet key=\{`pet:\$\{animationResetKey\}`\}/);
  assert.match(read('src/source-transcript-status.jsx'), /<SourceWorkingLine key=\{`working-line:\$\{animationResetKey\}`\}/);
});

test('thinking lifecycle: streaming starts active; completed thought holds active then done then clears', () => {
  const items = [{ id: 'r', type: 'reasoning', turnId: 't', startedAtMs: 5000, completedAtMs: 6500 }];
  const phases = {};
  const streaming = { id: 'r', type: 'reasoning', turnId: 't', startedAtMs: 5000 };
  // While streaming the thought is active regardless of clock.
  assert.deepEqual(thinkingState('t', [streaming], { r: 'streaming' }), { kind: 'active' });
  assert.equal(thinkingChangeAt('t', [streaming], { r: 'streaming' }, 0), null);
  // After completion: short thought is held active to the minimum, then done for the hold, then clears.
  const activeUntil = 6500 + (THINKING_MIN_ACTIVE_MS - 1500);
  const doneUntil = activeUntil + THINKING_DONE_MS;
  assert.deepEqual(thinkingState('t', items, phases, 6500), { kind: 'active' });
  assert.equal(thinkingChangeAt('t', items, phases, 6500), activeUntil);
  assert.deepEqual(thinkingState('t', items, phases, activeUntil), { kind: 'done', seconds: 2 });
  assert.equal(thinkingChangeAt('t', items, phases, activeUntil), doneUntil);
  assert.equal(thinkingState('t', items, phases, doneUntil), null);
  assert.equal(thinkingChangeAt('t', items, phases, doneUntil), null);
  // A newer non-reasoning item streaming after the thought does not extend active thinking:
  // the short hold still ends at its minimum and the done window clears on schedule.
  const answered = [...items, { id: 'm', type: 'agentMessage', turnId: 't' }];
  assert.deepEqual(thinkingState('t', answered, { m: 'streaming' }, 6500), { kind: 'active' });
  assert.deepEqual(thinkingState('t', answered, { m: 'streaming' }, 7000), { kind: 'done', seconds: 2 });
  assert.equal(thinkingState('t', answered, { m: 'streaming' }, 9000), null);
  // Another turn's reasoning never leaks into this turn.
  assert.equal(thinkingState('other', items, phases, 7000), null);
  assert.equal(thinkingState(null, items, phases, 7000), null);
  // Restart: a later completed thought replaces the hold window.
  const restarted = [...items, { id: 'r2', type: 'reasoning', turnId: 't', startedAtMs: 20000, completedAtMs: 26000 }];
  assert.deepEqual(thinkingState('t', restarted, phases, 20000), { kind: 'active' });
  assert.deepEqual(thinkingState('t', restarted, phases, 26000), { kind: 'done', seconds: 6 });
});

test('thinking clock: reader returns stable snapshots; subscriber notifies at transitions and stops cleanly on stale turn/mode', () => {
  const items = [{ id: 'r', type: 'reasoning', turnId: 't', startedAtMs: 1000, completedAtMs: 2000 }];
  const phases = {};
  const reader = createThinkingReader('t', items, phases);
  const first = reader(2000);
  assert.deepEqual(first, { kind: 'active' });
  assert.equal(reader(2500), first, 'same logical state keeps object identity');
  const done = reader(4000);
  assert.deepEqual(done, { kind: 'done', seconds: 1 });

  let now = 2000;
  const timers = new Map();
  let nextId = 0;
  const host = {
    Date: { now: () => now },
    setTimeout(fn, ms) { const id = ++nextId; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  let notifications = 0;
  let stopped = false;
  const stop = subscribeThinkingClock(
    (at) => stopped ? null : thinkingChangeAt('t', items, phases, at),
    () => { notifications += 1; },
    host,
  );
  const runNext = () => {
    const timer = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
    assert.ok(timer, 'clock timer exists');
    now = timer[1].at;
    timers.delete(timer[0]);
    timer[1].fn();
  };
  assert.equal(notifications, 0);
  runNext(); // activeUntil
  assert.equal(notifications, 1);
  assert.equal(now, 2000 + (THINKING_MIN_ACTIVE_MS - 1000));
  runNext(); // doneUntil
  assert.equal(notifications, 2);
  assert.equal(timers.size, 0, 'clears after done window');
  // Cleanup cancels the pending timer (mode switch / unmount / new session).
  const stop2 = subscribeThinkingClock(
    (at) => thinkingChangeAt('t', items, phases, at),
    () => { notifications += 1; },
    { ...host, Date: { now: () => 2000 }, setTimeout: host.setTimeout, clearTimeout: host.clearTimeout },
  );
  assert.equal(timers.size, 1);
  stop2();
  assert.equal(timers.size, 0);
  // Stale clock: after disabling/changing turn, changeAt returns null and no timer remains.
  stopped = true;
  let staleChecks = 0;
  const stop3 = subscribeThinkingClock(() => { staleChecks += 1; return null; }, () => {}, host);
  assert.equal(staleChecks, 1);
  assert.equal(timers.size, 0);
  stop3();
  stop();
});
