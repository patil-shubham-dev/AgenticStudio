import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { policyForCore } = createRequire(import.meta.url)('../electron/instruction-policy.cjs');

test('instruction policy keeps clone prompt ownership and defers full skill text', () => {
  const opencode = policyForCore({ engine: 'opencode' });
  assert.deepEqual(opencode, {
    core: 'opencode',
    promptOwner: 'agentic-studio',
    nativePromptSuppressed: true,
    skills: { catalog: 'metadata', load: 'on-demand', fullText: 'explicit-invocation' },
  });
  assert.equal(policyForCore('deepseek').nativePromptSuppressed, false);
});
