// Diagnostic variant of run.cjs: writes a file log at each step so a GUI-subsystem Electron process can be debugged.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const logPath = path.join(__dirname, "debug-run.log");
const log = (...parts) => fs.appendFileSync(logPath, `${new Date().toISOString()} ${parts.map(String).join(" ")}\n`);
fs.writeFileSync(logPath, "");

process.on("uncaughtException", (error) => { log("uncaught", error?.stack ?? error); app.exit(3); });
process.on("unhandledRejection", (error) => { log("rejection", error?.stack ?? error); app.exit(4); });

const url = process.argv[2];
log("start", JSON.stringify(process.argv));

app.whenReady().then(async () => {
  log("ready");
  const win = new BrowserWindow({ width: 1000, height: 500, show: false, webPreferences: { contextIsolation: true, sandbox: false } });
  log("window");
  win.webContents.on("did-fail-load", (_e, code, desc) => log("fail-load", code, desc));
  win.webContents.on("render-process-gone", (_e, details) => log("gone", JSON.stringify(details)));
  win.webContents.on("console-message", (event) => log("console", event.level, String(event.message).slice(0, 300)));
  try {
    await win.loadURL(url);
    log("loaded");
  } catch (error) {
    log("load-error", error?.stack ?? error);
  }
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    try { ready = await win.webContents.executeJavaScript("!!window.__harness", true); } catch (error) { log("probe-wait-error", String(error).slice(0, 200)); }
    if (!ready) await new Promise((r) => setTimeout(r, 250));
  }
  log("harness-ready", ready);
  if (!ready) { app.quit(); return; }
  for (const phase of ["streaming", "tool", "tool2", "longcmd", "held", "released", "stopping", "error", "done", "newturn"]) {
    await win.webContents.executeJavaScript(`window.__harness.setPhase(${JSON.stringify(phase)})`, true);
    await new Promise((r) => setTimeout(r, 600));
    const probe = await win.webContents.executeJavaScript("window.__harness.probe()", true);
    log("probe", phase, JSON.stringify(probe));
  }
  log("done");
  app.quit();
});
