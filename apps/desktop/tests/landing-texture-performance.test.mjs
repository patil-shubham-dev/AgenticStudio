import test from 'node:test';
import assert from 'node:assert/strict';
import { landingRenderViewport, configureLandingPerformance, createLandingFrameLoop } from '../src/landing-texture-performance.mjs';

test('Retina and large displays keep their CSS extent within the pixel budget', () => {
  for (const [width, height, dpr] of [[1200, 800, 1], [1470, 923, 2], [2560, 1440, 2], [3840, 2160, 2], [800, 600, 3]]) {
    const view = landingRenderViewport({ deviceWidth: width * dpr, deviceHeight: height * dpr, devicePixelRatio: dpr }, 2_073_600);
    assert.ok(view.deviceWidth * view.deviceHeight <= 2_073_600);
    assert.ok(view.devicePixelRatio <= 1.5);
    assert.ok(Math.abs(view.deviceWidth / view.devicePixelRatio - width) < 2);
    assert.ok(Math.abs(view.deviceHeight / view.devicePixelRatio - height) < 2);
  }
});

test('ambient and ripple schedules share a budget, with a short idle settling period', () => {
  const config = configureLandingPerformance({ grid: {}, power: { frameMs: 40 } });
  assert.equal(config.power.rippleFrameMs, 1000 / 60);
  assert.equal(config.power.budgetS, 30);
});

function createHarness() {
  let wall = 0, nextId = 0;
  const frames = new Map(), events = new Map();
  const add = (name, fn) => events.set(name, (events.get(name) ?? []).concat(fn));
  const remove = (name, fn) => events.set(name, (events.get(name) ?? []).filter((entry) => entry !== fn));
  const doc = { addEventListener: add, removeEventListener: remove, hidden: false, hasFocus: () => true };
  const win = {
    addEventListener: add, removeEventListener: remove, document: doc,
    performance: { now: () => wall },
    requestAnimationFrame(fn) { const id = ++nextId; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  const create = (draw, options = {}) => createLandingFrameLoop(win, draw, options);
  const step = (timestamp, wallAtStart = timestamp) => {
    wall = wallAtStart;
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((fn) => fn(timestamp));
  };
  const listeners = (name) => events.get(name) ?? [];
  return {
    win, doc, frames, create, step, listeners,
    setWall: (value) => { wall = value; },
    getWall: () => wall,
  };
}

test('60 Hz and 120 Hz displays draw 60 evenly spaced frames per second without timer drift', () => {
  for (const hz of [60, 120]) {
    const h = createHarness();
    let now = 0;
    const times = [];
    const loop = h.create(() => { times.push(now); now += 3; });
    loop.setRunning(true);
    for (let i = 1; i <= hz; i++) {
      now = (i * 1000) / hz;
      h.step(now, now);
    }
    assert.equal(times.length, 60);
    for (let i = 1; i < times.length; i++) assert.ok(Math.abs(times[i] - times[i - 1] - 1000 / 60) < .001);
    h.doc.hidden = true;
    h.listeners('visibilitychange').forEach((fn) => fn());
    assert.equal(h.frames.size, 0);
    loop.destroy();
    for (const name of ['visibilitychange', 'focus', 'blur']) assert.equal(h.listeners(name).length, 0, name);
  }
});

test('hidden document, blur and options.allowed pause the loop and preserve a single scheduled frame', () => {
  const h = createHarness();
  let allowed = true, draws = 0;
  const loop = h.create(() => { draws += 1; }, { allowed: () => allowed });
  assert.equal(h.frames.size, 0, 'does not schedule before setRunning(true)');
  loop.setRunning(true);
  assert.equal(h.frames.size, 1);
  h.step(16);
  h.step(32);
  assert.equal(draws, 2);
  assert.equal(h.frames.size, 1, 'one rAF at a time');

  h.doc.hidden = true;
  h.listeners('visibilitychange').forEach((fn) => fn());
  assert.equal(h.frames.size, 0, 'hidden cancels pending frame');
  h.step(1000);
  assert.equal(draws, 2, 'hidden tick does not draw');

  h.doc.hidden = false;
  h.listeners('visibilitychange').forEach((fn) => fn());
  assert.equal(h.frames.size, 1, 'visible reschedules');
  h.step(1016);
  assert.equal(draws, 3);

  h.doc.hasFocus = () => false;
  h.listeners('blur').forEach((fn) => fn());
  assert.equal(h.frames.size, 0, 'blur cancels pending frame');
  h.step(2000);
  assert.equal(draws, 3, 'blurred tick does not draw');
  h.doc.hasFocus = () => true;
  h.listeners('focus').forEach((fn) => fn());
  assert.equal(h.frames.size, 1, 'focus reschedules');

  allowed = false;
  h.listeners('blur').forEach((fn) => fn());
  assert.equal(h.frames.size, 0);
  h.doc.hasFocus = () => true;
  h.listeners('focus').forEach((fn) => fn());
  assert.equal(h.frames.size, 0, 'allowed=false prevents scheduling');
  allowed = true;
  loop.refresh();
  assert.equal(h.frames.size, 1);
  loop.destroy();
  assert.equal(h.frames.size, 0, 'destroy cancels pending frame');
  for (const name of ['visibilitychange', 'focus', 'blur']) assert.equal(h.listeners(name).length, 0, name);
});

test('redraw draws while calm/busy allowed=false but not when hidden, blurred or dead', () => {
  const h = createHarness();
  let allowed = true, draws = 0;
  const loop = h.create(() => { draws += 1; }, { allowed: () => allowed });
  allowed = false; // calm or busy state in the layer: the continuous loop is paused
  loop.redraw();
  assert.equal(draws, 1, 'resize/theme redraw still works while calm or busy');
  assert.equal(h.frames.size, 0);
  h.doc.hidden = true;
  loop.redraw();
  assert.equal(draws, 1, 'hidden document suppresses redraw');
  h.doc.hidden = false;
  h.doc.hasFocus = () => false;
  loop.redraw();
  assert.equal(draws, 1, 'blurred window suppresses redraw');
  h.doc.hasFocus = () => true;
  loop.kill();
  loop.redraw();
  assert.equal(draws, 1, 'killed loop suppresses redraw');
  loop.setRunning(true);
  assert.equal(h.frames.size, 0, 'killed loop cannot be restarted');
  loop.destroy();
});

test('repeated setRunning/destroy calls do not create duplicate loops or listeners', () => {
  const h = createHarness();
  const loop = h.create(() => {});
  loop.setRunning(true);
  loop.setRunning(true);
  loop.setRunning(false);
  loop.setRunning(true);
  assert.equal(h.frames.size, 1, 'still exactly one rAF');
  assert.equal(h.listeners('visibilitychange').length, 1);
  assert.equal(h.listeners('focus').length, 1);
  assert.equal(h.listeners('blur').length, 1);
  loop.destroy();
  loop.destroy();
  assert.equal(h.frames.size, 0);
  for (const name of ['visibilitychange', 'focus', 'blur']) assert.equal(h.listeners(name).length, 0, name);
});

test('frame interval gating and stall reporting', () => {
  const h = createHarness();
  let draws = 0, work = 0;
  const events = [];
  const loop = h.create(() => { draws += 1; h.setWall(h.getWall() + work); }, {
    intervalMs: () => 20,
    onStall: () => events.push('stall'),
  });
  loop.setRunning(true);
  h.step(0);
  h.step(16);
  assert.equal(draws, 1, 'callback before the 20ms deadline is skipped');
  h.step(20);
  assert.equal(draws, 2, 'draws on the deadline');
  work = 60;
  h.step(40);
  h.step(60);
  h.step(80);
  assert.deepEqual(events, ['stall']);
  loop.destroy();
});
