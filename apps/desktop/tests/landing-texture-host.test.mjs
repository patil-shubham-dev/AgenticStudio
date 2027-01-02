// Code landing texture host: main.jsx mounts the generated 2.42304.0 host (cc43287c9 mH,
// src/generated/landing-texture/host.mjs) as the first child of the Code pane root, gated by mode, landing face,
// spawning and split view. WebGL cannot run in Node, so the tests use a controlled DOM/clock with either refused
// WebGL2 or a minimal WebGL2/2D mock that exercises the real layer lifecycle (visibility, focus, resize, context
// loss/restoration, rapid mount/unmount, cleanup). No test claims the texture's colour or pixels.
//
// Adapted from the reference suite: reference chunk/source assertions and the CSS cascade fixture suite are skipped
// because the reference snapshot and tests/fixtures/transcript-css-cascade.mjs are absent here (see
// docs/animations/optimization-report.md). Added: full layer lifecycle and build-seam checks against local files.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { parseAst } from 'rolldown/parseAst';
import { createControlledDom, withGlobals } from './fixtures/controlled-dom.mjs';

const app = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(app, file), 'utf8');
const layerClass = 'pointer-events-none absolute inset-0 font-mono-ui text-muted-as-secondary transition-opacity ease-out [contain:strict]';
const h = React.createElement;
const flush = () => new Promise((resolve) => setImmediate(resolve));

let server, Host, Layer, Env, View;
before(async () => {
  server = await createServer({ configFile: false, root: app, plugins: [react()], server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'error' });
  Host = await server.ssrLoadModule('/src/generated/landing-texture/host.mjs');
  Layer = await server.ssrLoadModule('/src/generated/landing-texture/layer.mjs');
  Env = await server.ssrLoadModule('/src/generated/code-composer/environment-bar.mjs');
  View = await server.ssrLoadModule('/src/generated/code-start/view.mjs');
});
after(() => server?.close());

// ---------------------------------------------------------------- main.jsx, read as an AST
const mainSource = read('src/main.jsx');
const mainAst = parseAst(mainSource, { lang: 'jsx' }, 'src/main.jsx');
const text = (node) => mainSource.slice(node.start, node.end);
function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((child) => walk(child, visit));
    else if (value && typeof value === 'object' && typeof value.type === 'string') walk(value, visit);
  }
}
function findAll(root, predicate) { const out = []; walk(root, (node) => { if (predicate(node)) out.push(node); }); return out; }
const jsxName = (node) => node.type === 'JSXElement' ? node.openingElement.name.name : null;
const attr = (node, name) => node.openingElement.attributes.find((a) => a.type === 'JSXAttribute' && a.name.name === name);
const classOf = (node) => { const a = attr(node, 'className'); return a?.value?.type === 'Literal' ? a.value.value : null; };
const meaningful = (node) => node.children.filter((c) => !(c.type === 'JSXText' && !c.value.trim()) && !(c.type === 'JSXExpressionContainer' && c.expression.type === 'JSXEmptyExpression'));

function paneMount() {
  const panes = findAll(mainAst, (n) => jsxName(n) === 'div' && classOf(n) === 'source-chat-tile-content');
  assert.equal(panes.length, 1, 'one Code/Chat pane root');
  const [pane] = panes;
  const [first, second, ...rest] = meaningful(pane);
  assert.equal(first.type, 'JSXExpressionContainer');
  const gate = first.expression;
  assert.equal(gate.type, 'LogicalExpression');
  assert.equal(gate.operator, '&&');
  const hostEl = gate.right;
  assert.equal(jsxName(hostEl), 'LandingTextureHost');
  return { pane, gate, hostEl, second, rest };
}

// The gate exactly as main.jsx writes it, evaluated (not a copy): null when the host is not rendered at all.
// The local mount also keys the host by animationResetKey; the key is asserted separately and omitted from the
// evaluated React props so the controlled pane can pass them to createElement without React's key warning.
function mainGate() {
  const { gate, hostEl } = paneMount();
  const props = hostEl.openingElement.attributes
    .filter((a) => a.name.name !== 'key')
    .map((a) => `${JSON.stringify(a.name.name)}: ${text(a.value.expression)}`).join(', ');
  // eslint-disable-next-line no-new-func
  return new Function('mode', 'splitView', 'current', 'section', 'spawnPhase', `return (${text(gate.left)}) ? { ${props} } : null;`);
}

test('reference official chunk mount assertions are skipped: reference snapshot is absent', { skip: 'reference installed-2.42304.0 snapshot (cc43287c9/shared-20) is not present in this checkout' }, () => {});

test('main.jsx: the generated host is the first child of the pane root, imported by its semantic name only', () => {
  const imports = mainAst.body.filter((n) => n.type === 'ImportDeclaration' && /landing-texture/.test(n.source.value));
  assert.deepEqual(imports.map((n) => [n.source.value, n.specifiers.map((s) => [s.imported.name, s.local.name])]),
    [['./generated/landing-texture/host.mjs', [['LandingTextureHost', 'LandingTextureHost']]]], 'only the host, never layer.mjs');
  assert.equal(findAll(mainAst, (n) => jsxName(n) === 'LandingTextureHost').length, 1, 'mounted once');
  const { pane, gate, hostEl, second, rest } = paneMount();
  assert.equal(text(gate.left), 'mode === "code"', 'Code only: Chat/Cowork are other routes in the official app');
  assert.deepEqual(hostEl.openingElement.attributes.map((a) => [a.name.name, text(a.value.expression)]), [
    ['key', '`landing:${animationResetKey}`'],
    ['available', '!splitView.open'],
    ['onLanding', '!current && section === "new" && !spawnPhase'],
  ]);
  assert.equal(hostEl.children.length, 0);
  // The landing gate is the pane's own data-home condition plus "not spawning" (rh's phase !== "spawning").
  assert.equal(text(attr(pane, 'data-home').value.expression), '!current && section === "new" || undefined');
  // Next comes the titlebar, then the body div whose subtree holds the start card and the composer (environment bar):
  // both are descendants of a later sibling <div>, which is what `[data-landing-texture=canvas]~div .x` needs.
  assert.match(text(second), /^\{!artifactPreviewOpen && <SourceTitlebar /);
  const body = rest.find((c) => jsxName(c) === 'div' && classOf(c) === 'source-chat-body');
  assert.ok(body, 'a later sibling div.source-chat-body');
  const homes = findAll(body, (n) => jsxName(n) === 'SourceSurfaceHome');
  assert.equal(homes.length, 1, 'the section "new" home');
  assert.equal(findAll(homes[0], (n) => jsxName(n) === 'SourceCodeStart').length, 1);
  assert.equal(findAll(homes[0], (n) => n.type === 'CallExpression' && n.callee.name === 'renderMainComposer').length, 1);
  // YI's `relative` is played by the chat tile's absolutely positioned shell (same box as the pane root); no CSS added.
  assert.match(read('src/source-tile-layout.css'), /\.source-chat-tile > \.tiles-shell \{\s*position: absolute;\s*\}/);
  assert.match(read('src/source-tile-layout.css'), /\.tiles-content-host \{\s*display: contents;\s*\}/);
  for (const file of fs.readdirSync(path.join(app, 'src')).filter((f) => f.endsWith('.css')))
    assert.doesNotMatch(read(`src/${file}`), /landing-texture|LandingTexture/, `${file} draws nothing for the texture`);
});

test('gate: main.jsx\'s expressions agree with the official rh/oh/sh mapping on every Code state', () => {
  const gate = mainGate();
  // eslint-disable-next-line no-new-func
  const fn = (src) => new Function(`return (${src});`)();
  const rh = fn('function rh({sessionId:e,hasDraftEntry:t,phase:n}){return!e&&!t&&n!=="spawning"}');
  const oh = fn('function oh({environments:e,environmentBar:t}){return e?t?"start-card":"turn-zero":"greeting"}');
  const sh = fn('function sh({face:e,inSplitWindow:t}){return e==="start-card"||!t}');
  let cases = 0;
  for (const mode of ['code', 'chat', 'cowork']) for (const section of ['new', 'sessions', 'routines', 'projects'])
    for (const current of [null, 'thread-1']) for (const spawnPhase of [null, { phase: 'creating' }]) for (const open of [false, true]) {
      const props = gate(mode, { open }, current, section, spawnPhase);
      if (mode !== 'code') { assert.equal(props, null, `${mode}: no host`); continue; }
      // Host facts: presets on (D10: ie = ae = true), no composerOnly pane (I = false); local Home is the start card.
      const ie = true, ae = true, I = false, Ot = open;
      const Ze = rh({ sessionId: current, hasDraftEntry: !!spawnPhase, phase: spawnPhase ? 'spawning' : 'draft' });
      const Gt = oh({ environments: ie, environmentBar: ae });
      const Kt = Ze && sh({ face: Gt, inSplitWindow: Ot }), Jt = ie && !I;
      const onRoute = section === 'new';
      assert.equal(props.available, Jt && !Ot, JSON.stringify({ section, current, spawnPhase, open }));
      assert.equal(props.onLanding, onRoute && Kt, JSON.stringify({ section, current, spawnPhase, open }));
      cases += 1;
    }
  assert.equal(cases, 32);
});

test('SSR: the mounted host renders nothing on the server, so the pane starts with the titlebar and touches no window', () => {
  assert.equal(typeof globalThis.window, 'undefined');
  const gate = mainGate();
  const markup = renderToStaticMarkup(h('div', { className: 'source-chat-tile-content' },
    h(Host.LandingTextureHost, gate('code', { open: false }, null, 'new', null)), h('div', { className: 'st-toolbar' }), h('div', { className: 'source-chat-body' })));
  assert.equal(markup, '<div class="source-chat-tile-content"><div class="st-toolbar"></div><div class="source-chat-body"></div></div>');
});

// ---------------------------------------------------------------- controlled DOM and clock
function layerProps(container) {
  const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'));
  const stack = [container[key].stateNode.current];
  while (stack.length) {
    const fiber = stack.pop();
    if (fiber.type === Layer.LandingTextureLayer) return fiber.memoizedProps;
    if (fiber.sibling) stack.push(fiber.sibling);
    if (fiber.child) stack.push(fiber.child);
  }
  return null;
}

test('controlled: main.jsx\'s gate reveals the layer as the pane\'s first child, follows spawn/session/split, hidden/mode and reduced motion', async () => {
  const env = createControlledDom();
  const gate = mainGate();
  await withGlobals(env, async () => {
    const container = env.document.body.appendChild(env.document.createElement('div'));
    const root = createRoot(container);
    const Pane = ({ mode = 'code', open = false, current = null, section = 'new', spawnPhase = null }) => {
      const props = gate(mode, { open }, current, section, spawnPhase);
      return h('div', { className: 'source-chat-tile-content' }, props && h(Host.LandingTextureHost, props),
        h('div', { className: 'st-toolbar' }), h('div', { className: 'source-chat-body' }, h('ul', { className: View.startCardClassName })));
    };
    const render = (state) => act(async () => { root.render(h(Pane, state)); await flush(); });
    const advance = (ms) => act(async () => { env.advance(ms); await flush(); });
    const pane = () => container.firstChild;
    const kinds = () => pane().childNodes.map((n) => n.getAttribute('aria-hidden') === 'true' ? 'texture' : n.getAttribute('class').split(' ')[0]);
    await render({});
    await advance(2999);
    assert.deepEqual(kinds(), ['st-toolbar', 'source-chat-body'], 'NB = 3000 ms of visibility first');
    await advance(1);
    await act(async () => { await Host.loadLandingTextureLayer(); await flush(); });
    assert.deepEqual(kinds(), ['texture', 'st-toolbar', 'source-chat-body'], 'the layer box is the first child, the body a later sibling div');
    const box = pane().firstChild;
    assert.equal(box.getAttribute('class'), `${layerClass} opacity-0`, 'WebGL2 refused here: it stays transparent');
    assert.deepEqual({ ...layerProps(container) }, { shown: true, animate: true, onGone: layerProps(container).onGone });

    // OS reduced motion: prefers-reduced-motion: reduce flips animate off without hiding the box.
    await act(async () => { env.media('(prefers-reduced-motion: reduce)').set(true); await flush(); });
    assert.deepEqual(pick(layerProps(container)), { shown: true, animate: false });
    await act(async () => { env.media('(prefers-reduced-motion: reduce)').set(false); await flush(); });
    assert.deepEqual(pick(layerProps(container)), { shown: true, animate: true });

    // Local Settings -> Reduce motion: appearance-root.mjs writes html[data-reduce-motion], main.jsx announces it.
    await act(async () => {
      env.document.documentElement.dataset.reduceMotion = 'true';
      env.window.dispatchEvent({ type: 'local-motion-change' });
      await flush();
    });
    assert.deepEqual(pick(layerProps(container)), { shown: true, animate: false }, 'still shown, not animated');
    await act(async () => {
      delete env.document.documentElement.dataset.reduceMotion;
      env.window.dispatchEvent({ type: 'local-motion-change' });
      await flush();
    });
    assert.deepEqual(pick(layerProps(container)), { shown: true, animate: true });

    // First message sent: spawning -> onLanding false -> the official 500 ms fade, then gone.
    await render({ spawnPhase: { phase: 'creating' } });
    assert.equal(layerProps(container).shown, false);
    assert.deepEqual(kinds(), ['texture', 'st-toolbar', 'source-chat-body']);
    await advance(500);
    assert.deepEqual(kinds(), ['st-toolbar', 'source-chat-body']);
    // Spawn failed / back on Home: the reveal waits its 3000 ms again.
    await render({});
    await advance(2999);
    assert.deepEqual(kinds(), ['st-toolbar', 'source-chat-body']);
    await advance(1);
    assert.deepEqual(kinds(), ['texture', 'st-toolbar', 'source-chat-body']);
    // A session opens: hidden; another session pane (split) makes it unavailable.
    await render({ current: 'thread-1' });
    await advance(500);
    assert.deepEqual(kinds(), ['st-toolbar', 'source-chat-body']);
    await render({ open: true });
    await advance(10000);
    assert.deepEqual(kinds(), ['st-toolbar', 'source-chat-body'], 'never in a split');
    await render({ section: 'sessions' });
    await advance(10000);
    assert.deepEqual(kinds(), ['st-toolbar', 'source-chat-body']);
    await render({ mode: 'chat' });
    await advance(10000);
    assert.deepEqual(kinds(), ['st-toolbar', 'source-chat-body']);
    await act(async () => { root.unmount(); await flush(); });
    await advance(10000);
    assert.equal(env.listenerCount(env.document, 'visibilitychange'), 0);
    assert.equal(env.listenerCount(env.window, 'focus'), 0);
    assert.equal(env.listenerCount(env.window, 'blur'), 0);
    // The preference store keeps one module-global `storage` listener (not per mount); still at most one.
    assert.ok(env.listenerCount(env.window, 'storage') <= 1, 'preference store storage listener is a singleton');
    assert.equal(env.listenerCount(env.window, 'local-motion-change'), 0);
    assert.equal(env.media('(prefers-reduced-motion: reduce)').listeners.size, 0);
    assert.equal(env.timers.size, 0, 'no reveal/retry timer left behind');
    assert.equal(env.observers.size, 0, 'no MutationObserver left behind');
    assert.equal(env.resizeObservers.size, 0, 'no ResizeObserver left behind');
  });
  function pick(props) { return { shown: props.shown, animate: props.animate }; }
});

// ---------------------------------------------------------------- WebGL2/2D mocks for the real layer lifecycle
function fake2d() {
  const data = new Uint8ClampedArray(4 * 1024 * 1024);
  for (let i = 0; i < data.length; i += 4) { data[i] = 128; data[i + 1] = 128; data[i + 2] = 128; data[i + 3] = 255; }
  return {
    font: '', textAlign: '', textBaseline: '', fillStyle: '',
    measureText() { return { width: 10, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2 }; },
    fillRect() {}, save() {}, beginPath() {}, rect() {}, clip() {}, fillText() {}, restore() {},
    getImageData(_x, _y, w, h) {
      const length = Math.max(1, w * h) * 4;
      return { data: data.subarray(0, length) };
    },
  };
}
function fakeWebGl() {
  const ext = { COMPLETION_STATUS_KHR: 0x91b1 };
  const gl = {
    VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, TEXTURE0: 0x84c0, TEXTURE_2D: 0x0de1,
    LINEAR: 0x2601, NEAREST: 0x2600, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, CLAMP_TO_EDGE: 0x812f,
    R8: 0x8229, RED: 0x1903, RGBA8: 0x8058, RGBA: 0x1908, RGBA8UI: 0x8d7c, RGBA_INTEGER: 0x8d99,
    UNSIGNED_BYTE: 0x1401, FRAMEBUFFER: 0x8d40, COLOR_ATTACHMENT0: 0x8ce0, TRIANGLES: 0x0004,
    COLOR_BUFFER_BIT: 0x4000, SYNC_GPU_COMMANDS_COMPLETE: 0x9117, SYNC_STATUS: 0x9114, SIGNALED: 0x9119,
    loseContextCalls: 0, drawCalls: 0,
    getExtension(name) {
      if (name === 'KHR_parallel_shader_compile') return ext;
      if (name === 'WEBGL_lose_context') return { loseContext: () => { gl.loseContextCalls += 1; } };
      return null;
    },
    getParameter() { return 'Mock GPU'; },
    createShader() { return {}; }, shaderSource() {}, compileShader() {}, attachShader() {}, deleteShader() {},
    createProgram() { return {}; }, linkProgram() {}, deleteProgram() {},
    getProgramParameter() { return true; }, useProgram() {},
    getUniformLocation(_program, name) { return { name }; },
    uniform1ui() {}, uniform1f() {}, uniform1i() {}, uniform2f() {}, uniform2i() {}, uniform3f() {},
    uniform4f() {}, uniform4fv() {},
    createTexture() { return {}; }, activeTexture() {}, bindTexture() {}, texParameteri() {}, texImage2D() {},
    deleteTexture() {}, createFramebuffer() { return {}; }, deleteFramebuffer() {}, bindFramebuffer() {},
    framebufferTexture2D() {}, pixelStorei() {}, viewport() {}, clearColor() {}, clear() {},
    drawArrays() { gl.drawCalls += 1; }, fenceSync() { return null; }, getSyncParameter() { return gl.SIGNALED; },
    deleteSync() {}, flush() {},
  };
  return gl;
}
function mockContexts() {
  return {
    getContext(element, type) {
      if (type === '2d') return (element.__2d ??= fake2d());
      if (type === 'webgl2') return (element.__gl ??= fakeWebGl());
      return null;
    },
  };
}
async function settle(env, rounds = 12) {
  for (let i = 0; i < rounds; i++) { await flush(); env.advance(0); await flush(); }
}
async function settleAct(env, rounds = 12) {
  for (let i = 0; i < rounds; i++) await act(async () => { await flush(); env.advance(0); await flush(); });
}
function resizeEntry(width, height, cssWidth, cssHeight) {
  return { devicePixelContentBoxSize: [{ inlineSize: width, blockSize: height }], contentBoxSize: [{ inlineSize: cssWidth, blockSize: cssHeight }] };
}

test('WebGL unavailable: createLandingTexture settles without canvas, frame loop or dataset, and cleans up', async () => {
  const env = createControlledDom();
  await withGlobals(env, async () => {
    const parent = env.document.body.appendChild(env.document.createElement('div'));
    const element = parent.appendChild(env.document.createElement('div'));
    let ready = 0;
    const texture = Layer.createLandingTexture(element, () => { ready += 1; });
    assert.ok(texture);
    texture.setRunning(true);
    await settle(env);
    assert.equal(ready, 0);
    assert.equal(element.childNodes.length, 0, 'no canvas appended when getContext(webgl2) is null');
    assert.equal(element.dataset.landingTexture, undefined);
    assert.equal(env.frames.size, 0, 'no animation frame scheduled');
    texture.destroy();
    assert.equal(env.listenerCount(env.document, 'visibilitychange'), 0);
    assert.equal(env.listenerCount(env.window, 'focus'), 0);
    assert.equal(env.listenerCount(env.window, 'blur'), 0);
    assert.equal(env.listenerCount(parent, 'pointermove'), 0);
    assert.equal(env.resizeObservers.size, 0);
    assert.equal(env.observers.size, 0);
    assert.equal(env.timers.size, 0);
  });
});

test('layer lifecycle: resize honors DPR/pixel budget, hidden/blur pause the single frame loop, context loss cleans up, destroy removes everything', async () => {
  const env = createControlledDom(mockContexts());
  await withGlobals(env, async () => {
    const parent = env.document.body.appendChild(env.document.createElement('div'));
    const element = parent.appendChild(env.document.createElement('div'));
    let ready = 0, restored = 0;
    const texture = Layer.createLandingTexture(element, () => { ready += 1; }, () => { restored += 1; });
    assert.ok(texture);
    texture.setRunning(true);
    await settle(env);
    // Renderer initialization is async; the first ResizeObserver entry completes the first layout and calls onReady.
    assert.equal(ready, 0);
    assert.equal(element.dataset.landingTexture, 'canvas');
    const canvas = element.firstChild;
    assert.equal(canvas.tagName, 'CANVAS');
    assert.equal(canvas.className, 'absolute block');
    assert.equal(env.frames.size, 0, 'no frame loop until the first layout is known');
    assert.equal(env.resizeObservers.size, 1);
    assert.equal(env.observers.size, 1);

    // Resize: landingRenderViewport caps DPR 2 at 1.5 (800x600 -> 600x450 device); the canvas backing store is the
    // cell grid, CSS size is backing/effective-DPR, and a second resize observation does not duplicate observers/loops.
    const [resize] = [...env.resizeObservers];
    resize.trigger(element, resizeEntry(800, 600, 400, 300));
    await settle(env);
    assert.equal(ready, 1, 'renderer initialized once');
    assert.equal(env.frames.size, 1, 'exactly one rAF for the running visible layer');
    resize.trigger(element, resizeEntry(800, 600, 400, 300));
    env.advance(150);
    await settle(env);
    assert.ok(canvas.width >= 24 * 10 && canvas.height >= 8 * 20, `grid ${canvas.width}x${canvas.height}`);
    assert.ok(Math.abs(parseFloat(canvas.style.width) - canvas.width / 1.5) < 1e-6);
    assert.ok(Math.abs(parseFloat(canvas.style.height) - canvas.height / 1.5) < 1e-6);
    assert.equal(canvas.style.visibility, '');
    assert.equal(env.frames.size, 1, 'still one rAF after resize');
    assert.equal(env.resizeObservers.size, 1);
    assert.equal(env.observers.size, 1);

    // Hidden document and blurred window pause the loop; restoring both resumes exactly one frame.
    env.document.hidden = true;
    env.document.dispatchEvent({ type: 'visibilitychange' });
    assert.equal(env.frames.size, 0, 'hidden cancels pending rAF');
    env.document.hidden = false;
    env.document.dispatchEvent({ type: 'visibilitychange' });
    assert.equal(env.frames.size, 1, 'visible reschedules one frame');
    env.window.focused = false;
    env.window.dispatchEvent({ type: 'blur' });
    assert.equal(env.frames.size, 0, 'blur cancels pending rAF');
    env.window.focused = true;
    env.window.dispatchEvent({ type: 'focus' });
    assert.equal(env.frames.size, 1, 'focus reschedules one frame');

    // Context loss: preventDefault, hide canvas, kill the loop, remove input/observers; restore signals the host.
    let prevented = false;
    canvas.dispatchEvent({ type: 'webglcontextlost', preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(canvas.style.visibility, 'hidden');
    assert.equal(env.frames.size, 0, 'context loss kills the frame loop');
    assert.equal(env.resizeObservers.size, 0);
    assert.equal(env.observers.size, 0);
    assert.equal(env.listenerCount(parent, 'pointermove'), 0);
    assert.equal(env.listenerCount(canvas, 'webglcontextrestored'), 1);
    canvas.dispatchEvent({ type: 'webglcontextrestored' });
    assert.equal(restored, 1, 'host notified once');
    assert.equal(env.listenerCount(canvas, 'webglcontextrestored'), 0);

    const gl = canvas.__gl;
    texture.destroy();
    assert.equal(gl.loseContextCalls, 1, 'destroy releases the WebGL context');
    assert.equal(canvas.parentNode, null, 'canvas removed from the layer');
    assert.equal(element.dataset.landingTexture, undefined);
    assert.equal(env.frames.size, 0);
    assert.equal(env.listenerCount(canvas, 'webglcontextlost'), 0);
    assert.equal(env.listenerCount(parent, 'pointermove'), 0);
    assert.equal(env.listenerCount(parent, 'pointerdown'), 0);
    assert.equal(env.listenerCount(parent, 'pointerleave'), 0);
    assert.equal(env.listenerCount(parent, 'keydown'), 0);
    assert.equal(env.listenerCount(env.document, 'visibilitychange'), 0);
    assert.equal(env.listenerCount(env.window, 'focus'), 0);
    assert.equal(env.listenerCount(env.window, 'blur'), 0);
  });
});

test('LandingTextureLayer: rapid mount/unmount leaves no timer, frame, observer or listener behind', async () => {
  const env = createControlledDom(mockContexts());
  await withGlobals(env, async () => {
    const container = env.document.body.appendChild(env.document.createElement('div'));
    for (let i = 0; i < 3; i++) {
      const root = createRoot(container);
      await act(async () => {
        root.render(h(Layer.LandingTextureLayer, { shown: true, animate: true, onGone() {} }));
        await flush();
      });
      // Unmount before the queued idle callback and async WebGL setup resolve.
      await act(async () => { root.unmount(); await flush(); });
    }
    await settleAct(env);
    assert.equal(env.timers.size, 0);
    assert.equal(env.frames.size, 0);
    assert.equal(env.resizeObservers.size, 0);
    assert.equal(env.observers.size, 0);
    assert.equal(env.listenerCount(env.document, 'visibilitychange'), 0);
    assert.equal(env.listenerCount(env.window, 'focus'), 0);
    assert.equal(env.listenerCount(env.window, 'blur'), 0);
  });
});

test('LandingTextureLayer: WebGL context restoration recreates the renderer and replaces the canvas', async () => {
  const env = createControlledDom(mockContexts());
  await withGlobals(env, async () => {
    const container = env.document.body.appendChild(env.document.createElement('div'));
    const root = createRoot(container);
    await act(async () => {
      root.render(h(Layer.LandingTextureLayer, { shown: true, animate: true, onGone() {} }));
      await flush();
    });
    await settleAct(env);
    const layer = container.firstChild;
    assert.equal(layer.getAttribute('aria-hidden'), 'true');
    const first = layer.firstChild;
    assert.equal(first.tagName, 'CANVAS');
    assert.equal(env.resizeObservers.size, 1);
    // First layout: ResizeObserver entry lets the layer report ready and start its loop.
    await act(async () => { [...env.resizeObservers][0].trigger(layer, resizeEntry(800, 600, 400, 300)); await flush(); });
    await settleAct(env);
    assert.match(layer.getAttribute('class'), /opacity-100/, 'ready with WebGL mock');
    assert.equal(layer.dataset.landingTexture, 'canvas');
    assert.equal(env.frames.size, 1);
    assert.equal(first.style.visibility, '');
    const firstGl = first.__gl;

    await act(async () => {
      first.dispatchEvent({ type: 'webglcontextlost', preventDefault() {} });
      assert.equal(first.style.visibility, 'hidden');
      assert.equal(env.frames.size, 0);
      first.dispatchEvent({ type: 'webglcontextrestored' });
      await flush();
    });
    await settleAct(env);
    const second = layer.firstChild;
    assert.equal(layer.childNodes.length, 1, 'old canvas removed after restore');
    assert.notEqual(second, first, 'a fresh canvas/renderer replaces the lost one');
    assert.equal(second.tagName, 'CANVAS');
    assert.equal(env.resizeObservers.size, 1, 'old ResizeObserver disconnected before the replacement');
    assert.equal(env.observers.size, 1, 'old MutationObserver disconnected before the replacement');
    assert.equal(firstGl.loseContextCalls, 1, 'old renderer destroyed');
    // The new renderer waits for its own first layout before showing frames again.
    await act(async () => { [...env.resizeObservers][0].trigger(layer, resizeEntry(800, 600, 400, 300)); await flush(); });
    await settleAct(env);
    assert.equal(second.style.visibility, '');
    assert.equal(layer.dataset.landingTexture, 'canvas');
    assert.equal(env.frames.size, 1, 'exactly one frame loop after restore');

    await act(async () => { root.unmount(); await flush(); });
    await settleAct(env);
    assert.equal(env.timers.size, 0);
    assert.equal(env.frames.size, 0);
    assert.equal(env.resizeObservers.size, 0);
    assert.equal(env.observers.size, 0);
    assert.equal(env.listenerCount(env.document, 'visibilitychange'), 0);
    assert.equal(env.listenerCount(env.window, 'focus'), 0);
    assert.equal(env.listenerCount(env.window, 'blur'), 0);
  });
});

// ---------------------------------------------------------------- reference-only suites skipped
test('reference CSS cascade suite is skipped: transcript-css-cascade fixture and reference snapshot are absent', { skip: 'tests/fixtures/transcript-css-cascade.mjs and the reference official CSS snapshot are not present locally; local reduced-motion CSS coverage is in reduced-motion-css.test.mjs' }, () => {});

// ---------------------------------------------------------------- build seam
test('__vite__mapDeps is only an imported alias; nothing in the renderer graph declares it; the layer stays a lazy chunk', async () => {
  const parse = (file) => parseAst(read(file), { lang: file.endsWith('.jsx') ? 'jsx' : 'js' }, file);
  const hostAst = parse('src/generated/landing-texture/host.mjs');
  const spec = hostAst.body.filter((n) => n.type === 'ImportDeclaration').flatMap((n) => n.specifiers.map((s) => ({ from: n.source.value, imported: s.imported?.name, local: s.local.name })))
    .find((s) => s.local === '__vite__mapDeps');
  assert.deepEqual(spec, { from: '../../source-landing-texture-adapters.jsx', imported: 'chunkDependencies', local: '__vite__mapDeps' });
  const calls = findAll(hostAst, (n) => n.type === 'CallExpression' && n.callee.name === '__vite__mapDeps');
  assert.equal(calls.length, 1);
  const adapters = parse('src/source-landing-texture-adapters.jsx');
  assert.ok(adapters.body.some((n) => n.type === 'ExportNamedDeclaration' && n.declaration?.type === 'FunctionDeclaration' && n.declaration.id.name === 'chunkDependencies'));

  // Vite prepends `const __vite__mapDeps=` to every chunk with preload deps; a top-level binding of that name anywhere
  // in the static graph would be a redeclaration once modules are hoisted into one chunk.
  const EXT = ['', '.jsx', '.js', '.mjs', '/index.jsx', '/index.js', '/index.mjs'];
  const resolve = (from, specifier) => {
    if (!/^\.\.?\//.test(specifier)) return null;
    const base = path.resolve(path.dirname(from), specifier);
    return EXT.map((ext) => base + ext).find((file) => fs.existsSync(file) && fs.statSync(file).isFile()) ?? null;
  };
  const declared = (program) => program.body.flatMap((n) => {
    const d = n.type === 'ExportNamedDeclaration' || n.type === 'ExportDefaultDeclaration' ? n.declaration : n;
    if (!d) return [];
    if (d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') return d.id ? [d.id.name] : [];
    if (d.type === 'VariableDeclaration') return findAll({ type: 'X', list: d.declarations.map((x) => x.id) }, (x) => x.type === 'Identifier').map((x) => x.name);
    return [];
  });
  const seen = new Set(), lazy = new Set();
  const visit = (file) => {
    if (seen.has(file) || !/\.(jsx?|mjs)$/.test(file)) return;
    seen.add(file);
    const program = parseAst(fs.readFileSync(file, 'utf8'), { lang: file.endsWith('.jsx') ? 'jsx' : 'js' }, file);
    assert.ok(!declared(program).includes('__vite__mapDeps'), `${path.relative(app, file)} declares __vite__mapDeps`);
    for (const n of program.body) if (n.source && /^(Import|ExportNamed|ExportAll)Declaration$/.test(n.type)) { const target = resolve(file, n.source.value); if (target) visit(target); }
    for (const n of findAll(program, (x) => x.type === 'ImportExpression' && x.source.type === 'Literal')) { const target = resolve(file, n.source.value); if (target) lazy.add(target); }
  };
  visit(path.join(app, 'src/main.jsx'));
  const hostFile = path.join(app, 'src/generated/landing-texture/host.mjs'), layerFile = path.join(app, 'src/generated/landing-texture/layer.mjs');
  assert.ok(seen.has(hostFile), 'host is in the static graph of main.jsx');
  assert.ok(!seen.has(layerFile), 'the layer is not statically reachable');
  assert.ok(lazy.has(layerFile), 'the layer is reached through host.mjs\'s import()');
  // SSR: the adapter seam evaluates (mapDeps -> [], preload -> load) and yields the official layer.
  assert.equal(await Host.loadLandingTextureLayer(), Layer.LandingTextureLayer);
});
