// One-off diagnosis: load the harness, then exercise the sprite-sheet import and report what the page sees.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const logPath = path.join(__dirname, "sheet-debug.log");
const log = (...parts) => fs.appendFileSync(logPath, `${new Date().toISOString()} ${parts.map(String).join(" ")}\n`);
fs.writeFileSync(logPath, "");

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 400, show: false, webPreferences: { contextIsolation: true, sandbox: false } });
  win.webContents.on("console-message", (event) => log("console", event.level, String(event.message).slice(0, 400)));
  await win.loadURL(process.argv[2]);
  for (let i = 0; i < 60; i++) {
    const ready = await win.webContents.executeJavaScript("!!window.__harness", true).catch(() => false);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  await win.webContents.executeJavaScript("window.__harness.setPhase('streaming')", true);
  await new Promise((r) => setTimeout(r, 3000));
  log("probe", JSON.stringify(await win.webContents.executeJavaScript("window.__harness.probe()", true)));
  const imported = await win.webContents.executeJavaScript(`
    import('/src/generated/working-line/c8677db5f-CJKAHncR.js').then(
      (m) => ({ ok: true, urls: Object.keys(m.SHEET_URLS ?? {}).slice(0, 5), frame: m.SHEET_FRAME }),
      (e) => ({ ok: false, error: String(e && (e.stack || e.message || e)) }),
    )
  `, true).catch((e) => ({ evalError: String(e) }));
  log("import", JSON.stringify(imported));
  const decoded = await win.webContents.executeJavaScript(`
    Promise.all(Object.entries((await import('/src/generated/working-line/c8677db5f-CJKAHncR.js')).SHEET_URLS).slice(0, 6).map(
      ([key, url]) => fetch(url).then((r) => [key, r.status, r.headers.get('content-type')], (e) => [key, 'ERR', String(e)]),
    ))
  `, true).catch((e) => ({ evalError: String(e) }));
  log("fetch", JSON.stringify(decoded));
  const resources = await win.webContents.executeJavaScript(`
    performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /c8677|webp|working-line/.test(n)).slice(0, 30)
  `, true);
  log("resources", JSON.stringify(resources));
  app.quit();
});
