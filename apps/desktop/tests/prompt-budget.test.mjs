import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { compileSections, compactToolText, estimateTokens } = require('../electron/prompt-budget.cjs');
const { indexSkills, selectSkills } = require('../electron/skill-index.cjs');

test('prompt compiler removes duplicate sections and respects a hard budget', () => {
  const result = compileSections([{ source: 'a', text: 'Alpha' }, { source: 'duplicate', text: ' alpha ' }, { source: 'b', text: 'Beta' }], { maxChars: 8 });
  assert.match(result.text, /^Alpha/);
  assert.equal(result.truncated, true);
  assert.equal(estimateTokens(result.text), 2);
});

test('tool output compaction preserves both ends and labels omission', () => {
  const value = Array.from({ length: 5000 }, (_, index) => `line-${index}`).join('\n');
  const result = compactToolText(value, { maxChars: 1000 });
  assert.equal(result.compacted, true);
  assert.match(result.text, /line-0/);
  assert.match(result.text, /line-4999/);
  assert.match(result.text, /tool output compacted/);
});

test('skill index keeps metadata only and selects relevant skills', () => {
  const index = indexSkills([{ name: 'pdf', description: 'Create and inspect PDF documents', path: 'pdf/SKILL.md' }, { name: 'web', description: 'Browse web pages' }, { name: 'pdf', description: 'duplicate' }, { name: 'off', enabled: false }]);
  assert.equal(index.length, 2);
  assert.equal(index[0].terms instanceof Set, true);
  assert.deepEqual(selectSkills(index, 'inspect PDF documents', { limit: 1 }).map((skill) => skill.name), ['pdf']);
});
