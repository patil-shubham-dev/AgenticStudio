// chrome-devtools MCP path: CDP input/navigation commands must drive the same visible
// cursor/glow/HUD state as native preview tools, and a silent CDP command must time out
// instead of holding the agent's tool call indefinitely.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createCdpProxy, activityFor, DEFAULT_COMMAND_TIMEOUT_MS } = require('../electron/devtools-mcp/cdp-proxy.cjs');

test('activityFor maps CDP input and navigation commands to visible cursor actions', () => {
  const moved = activityFor('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 20, button: 'none' });
  assert.equal(moved.phase, 'start');
  assert.equal(moved.kind, 'hover');
  assert.equal(moved.after, 'end');

  const pressed = activityFor('Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 20, button: 'left', clickCount: 1 });
  assert.deepEqual({ phase: pressed.phase, action: pressed.action, kind: pressed.kind, x: pressed.x, y: pressed.y, pulse: pressed.pulse }, { phase: 'start', action: 'Click', kind: 'click', x: 10, y: 20, pulse: true });
  assert.equal(activityFor('Input.dispatchMouseEvent', { type: 'mousePressed', clickCount: 2 }).action, 'Double-click');
  assert.equal(activityFor('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 10, y: 20 }).phase, 'end');
  assert.equal(activityFor('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 12, y: 22, button: 'left', buttons: 1 }).kind, 'drag');
  assert.equal(activityFor('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 1, y: 2, deltaY: 100 }).kind, 'wheel');

  const typed = activityFor('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', text: 'a', modifiers: 0 });
  assert.deepEqual({ action: typed.action, kind: typed.kind }, { action: 'Type', kind: 'type' });
  const pressedKey = activityFor('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter' });
  assert.deepEqual({ action: pressedKey.action, kind: pressedKey.kind }, { action: 'Press keys', kind: 'press' });
  assert.equal(activityFor('Input.dispatchKeyEvent', { type: 'keyUp' }).phase, 'end');
  assert.equal(activityFor('Input.insertText', { text: 'hello' }).kind, 'type');
  assert.equal(activityFor('Page.navigate', { url: 'http://localhost:3000/' }).kind, 'navigate');
  assert.equal(activityFor('Page.reload', {}).kind, 'navigate');

  const touch = activityFor('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 5, y: 6 }] });
  assert.equal(touch.action, 'Tap');
  assert.equal(touch.x, 5);
  assert.equal(touch.y, 6);

  // Reads and protocol plumbing have no visible cursor action.
  assert.equal(activityFor('Runtime.evaluate', { expression: '1' }), null);
  assert.equal(activityFor('Page.captureScreenshot', {}), null);
  assert.equal(activityFor('DOM.getDocument', {}), null);
  assert.equal(DEFAULT_COMMAND_TIMEOUT_MS > 0, true);
});

test('CDP proxy reports page input activity, tolerates feedback failures, and bounds hung commands', async (t) => {
  const events = [];
  const cdpCommands = [];
  let hangEvaluate = false;
  let feedbackThrows = true;
  const contents = {
    id: 7,
    isDestroyed: () => false,
    getURL: () => 'http://localhost:3000/',
    getTitle: () => 'Test page',
    getUserAgent: () => 'UA',
    once() {},
    debugger: {
      isAttached: () => true,
      sendCommand(method, params) {
        cdpCommands.push({ method, params });
        if (method === 'Target.getTargetInfo') return Promise.resolve({ targetInfo: { targetId: 'PAGE_TARGET' } });
        if (method === 'Target.attachToTarget') return Promise.resolve({ sessionId: 'PAGE_SESSION' });
        if (method === 'Runtime.evaluate' && hangEvaluate) return new Promise(() => {});
        if (method === 'Input.insertText' && params?.text === 'boom') return Promise.reject(new Error('insert failed'));
        return Promise.resolve({ ok: true });
      },
    },
  };
  const host = {
    targets: () => [{ key: 'tab-1', sessionId: 's1', contents, active: true }],
    onChange: () => () => {},
    onMessage: () => () => {},
    checkNavigation: (_key, url) => url,
    activate: async () => {},
    close: async () => {},
    create: async () => 'tab-1',
    activity(key, event) {
      events.push({ key, ...event });
      if (feedbackThrows) throw new Error('feedback failure must not break commands');
    },
  };
  const proxy = createCdpProxy({ host, token: 'a'.repeat(64), commandTimeoutMs: 120, logger: { warn() {} } });
  const endpoint = await proxy.start();
  t.after(() => proxy.stop());
  const ws = new WebSocket(endpoint.wsEndpoint);
  t.after(() => { try { ws.close(); } catch { /* closed */ } });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve } = pending.get(message.id);
      pending.delete(message.id);
      resolve(message);
    }
  });
  const call = (method, params = {}, sessionId) => new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, { resolve });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  const listed = await call('Target.getTargets');
  const pageTarget = listed.result?.targetInfos?.find((info) => info.type === 'page');
  assert.ok(pageTarget, JSON.stringify(listed));
  const attached = await call('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true });
  assert.equal(attached.result?.sessionId, 'PAGE_SESSION', JSON.stringify(attached));
  const sessionId = attached.result.sessionId;

  // Feedback host throws on every call here: the CDP commands must still succeed and report events.
  const moved = await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 40, y: 60, button: 'none' }, sessionId);
  assert.deepEqual(moved.result, { ok: true });
  feedbackThrows = false;
  const pressed = await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: 40, y: 60, button: 'left', clickCount: 1 }, sessionId);
  assert.deepEqual(pressed.result, { ok: true });
  const released = await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 40, y: 60, button: 'left', clickCount: 1 }, sessionId);
  assert.deepEqual(released.result, { ok: true });

  const clickEvents = events.filter((event) => event.kind === 'click' || event.phase === 'end');
  const clickStart = clickEvents.find((event) => event.phase === 'start' && event.kind === 'click');
  assert.ok(clickStart, 'click start activity reported');
  assert.equal(clickStart.key, 'tab-1');
  assert.equal(clickStart.action, 'Click');
  assert.equal(clickStart.x, 40);
  assert.equal(clickStart.y, 60);
  assert.equal(clickStart.pulse, true);
  assert.ok(events.some((event) => event.phase === 'end' && event.x === 40 && event.y === 60), 'release ends the click activity');

  // A failed command reports failure and still returns the CDP error to the client.
  const failed = await call('Input.insertText', { text: 'boom' }, sessionId);
  assert.equal(failed.error?.message, 'insert failed');
  assert.ok(events.some((event) => event.phase === 'fail'), 'failed input reports failed activity');

  // A hung command times out with an actionable error; later commands still work.
  hangEvaluate = true;
  const started = Date.now();
  const timedOut = await call('Runtime.evaluate', { expression: '1' }, sessionId);
  assert.ok(Date.now() - started >= 100, 'waited for the configured timeout');
  assert.equal(timedOut.error?.code, -32000);
  assert.match(timedOut.error?.message ?? '', /got no answer within 120 ms/);
  hangEvaluate = false;
  const revived = await call('Runtime.evaluate', { expression: '1' }, sessionId);
  assert.deepEqual(revived.result, { ok: true });
  assert.ok(cdpCommands.some((entry) => entry.method === 'Runtime.evaluate'), 'commands reached the preview debugger');
});
