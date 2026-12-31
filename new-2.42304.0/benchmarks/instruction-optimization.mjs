#!/usr/bin/env node
// Deterministic local benchmark for prompt/context optimization. It never calls a provider
// and never reads project files: use it in CI to catch regressions in deduplication and
// oversized tool-output handling before measuring provider accuracy separately.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { compileSections, compactToolText, estimateTokens } = require('../app/electron/prompt-budget.cjs');

const duplicateSections = Array.from({ length: 8 }, (_, index) => ({ source: `section-${index}`, text: index % 2 ? 'Shared project rule: run tests before completion.' : `Unique rule ${index}.` }));
const compiled = compileSections(duplicateSections);
const largeOutput = Array.from({ length: 12000 }, (_, index) => `log line ${index}: unchanged diagnostic output`).join('\n');
const compacted = compactToolText(largeOutput);

const report = {
  prompt: { inputSections: duplicateSections.length, outputSections: compiled.sections.length, estimatedTokens: compiled.estimatedTokens, removedDuplicateSections: duplicateSections.length - compiled.sections.length },
  toolOutput: { originalTokens: estimateTokens(largeOutput), outputTokens: estimateTokens(compacted.text), compacted: compacted.compacted, omittedLines: compacted.omittedLines ?? 0 },
};

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
