import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changedOutputs, deliverableId, deliverableRecords, isContained, outputSnapshot } from '../electron/cowork-runtime/deliverables.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-deliverables-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outputs = path.join(root, 'outputs');
  fs.mkdirSync(path.join(outputs, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(outputs, 'a.txt'), 'one');
  fs.writeFileSync(path.join(outputs, 'nested', 'b.txt'), 'two');
  fs.writeFileSync(path.join(root, 'outside.txt'), 'secret');
  return { root, outputs };
}

test('deliverables stay inside the task output folder', t => {
  const { root, outputs } = fixture(t);
  assert.equal(isContained(outputs, path.join(outputs, 'a.txt')), true);
  assert.equal(isContained(outputs, path.join(outputs, 'nested', 'b.txt')), true);
  assert.equal(isContained(outputs, path.join(root, 'outside.txt')), false);
  assert.equal(isContained(outputs, path.resolve(outputs, '..', 'outside.txt')), false);
  assert.equal(isContained(outputs, outputs), false);

  const baseline = outputSnapshot(root);
  assert.deepEqual([...baseline.keys()].sort(), [path.join(outputs, 'a.txt'), path.join(outputs, 'nested', 'b.txt')].sort());
  assert.deepEqual(changedOutputs(root, new Map()).sort((a, b) => a.path.localeCompare(b.path)), [
    { path: path.join(outputs, 'a.txt'), title: 'a.txt' },
    { path: path.join(outputs, 'nested', 'b.txt'), title: 'b.txt' },
  ]);
  fs.writeFileSync(path.join(outputs, 'a.txt'), 'changed');
  assert.deepEqual(changedOutputs(root, baseline), [{ path: path.join(outputs, 'a.txt'), title: 'a.txt' }]);
});

test('deliverable records keep a stable id while the file changes', t => {
  const { root } = fixture(t);
  const records = deliverableRecords(root, new Map());
  assert.deepEqual(records.map((record) => record.relative), ['a.txt', 'nested/b.txt']);
  assert.deepEqual(records.map((record) => record.id), [deliverableId('a.txt'), deliverableId('nested/b.txt')]);
  assert.equal(records[0].title, 'a.txt');
  assert.equal(records[1].path, path.join(root, 'outputs', 'nested', 'b.txt'));
  assert.equal(records[0].size, 3);

  fs.writeFileSync(path.join(root, 'outputs', 'a.txt'), 'changed');
  const current = outputSnapshot(root);
  const changed = deliverableRecords(root, current);
  assert.deepEqual(changed, []);
  current.set(path.join(root, 'outputs', 'a.txt'), '3:0');
  const rewritten = deliverableRecords(root, current);
  assert.deepEqual(rewritten.map((record) => record.id), [deliverableId('a.txt')]);
  assert.equal(rewritten[0].size, 7);
});

test('deliverables skip linked files and linked output folders', t => {
  const { root, outputs } = fixture(t);
  let linked = false;
  try {
    fs.symlinkSync(path.join(root, 'outside.txt'), path.join(outputs, 'link.txt'), 'file');
    fs.symlinkSync(root, path.join(outputs, 'escape'), 'junction');
    linked = true;
  } catch (error) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
  }
  const snapshot = outputSnapshot(root);
  assert.equal(snapshot.has(path.join(outputs, 'link.txt')), false);
  assert.equal([...snapshot.keys()].some(file => file.includes('escape')), false);
  if (linked) assert.equal([...snapshot.values()].some(value => value.startsWith('6:')), false);
});

test('deliverables refuse a linked output root', t => {
  const { root, outputs } = fixture(t);
  const moved = path.join(root, 'real-outputs');
  fs.renameSync(outputs, moved);
  try {
    fs.symlinkSync(moved, outputs, 'junction');
  } catch (error) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error;
    return;
  }
  assert.equal(outputSnapshot(root).size, 0);
});
