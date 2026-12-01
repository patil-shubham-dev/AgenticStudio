// Electron runner for the indicator lifecycle harness (indicator-harness.html).
//
// Drives the phase timeline against a running vite dev server, polls window.__harness.probe() in the page, captures a
// few screenshots, and writes every observation plus browser console output to a JSON file for analysis.
//
// Usage (from app/):
//   npx vite --port 4319            (in one shell)
//   npx electron tests/indicator-harness/run.cjs http://127.0.0.1:4319/indicator-harness.html <out.json> [shotsDir]
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const url = process.argv[2];
const outPath = process.argv[3] || path.join(__dirname, "probe-out.json");
const shotsDir = process.argv[4] || null;
if (!url) {
  console.error("usage: electron run.cjs <url> [out.json] [shotsDir]");
  process.exit(2);
}

// timeline: [atMs, action] — action is a harness call name + args
const TIMELINE = [
  [0, ["setPhase", "streaming"]],
  [3000, ["setPhase", "tool"]],
  [3000, ["setPhase", "tool2"]],
  [3000, ["setPhase", "longcmd"]],
  [2500, ["setPhase", "held"]],
  [2500, ["setPhase", "released"]],
  [2500, ["setPhase", "stopping"]],
  [2000, ["setPhase", "error"]],
  [2500, ["setPhase", "done"]],
  [2000, ["setPhase", "newturn"]],
  [3000, ["setMounted", false]],
  [1500, ["setMounted", true]],
  [3000, ["setPhase", "done"]],
];
const SHOT_AT = [2500, 6000, 9500, 14000, 16500, 20500];
const POLL_MS = 250;

const observations = [];
const consoleMessages = [];
const pageErrors = [];
let win;

function log(...args) {
  console.log(...args);
}

async function poll() {
  try {
    const probe = await win.webContents.executeJavaScript("window.__harness && window.__harness.probe()", true);
    observations.push(probe ?? { error: "no harness" });
  } catch (error) {
    observations.push({ error: String(error) });
  }
}

async function shoot(n, startedAt) {
  if (!shotsDir) return;
  try {
    fs.mkdirSync(shotsDir, { recursive: true });
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(shotsDir, `shot-${String(n).padStart(2, "0")}-${Date.now() - startedAt}ms.png`), image.toPNG());
  } catch (error) {
    pageErrors.push(`screenshot ${n}: ${String(error)}`);
  }
}

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1000, height: 500, show: false, webPreferences: { contextIsolation: true, sandbox: false } });
  win.webContents.on("console-message", (_e, level, message, line, sourceId) => {
    consoleMessages.push({ level, message: String(message).slice(0, 500), line, source: String(sourceId ?? "").slice(0, 200) });
  });
  win.webContents.on("did-fail-load", (_e, code, desc) => pageErrors.push(`did-fail-load ${code} ${desc}`));
  win.webContents.on("render-process-gone", (_e, details) => pageErrors.push(`render-process-gone ${JSON.stringify(details)}`));

  try {
    await win.loadURL(url);
  } catch (error) {
    pageErrors.push(`loadURL: ${String(error)}`);
  }

  // wait for the harness module to boot
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    try {
      ready = await win.webContents.executeJavaScript("!!window.__harness", true);
    } catch {
      /* keep waiting */
    }
    if (!ready) await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) {
    pageErrors.push("window.__harness never appeared");
    finish();
    return;
  }

  const startedAt = Date.now();
  const steps = [];
  let shotIndex = 0;
  const endAt = TIMELINE.reduce((max, [at]) => Math.max(max, at), 0) + 3500;

  await new Promise((resolve) => {
    const tick = async () => {
      const elapsed = Date.now() - startedAt;
      for (const [at, [fn, arg]] of TIMELINE) {
        if (at <= elapsed && !steps.includes(`${at}:${fn}:${arg}`)) {
          steps.push(`${at}:${fn}:${arg}`);
          try {
            await win.webContents.executeJavaScript(`window.__harness.${fn}(${JSON.stringify(arg)})`, true);
            observations.push({ t: Math.round(performance.now?.() ?? 0), action: `${fn}:${arg}` });
          } catch (error) {
            observations.push({ action: `${fn}:${arg}`, error: String(error) });
          }
        }
      }
      while (shotIndex < SHOT_AT.length && SHOT_AT[shotIndex] <= elapsed) {
        await shoot(shotIndex + 1, startedAt);
        shotIndex += 1;
      }
      await poll();
      if (elapsed >= endAt) {
        while (shotIndex < SHOT_AT.length) {
          await shoot(shotIndex + 1, startedAt);
          shotIndex += 1;
        }
        resolve();
        return;
      }
      setTimeout(tick, POLL_MS);
    };
    tick();
  });

  finish();
});

function finish() {
  const report = { url, startedAt: new Date().toISOString(), observations, consoleMessages, pageErrors };
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  log(`wrote ${outPath} (${observations.length} observations, ${consoleMessages.length} console messages, ${pageErrors.length} errors)`);
  app.quit();
}
