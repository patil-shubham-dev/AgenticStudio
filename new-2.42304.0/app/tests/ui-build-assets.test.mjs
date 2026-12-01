import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { hasPreparedUiFallback, PREPARED_UI_FALLBACK_FILES } from "../scripts/ui-build-assets.mjs";

test("prepared UI fallback requires every non-empty build asset", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "openclaude-ui-assets-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  assert.equal(await hasPreparedUiFallback(root), false);
  for (const relative of PREPARED_UI_FALLBACK_FILES) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "fixture");
  }
  assert.equal(await hasPreparedUiFallback(root), true);
  await fs.writeFile(path.join(root, PREPARED_UI_FALLBACK_FILES[0]), "");
  assert.equal(await hasPreparedUiFallback(root), false);
});
