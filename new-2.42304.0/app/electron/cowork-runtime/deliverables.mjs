import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_DEPTH = 4;
const MAX_FILES = 500;

export function isContained(root, file) {
  const relative = path.relative(path.resolve(root), path.resolve(file));
  return relative.length > 0 && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// Only the task's dedicated output folder, bounded and without following
// links. A deliverable must resolve inside the folder the task actually wrote
// to: junctions and symlinks are skipped rather than treated as ordinary files.
export function outputSnapshot(cwd) {
  const files = new Map();
  const requestedRoot = path.join(cwd, 'outputs');
  let root;
  try {
    if (fs.lstatSync(requestedRoot).isSymbolicLink()) return files;
    root = fs.realpathSync(requestedRoot);
    if (!fs.lstatSync(root).isDirectory()) return files;
  } catch {
    return files;
  }
  let visited = 0;
  function walk(directory, depth) {
    if (depth > MAX_DEPTH || visited >= MAX_FILES) return;
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (++visited > MAX_FILES) break;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(file, depth + 1);
      else if (entry.isFile()) {
        try {
          const real = fs.realpathSync(file);
          if (!isContained(root, real)) continue;
          const stat = fs.lstatSync(file);
          if (stat.isFile()) files.set(file, `${stat.size}:${stat.mtimeMs}`);
        } catch { /* A file may be removed while the task is ending. */ }
      }
    }
  }
  walk(root, 0);
  return files;
}

function relativeOutput(cwd, file) {
  return path.relative(path.resolve(cwd, 'outputs'), file).split(path.sep).join('/');
}

// The record's id names the file's path inside outputs, not a snapshot of its
// contents or a random turn id: the same deliverable keeps one identity while
// it is rewritten during a task. Callers scope ids to the task's record set.
export function deliverableId(relative) {
  return `deliverable-${crypto.createHash('sha256').update(String(relative)).digest('hex').slice(0, 24)}`;
}

// Changed files as stable records: id, path, title, relative path and the
// fingerprint that changed. A caller that already showed a card for an id can
// update it instead of adding a duplicate.
export function deliverableRecords(cwd, baseline) {
  const root = path.join(cwd, 'outputs');
  return [...outputSnapshot(cwd)]
    .filter(([file]) => isContained(root, file))
    .filter(([file, fingerprint]) => baseline.get(file) !== fingerprint)
    .map(([file, fingerprint]) => {
      const relative = relativeOutput(cwd, file);
      const [size, mtimeMs] = String(fingerprint).split(':');
      return { id: deliverableId(relative), path: file, title: path.basename(file), relative, size: Number(size), mtimeMs: Number(mtimeMs) };
    })
    .sort((left, right) => left.relative.localeCompare(right.relative));
}

export function changedOutputs(cwd, baseline) {
  return deliverableRecords(cwd, baseline).map(({ path: file, title }) => ({ path: file, title }));
}
