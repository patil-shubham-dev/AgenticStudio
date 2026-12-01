// Focused indicator lifecycle probe: waits for the clay sprite sheets, then drives mark handoff and remount
// transitions while polling the DOM. Writes JSON lines to lifecycle.log.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const logPath = path.join(__dirname, "lifecycle.log");
const log = (...parts) => fs.appendFileSync(logPath, `${new Date().toISOString()} ${parts.map(String).join(" ")}\n`);
fs.writeFileSync(logPath, "");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 400, show: true, webPreferences: { contextIsolation: true, sandbox: false } });
  win.webContents.on("console-message", (event) => log("console", event.level, String(event.message).slice(0, 300)));
  await win.loadURL(process.argv[2]);
  for (let i = 0; i < 80; i++) {
    const ready = await win.webContents.executeJavaScript("!!window.__harness", true).catch(() => false);
    if (ready) break;
    await sleep(250);
  }
  const set = (phase) => win.webContents.executeJavaScript(`window.__harness.setPhase(${JSON.stringify(phase)})`, true);
  const probe = () => win.webContents.executeJavaScript("window.__harness.probe()", true);

  await set("streaming");
  let waited = 0;
  let first = await probe();
  while (!first.strips?.length && waited < 10000) { await sleep(250); waited += 250; first = await probe(); }
  log("sheets", JSON.stringify({ waited, mark: first.mark, strips: first.strips?.length, anims: first.anims }));

  const watch = async (label, ms = 1600) => {
    for (let t = 0; t <= ms; t += 100) {
      const p = await probe();
      log("poll", label, t, JSON.stringify({ mark: p.mark, dot: p.dot, strips: p.strips?.length ?? 0, anims: p.anims, working: p.working, quiet: p.quiet }));
      await sleep(100);
    }
  };

  await set("tool"); await watch("tool");
  await set("tool2"); await watch("tool2");
  // Handoff: the working line goes quiet (tool row holds the mark), then comes back.
  await set("held"); await watch("held", 800);
  await set("released"); await watch("released", 2000);
  // End of turn and a new one: the mark unmounts and remounts from the dot.
  await set("done"); await watch("done", 500);
  await set("newturn"); await watch("newturn", 2000);
  // Unmount the whole line and remount on a running turn.
  await win.webContents.executeJavaScript("window.__harness.setMounted(false)", true);
  await sleep(700);
  await win.webContents.executeJavaScript("window.__harness.setMounted(true)", true);
  await watch("remounted", 2000);
  app.quit();
});
