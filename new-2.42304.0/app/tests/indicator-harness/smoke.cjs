const fs = require("node:fs");
fs.writeFileSync(__dirname + "/smoke-ran.txt", `pid ${process.pid}\n`);
const { app } = require("electron");
app.whenReady().then(() => {
  fs.appendFileSync(__dirname + "/smoke-ran.txt", "ready\n");
  app.quit();
});
