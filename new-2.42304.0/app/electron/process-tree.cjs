"use strict";
// Process helpers that differ on Windows, shared by every module that spawns or stops programs.
//
// killTree: macOS/Linux signal the process group (-pid) when the child was spawned detached, else the pid; Windows has
// neither groups nor signals (SIGTERM is TerminateProcess of that one process), so `taskkill /T /F` ends the whole tree
// (npm → node → vite, cmd → the program it ran), which nothing else would.
//
// windowsSpawn: what spawn() needs on Windows for a program named the way a Mac user names it. Node finds only
// .exe/.com on PATH by itself, and refuses .cmd/.bat without a shell (CVE-2024-27980, EINVAL), yet npm, npx, pnpm,
// yarn and every npm-installed CLI (codex, gemini, opencode…) are .cmd shims there. The name is resolved through
// PATH × PATHEXT; a .cmd/.bat runs under `cmd.exe /d /s /c` with every argument escaped for cmd (the cross-spawn
// rules, double-escaped for node_modules\.bin shims, which re-expand their arguments once more).
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");

function killTree(pid, signal = "SIGTERM", { platform = process.platform, group = false, run = execFile } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (platform === "win32") {
    try { run("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {}); return true; } catch { return false; }
  }
  try { process.kill(group ? -pid : pid, signal); return true; }
  catch { try { process.kill(pid, signal); return true; } catch { return false; } }
}

const pathKey = (env) => Object.keys(env || {}).find((key) => key.toUpperCase() === "PATH") || "PATH";
const fileExists = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };

const CMD_SHIM = /"%(?:~dp0|dp0%)\\?([^"%]+)"\s*%\*/i;
const SH_SHIM = /exec\s+"\$basedir[\\/]([^"]+)"/i;

/**
 * The program an npm shim runs, resolved beside the shim: a `.cmd` shim (cmd-shim's `"%dp0%\node_modules\…" %*`) or
 * the extension-less POSIX shim npm writes when a package's bin is a native .exe (cmd-shim writes this form for
 * `@opencode/cli`, so `opencode` on Windows PATH is that file, not a .cmd). `{ file: null, stale: true }` when the
 * shim names a target that is gone, so discovery can skip a half-removed global package instead of reporting it
 * installed. null when the file isn't such a shim.
 */
function windowsShimTarget(shim, { read = (file) => fs.readFileSync(file, "utf8"), exists = fileExists } = {}) {
  if (typeof shim !== "string" || !shim) return null;
  const cmd = /\.(cmd|bat)$/i.test(shim);
  if (!cmd && path.win32.extname(shim)) return null;
  let text;
  try { text = String(read(shim)); } catch { return null; }
  const match = (cmd ? CMD_SHIM : SH_SHIM).exec(text);
  if (!match) return null;
  const file = path.win32.join(path.win32.dirname(shim), match[1].replace(/\//g, "\\"));
  if (!exists(file)) return { file: null, stale: true };
  return { file, node: !/\.(exe|com)$/i.test(file) };
}

/** The file a Windows command name runs (an absolute or relative path, or a name looked up on PATH with PATHEXT); null if none. */
function resolveWindowsCommand(command, { env = process.env, cwd = process.cwd(), exists = fileExists, read } = {}) {
  if (typeof command !== "string" || !command) return null;
  const exts = String(env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((ext) => ext.toLowerCase());
  const withExt = (base) => {
    if (path.win32.extname(base) && exists(base)) return base;
    const found = exts.map((ext) => base + ext).find(exists);
    if (found) return found;
    // Extension-less npm shims (the POSIX form) name the real program; a .js target needs a runner, so it is left to
    // core-manager's systemInstall (which knows to start it under Node), never returned as a bare command here.
    if (!path.win32.extname(base) && exists(base)) {
      const target = windowsShimTarget(base, read ? { exists, read } : { exists });
      if (target?.file && !target.node) return target.file;
    }
    return null;
  };
  if (/[\\/]/.test(command) || path.win32.isAbsolute(command)) return withExt(path.win32.resolve(cwd, command));
  for (const dir of String(env[pathKey(env)] || "").split(";").filter(Boolean)) {
    const found = withExt(path.win32.join(dir.trim().replace(/^"|"$/g, ""), command));
    if (found) return found;
  }
  return null;
}

const META = /([()\][%!^"`<>&|;, *?])/g;
function escapeArgument(arg, doubleEscape) {
  let value = `${arg}`;
  value = value.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  value = value.replace(/(?=(\\+?)?)\1$/, "$1$1");
  value = `"${value}"`.replace(META, "^$1");
  return doubleEscape ? value.replace(META, "^$1") : value;
}
const escapeCommand = (file) => file.replace(META, "^$1");

/**
 * spawn() arguments for `command args` on this host: unchanged off Windows; on Windows the resolved .exe, or
 * cmd.exe running the .cmd/.bat. Returns { command, args, options } (options gains windowsVerbatimArguments and
 * windowsHide for cmd.exe). A name that resolves to nothing is passed through, so spawn reports ENOENT as before.
 */
function windowsSpawn(command, args = [], options = {}, { platform = process.platform } = {}) {
  if (platform !== "win32") return { command, args, options };
  const env = options.env || process.env;
  const file = resolveWindowsCommand(command, { env, cwd: options.cwd || process.cwd() });
  if (!file) return { command, args, options: { windowsHide: true, ...options } };
  if (!/\.(cmd|bat)$/i.test(file)) return { command: file, args, options: { windowsHide: true, ...options } };
  const shim = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file);
  const line = [escapeCommand(path.win32.normalize(file)), ...args.map((arg) => escapeArgument(arg, shim))].join(" ");
  return { command: env.ComSpec || env.COMSPEC || "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`],
    options: { windowsHide: true, ...options, windowsVerbatimArguments: true } };
}

module.exports = { killTree, resolveWindowsCommand, windowsShimTarget, windowsSpawn, escapeArgument };
