import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../vite.config.js";

// Rollup hands plugins absolute module ids. On Windows those ids use
// backslashes, while vite.config.js's worker checks are written against Vite's
// POSIX ids; the recorder silently matched nothing and the build died at chunk
// emission with "Both syntax worker production graphs must be observed".
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const recordWorker = config.worker.plugins().find(plugin => plugin.name === "record-highlight-worker");

const chunkFor = (entry, modules) => ({
  type: "chunk",
  isEntry: true,
  facadeModuleId: join(appDir, entry),
  fileName: "assets/chunk.js",
  code: "",
  modules: Object.fromEntries(modules.map(id => [join(appDir, id), {}])),
});

test("the worker recorder recognises entries by Vite's POSIX ids on every host", () => {
  assert.ok(recordWorker, "vite.config.js keeps the worker graph recorder");
  assert.throws(
    () => recordWorker.generateBundle({}, {
      entry: chunkFor("src/word-diff-worker.mjs", [
        "src/word-diff-model.mjs",
        "src/word-diff-worker.mjs",
        "src/word-diff-model.mjs".replace("word-diff-model", "unexpected"),
      ]),
    }),
    /Unexpected word diff worker dependency graph/,
    "a mismatched word-diff graph is rejected, not silently skipped",
  );
});

test("a syntax worker entry that misses its grammars is rejected by name", () => {
  assert.throws(
    () => recordWorker.generateBundle({}, {
      entry: chunkFor("src/highlight-worker.mjs", [
        "src/highlight-engine.mjs",
        "src/highlight-worker.mjs",
      ]),
    }),
    /missing .+\.mjs/,
    "the settled worker must be inspected as src/highlight-worker.mjs",
  );
});
