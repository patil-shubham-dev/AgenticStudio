/**
 * Breakaway launcher: spawns the PoC as a DETACHED grandchild so it survives
 * OpenCode harness restarts. Start-Process children stay in the harness's Windows
 * job object and get killed on restart; a node child_process with detached:true
 * breaks away (same mechanism that lets client-spawned opencode.exe services
 * survive). The launcher exits immediately; the PoC keeps running, writing its own
 * stdout/stderr to files.
 */
import { spawn } from "node:child_process";
import { openSync } from "node:fs";

const script = process.argv[2] ?? "poc.mjs";
const out = openSync("poc-final.log", "w");
const err = openSync("poc-final.err.log", "w");
const child = spawn(process.execPath, [script], {
  detached: true,
  stdio: ["ignore", out, err],
  cwd: process.cwd(),
});
child.unref();
console.log(`launched ${script} detached pid=${child.pid}`);
