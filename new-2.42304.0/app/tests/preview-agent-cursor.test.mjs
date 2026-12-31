import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { AGENT_ACTIVITY_VISIBLE_MS, agentActivityLive, agentActivityStatus, previewAgentState } from '../src/preview-model.mjs';

const require = createRequire(import.meta.url);
const { previewAgentCursorScript } = require('../electron/preview-agent-cursor.cjs');

test('Preview agent cursor renders an isolated, click-through pointer with working glow', () => {
  const script = previewAgentCursorScript({ x: 120.5, y: 88, action: 'Click', active: true, pulse: true });
  assert.match(script, /__agentic_studio_preview_cursor__/);
  assert.match(script, /aspc-spark/);
  assert.match(script, /pointer-events:none/);
  assert.match(script, /data-active/);
  assert.match(script, /data-pulse/);
  assert.match(script, /aspc-breathe/);
  assert.match(script, /aspc-glow/);
  assert.match(script, /adoptedStyleSheets/);
  assert.match(script, /replaceSync/);
  assert.match(script, /fill:#16181d/);
  assert.match(script, /stroke:#fff/);
  assert.match(script, /120\.5/);
  assert.match(script, /88/);
  assert.doesNotThrow(() => new Function(script));
});

test('Preview agent cursor leaves a short-lived pointer after an action completes', () => {
  const script = previewAgentCursorScript({ x: 12, y: 24, action: 'Type', active: false, pulse: false });
  assert.match(script, /setTimeout/);
  assert.match(script, /2200/);
  assert.match(script, /data-visible/);
});

test('Preview agent cursor distinguishes working, completed and failed states', () => {
  const working = previewAgentCursorScript({ x: 10, y: 20, action: 'Click', kind: 'click', active: true, pulse: true });
  assert.match(working, /const state = "working"/);
  assert.match(working, /root\.dataset\.state = state/);

  const done = previewAgentCursorScript({ x: 1, y: 2, action: 'Type', kind: 'type', active: false });
  assert.match(done, /const state = "complete"/);
  assert.match(done, /#4f9d69/);

  const failed = previewAgentCursorScript({ x: 1, y: 2, action: 'Click', active: false, failed: true });
  assert.match(failed, /const state = "failed"/);
  assert.match(failed, /#e5534b/);
});

test('Preview agent cursor glides and surfaces interaction-specific cues', () => {
  const script = previewAgentCursorScript({ x: 3, y: 4, action: 'Scroll', kind: 'scroll', active: true });
  assert.match(script, /transition:transform \.26s/);
  assert.match(script, /root\.dataset\.glide = "true"/);
  for (const kind of ['type', 'press', 'fill', 'scroll', 'wheel', 'drag']) {
    assert.ok(script.includes(`data-kind=\\"${kind}\\"`), `missing cue for ${kind}`);
  }
  assert.match(script, /aspc-keys/);
  assert.match(script, /aspc-scroll/);
  assert.match(script, /aspc-ripple/);
  assert.match(script, /aspc-spin/);
});

test('Preview agent cursor sanitizes labels and kinds before injecting them into the page', () => {
  const script = previewAgentCursorScript({ x: 0, y: 0, action: 'Click "Save" </script>', kind: 'click";alert(1)//', active: true });
  assert.doesNotThrow(() => new Function(script));
  assert.ok(script.includes('Click \\"Save\\" </script>'));
  assert.match(script, /const kind = "clickalert1"/);
  assert.doesNotMatch(script, /alert\(1\)/);
});

test('Preview agent cursor respects reduced motion and high contrast', () => {
  const script = previewAgentCursorScript({ x: 5, y: 6, action: 'Click', active: true });
  assert.match(script, /prefers-reduced-motion:reduce/);
  assert.match(script, /transition:none !important/);
  assert.match(script, /forced-colors:active/);
  assert.match(script, /CanvasText/);
});

test('Preview activity state stays visible through work and lingers briefly after completion', () => {
  const started = 1000;
  assert.equal(agentActivityLive(null, started), false);
  assert.equal(agentActivityLive({ active: true, at: started - 99999 }, started), true);
  assert.equal(agentActivityStatus({ active: true, at: started }, started + 99999), 'working');
  assert.equal(agentActivityStatus({ active: false, at: started }, started), 'complete');
  assert.equal(agentActivityStatus({ active: false, at: started, failed: true }, started), 'failed');
  assert.equal(agentActivityStatus({ active: false, at: started }, started + AGENT_ACTIVITY_VISIBLE_MS), null);
  assert.equal(agentActivityLive({ active: false, at: started }, started + AGENT_ACTIVITY_VISIBLE_MS), false);
  assert.equal(previewAgentState({ active: true, at: started }, null, started), 'working');
  assert.equal(previewAgentState({ active: true, at: started }, { status: 'waiting_user' }, started), 'takeover');
  assert.equal(previewAgentState({ active: false, at: started, failed: true }, { status: 'expired' }, started), 'failed');
});
