import { chromium } from "../../tools/node_modules/playwright/index.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
// macOS-only icon build: renders the same Agentic Studio SVG generate-icon.mjs
// uses, then lets sips/iconutil produce the .icns the mac packager expects.
const root = path.resolve(import.meta.dirname, "../build");
await fs.mkdir(path.join(root, "icon.iconset"), { recursive: true });
const svg = await fs.readFile(new URL("../assets/openclaude-icon.svg", import.meta.url), "utf8");
await fs.writeFile(path.join(root, "icon.svg"), svg);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1024, height: 1024 },
    deviceScaleFactor: 1,
  });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:1024px;height:1024px}</style>${svg}`,
  );
  await page.screenshot({
    path: path.join(root, "icon.png"),
    omitBackground: true,
  });
} finally {
  await browser.close();
}
for (const size of [16, 32, 128, 256, 512])
  for (const scale of [1, 2])
    execFileSync(
      "sips",
      [
        "-z",
        String(size * scale),
        String(size * scale),
        path.join(root, "icon.png"),
        "--out",
        path.join(
          root,
          `icon.iconset/icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`,
        ),
      ],
      { stdio: "ignore" },
    );
execFileSync("iconutil", [
  "-c",
  "icns",
  path.join(root, "icon.iconset"),
  "-o",
  path.join(root, "icon.icns"),
]);
console.log("Created Agentic Studio app icon.");
