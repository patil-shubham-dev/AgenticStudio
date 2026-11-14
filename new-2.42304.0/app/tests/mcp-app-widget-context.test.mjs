import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// R4i-mcp MC1 (the widgets' model context): the host keeps what an MCP App widget shared with the model when the
// user last sent a message (mcp-app:tool-states), the next message names those widgets in a <widget_context_hint>
// (B5tintml Wx) and the model reads a widget's state with the read_widget_context app tool (BPh06o4s r).
//
// No frame, no server, no port, no process.
const require = createRequire(import.meta.url);
const app = path.resolve(import.meta.dirname, '..');
const host = require('../electron/mcp-apps-host.cjs');
const { tools, group } = await import('../electron/agent-tools/widget-context.mjs');
const read = file => fs.readFileSync(path.join(app, file), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;

const sessions = new Set(['s1']);
const makeHost = () => host.createMcpAppsHost({ client: () => null, session: id => (sessions.has(id) ? { id, cwd: '/work' } : null),
  ownServerName: () => 'code_desktop' });

const STATES = [{ tool_name: 'mcp__visualize__show_widget', content: [{ type: 'text', text: 'Chart of Q3: 42' }] }];

test('the hint names the widgets that shared something, in the text the core receives', async () => {
  const bridge = makeHost();
  // Nothing shared yet: the message the core receives is the user's, unchanged.
  assert.equal(bridge.hintWidgetContext('s1', 'hello'), 'hello');
  assert.deepEqual(bridge.hintWidgetContext('s1', [{ type: 'text', text: 'hello' }]), [{ type: 'text', text: 'hello' }]);

  await bridge.call('mcp-app:tool-states', { sessionId: 's1', toolStates: STATES });
  const hinted = bridge.hintWidgetContext('s1', 'hello');
  assert.match(hinted, /^hello\n\n<widget_context_hint>/);
  assert.match(hinted, /mcp__visualize__show_widget/);
  // The tool the model calls is named by the app's own server (officially mcp__ccd_session__read_widget_context).
  assert.match(hinted, /mcp__code_desktop__read_widget_context/);
  // Another session's widgets are never named in this one's message.
  assert.equal(bridge.hintWidgetContext('s2', 'hello'), 'hello');
});

test('the hint goes at the end of the first text part, and leaves the other parts alone', async () => {
  const bridge = makeHost();
  await bridge.call('mcp-app:tool-states', { sessionId: 's1', toolStates: STATES });
  const input = [
    { type: 'text', text: 'what does the chart say?', text_elements: [{ start: 0, end: 4 }] },
    { type: 'text', text: 'Additional workspace directories for this task:\n/work' },
    { type: 'image', data: 'AAAA', media_type: 'image/png' },
  ];
  const hinted = bridge.hintWidgetContext('s1', input);
  assert.match(hinted[0].text, /^what does the chart say\?\n\n<widget_context_hint>/);
  assert.deepEqual(hinted[0].text_elements, [{ start: 0, end: 4 }], 'the mention ranges before the hint stay valid');
  assert.equal(hinted[1].text, input[1].text, 'the other text part is untouched');
  assert.deepEqual(hinted[2], input[2]);
  assert.equal(input[0].text, 'what does the chart say?', 'the message the renderer sent is not changed');
  // A message with no text part has nothing to name the widgets in.
  assert.deepEqual(bridge.hintWidgetContext('s1', [{ type: 'image', data: 'AAAA', media_type: 'image/png' }]),
    [{ type: 'image', data: 'AAAA', media_type: 'image/png' }]);
});

test('read_widget_context gives the model what the widget shared', async () => {
  const bridge = makeHost();
  await bridge.call('mcp-app:tool-states', { sessionId: 's1', toolStates: STATES });
  const answer = bridge.readWidgetContext('s1', 'mcp__visualize__show_widget');
  assert.deepEqual(answer, { content: [{ type: 'text', text: 'Chart of Q3: 42' }] });
  // A tool name no widget used is refused with the widgets that did share something.
  const refused = bridge.readWidgetContext('s1', 'mcp__x__y');
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /No widget context available for tool 'mcp__x__y'/);
});

test('the app tool reads the widget context of its own session', async () => {
  assert.equal(group, 'widget');
  assert.equal(tools.length, 1);
  const tool = tools[0];
  assert.equal(tool.name, 'read_widget_context');
  assert.deepEqual(tool.inputSchema.required, ['tool_name']);
  const bridge = makeHost();
  await bridge.call('mcp-app:tool-states', { sessionId: 's1', toolStates: STATES });
  const seen = [];
  const answer = await tool.handler({ tool_name: 'mcp__visualize__show_widget' }, {
    widgetContext: { read: (toolName) => { seen.push(toolName); return bridge.readWidgetContext('s1', toolName); } },
  });
  assert.deepEqual(seen, ['mcp__visualize__show_widget']);
  assert.deepEqual(answer, { content: [{ type: 'text', text: 'Chart of Q3: 42' }] });
  // Without the host's service the tool says so instead of guessing.
  await assert.rejects(() => tool.handler({ tool_name: 'x' }, {}), /Widget context isn't available/);
});

test('main.cjs: the hint goes into the message of a turn, and the tool is served', () => {
  const main = read('electron/main.cjs');
  assert.equal(count(main, 'agentTools.provide("widgetContext"'), 1);
  assert.equal(count(main, 'mcpAppsHost.hintWidgetContext(params.threadId, params.input)'), 1);
  // The hint is only part of a turn the core starts, never of another request.
  assert.match(main, /if \(p\.method === "turn\/start" && typeof params\.threadId === "string"\) params\.input = mcpAppsHost\.hintWidgetContext/);
  const bridge = require('../electron/mcp-apps-host.cjs');
  assert.equal(typeof bridge.createMcpAppsHost({ client: () => null, session: () => null }).hintWidgetContext, 'function');
});

test('the ACP bridge lists the tool, so agents that name tools one by one keep it', () => {
  const names = fs.readFileSync(path.join(app, '../harness/packages/acp-bridge/src/app-tools.js'), 'utf8');
  assert.equal(count(names, "'read_widget_context'"), 1);
});
