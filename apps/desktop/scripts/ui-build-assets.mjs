import fs from "node:fs/promises";
import path from "node:path";

// These files are the minimum prepared UI output needed to build from the
// checked-in generated components when the optional extraction snapshot is not
// present on a developer machine.
export const PREPARED_UI_FALLBACK_FILES = Object.freeze([
  "public/assets/v1/c3fde7009-BH42YUtA.css",
  "public/assets/v1/ce598b86c-CctVJsaN.css",
  "public/assets/v1/c6a992d55-sXiDGMFQ.css",
  "public/assets/v1/shared-styles-Bl9zqrv-.css",
  "public/assets/v1/shared-frame-CegduNQ2.css",
  "public/assets/v1/c25011d97-Dg-b7-mk.png",
  "public/reference/clawd-laptop.json",
  "public/reference/lottie-player.js",
  "src/generated/icons.json",
  "src/generated/spark-thinking.json",
  "src/generated/mcp-empty.json",
]);

export async function hasPreparedUiFallback(root, { stat = fs.stat } = {}) {
  for (const relative of PREPARED_UI_FALLBACK_FILES) {
    try {
      const info = await stat(path.join(root, relative));
      if (!info.isFile() || info.size === 0) return false;
    } catch {
      return false;
    }
  }
  return true;
}
