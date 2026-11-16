// Disposable Windows installer smoke test. It never touches an existing install or user data folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import identity from '../electron/app-identity.cjs';
import { installerFileName } from './win-installer.mjs';

if (process.platform !== 'win32') throw new Error('win-install-smoke.mjs must run on Windows.');
const packageJson = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));
const setup = process.argv[2] ? path.resolve(process.argv[2]) : path.join(path.resolve(import.meta.dirname, '..', '..', 'releases'), installerFileName(packageJson.version));
if (!fs.existsSync(setup)) throw new Error(`Installer not found: ${setup}. Run npm run package:win first.`);
const userData = path.join(process.env.APPDATA ?? '', identity.PRODUCT_NAME);
if (fs.existsSync(userData) && process.env.OPENCLAUDE_SMOKE_ALLOW_EXISTING_DATA !== '1') throw new Error(`Refusing smoke test because existing user data was found at ${userData}. Set OPENCLAUDE_SMOKE_ALLOW_EXISTING_DATA=1 only to verify preservation without deleting it.`);
// A running instance writes its own data (GPU caches, SQLite -wal sidecars) while the
// test runs, so later changes cannot be attributed to the installer. Refuse without an
// explicit opt-out; when the test is allowed to proceed on a busy machine, the verdict
// weakens to deletion-only.
const appRunning = (() => {
  const list = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${identity.EXE_NAME}`, '/FO', 'CSV', '/NH'], { windowsHide: true, encoding: 'utf8' });
  return list.toLowerCase().includes(identity.EXE_NAME.toLowerCase());
})();
if (appRunning && process.env.OPENCLAUDE_SMOKE_ALLOW_RUNNING_APP !== '1') throw new Error(`Refusing smoke test because ${identity.PRODUCT_NAME} is currently running; it rewrites its own data during the test, so the preservation verdict would be noise. Close it and rerun, or set OPENCLAUDE_SMOKE_ALLOW_RUNNING_APP=1 to accept a deletion-only data check.`);
const dataSnapshot = () => {
  if (!fs.existsSync(userData)) return null;
  const rows = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relative = path.relative(userData, full);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) { const stat = fs.statSync(full); rows.push(`${relative}|${stat.size}|${stat.mtimeMs}`); }
    }
  };
  walk(userData);
  return rows.sort().join('\n');
};
const dataBefore = dataSnapshot();
const rowsOf = (snapshot) => new Map((snapshot ?? '').split('\n').filter(Boolean).map((row) => [row.split('|')[0], row]));
const preview = (rows, cap = 10) => rows.slice(0, cap).map((row) => `  ${row.split('|')[0]}`).join('\n');
// What the smoke test may conclude about user data on this machine: a running
// OpenClaude Desktop rewrites its own cache files while the test runs, so only the
// destructive cases an uninstaller could cause are failures — a file gone, or one
// whose size changed. Rewrites and additions by the live app are reported, not failed.
const verifyUserDataUntouched = () => {
  const after = dataSnapshot();
  if (dataBefore === null) {
    if (after !== null) throw new Error(`Install or uninstall created user data at ${userData}:\n${preview((after ?? '').split('\n'))}`);
    console.log('no existing user data to preserve');
    return;
  }
  const before = rowsOf(dataBefore);
  const afterMap = rowsOf(after);
  const size = (row) => Number(row.split('|')[1]);
  const deleted = [...before.keys()].filter((key) => !afterMap.has(key));
  const resized = [...before].filter(([key, row]) => afterMap.has(key) && size(row) !== size(afterMap.get(key))).map(([key]) => key);
  const added = [...afterMap.keys()].filter((key) => !before.has(key));
  if (appRunning) {
    // The live instance resizes and rewrites its own files (GPU caches, SQLite -wal
    // sidecars); with it running, only a pre-existing file disappearing is evidence
    // of uninstaller damage.
    if (deleted.length) throw new Error(`Smoke uninstall deleted existing user data at ${userData}:\n${preview(deleted)}`);
    console.log(`user data deletion check passed with ${identity.PRODUCT_NAME} running: ${before.size} files preserved`
      + (resized.length ? `; ${resized.length} resized by the live app (e.g. ${resized.slice(0, 3).join(', ')})` : '')
      + (added.length ? `; ${added.length} added by the live app` : ''));
    return;
  }
  if (deleted.length || resized.length)
    throw new Error(`Smoke uninstall damaged existing user data at ${userData}\n  deleted (${deleted.length}):\n${preview(deleted)}\n  resized (${resized.length}):\n${preview(resized)}`);
  const rewritten = [...before].filter(([key, row]) => afterMap.has(key) && row !== afterMap.get(key)).map(([key]) => key);
  console.log(`user data untouched: ${before.size} files preserved`
    + (rewritten.length ? `; ${rewritten.length} rewritten by the running app (sizes and paths identical, e.g. ${rewritten.slice(0, 3).join(', ')})` : '')
    + (added.length ? `; ${added.length} added by the running app (e.g. ${added.slice(0, 3).join(', ')})` : ''));
};

// An NSIS uninstaller copies itself into %TEMP% and its launcher exits at once; the
// temp copy does the actual removal seconds later. Wait for the folder to disappear
// instead of trusting the exited launcher process.
async function waitForRemoval(target, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  while (fs.existsSync(target)) {
    if (Date.now() > deadline) return false;
    await delay(250);
  }
  return true;
}

// A fixed base directory keeps every smoke run under one path so a narrowly
// scoped real-time antivirus exclusion can cover the extraction; the random
// suffix still keeps runs from colliding. Clearing it first removes debris
// left behind by runs killed mid-extraction.
const smokeBase = path.join(os.tmpdir(), 'openclaude-smoke');
fs.rmSync(smokeBase, { recursive: true, force: true });
fs.mkdirSync(smokeBase, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(smokeBase, 'run-')));
const installDir = path.join(root, 'OpenClaude');
const appExe = path.join(installDir, identity.EXE_NAME);
const uninstaller = path.join(installDir, 'Uninstall.exe');
const startMenu = path.join(process.env.APPDATA ?? '', 'Microsoft\\Windows\\Start Menu\\Programs', identity.PRODUCT_NAME);
const desktopShortcut = path.join(process.env.USERPROFILE ?? '', 'Desktop', `${identity.PRODUCT_NAME}.lnk`);
const desktopShortcutBefore = fs.existsSync(desktopShortcut);
const uninstallKey = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${identity.PRODUCT_NAME}`;
const appKey = `HKCU\\Software\\${identity.PUBLISHER}\\${identity.PRODUCT_NAME}`;
const MARKER = '.openclaude-desktop';
const MARKER_BACKUP = '.openclaude-desktop.install';

/** One REG_SZ/DWORD value under HKCU, or null when the key/value is absent. */
const regValue = (key, name) => {
  try {
    const out = execFileSync('reg', ['query', key, '/v', name], { windowsHide: true, encoding: 'utf8' });
    return out.match(/REG_\w+\s+(.*)$/m)?.[1]?.trim() ?? null;
  } catch { return null; }
};
const regExists = (key) => {
  try { execFileSync('reg', ['query', key], { stdio: 'ignore', windowsHide: true }); return true; } catch { return false; }
};


// Windows sleeps the machine mid-run when nothing touches it, which wedges the
// installer's solid-compression stream on resume (observed twice: zero extraction
// progress and a process stuck in a non-terminatable kernel wait). The supported way
// to prevent that for one operation is SetThreadExecutionState with ES_CONTINUOUS |
// ES_SYSTEM_REQUIRED: it holds the system (not the display) awake for this helper only
// and reverts as soon as the helper exits. No global power settings are touched.
const awakeScript = '$t = Add-Type -MemberDefinition \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);\' -Name ExecState -Namespace Win32 -PassThru; $null = $t::SetThreadExecutionState(0x80000001); Start-Sleep -Seconds 1800';
const keepAwake = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(awakeScript, 'utf16le').toString('base64')], { stdio: 'ignore', windowsHide: true });
// If the helper cannot start, the watchdog still bounds a sleep wedge; the machine's
// own idle timeout simply stays in charge.
keepAwake.on('error', () => {});

const cleanup = async () => {
  try { keepAwake.kill(); } catch { /* exiting reverts the awake state by itself */ }
  try {
    if (fs.existsSync(uninstaller)) {
      execFileSync(uninstaller, ['/S'], { stdio: 'inherit', windowsHide: true });
      await waitForRemoval(installDir);
    }
  } catch {
    // Disposable scratch space: a failed retry here must not mask the test result.
  }
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* same */ }
};

// Silent NSIS emits no output and can wedge for ever on a real-time antivirus stall
// (observed once: zero bytes written while the process spun a full core for 27
// minutes). Watch the extracted file count and fail fast when it stops moving.
const silentInstall = async () => {
  const started = Date.now();
  const child = spawn(setup, ['/S', `/D=${installDir}`], { stdio: 'ignore', windowsHide: true });
  let lastFiles = -1;
  let lastProgress = Date.now();
  let stalled = false;
  const watched = setInterval(() => {
    let files = 0;
    try {
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) walk(path.join(dir, entry.name)); else files += 1;
        }
      };
      walk(installDir);
    } catch { return; } // install dir does not exist yet
    if (files !== lastFiles) { lastFiles = files; lastProgress = Date.now(); }
    if (Date.now() - lastProgress > 180000) { stalled = true; child.kill(); }
  }, 15000);
  try {
    await new Promise((resolve, reject) => {
      // A wedged installer can stick in a non-terminatable kernel wait (observed with a
      // real-time antivirus stall), so the exit event may never fire; reject after a
      // grace period either way.
      let settle = (error) => { settle = null; clearTimeout(grace); (error ? reject : resolve)(error); };
      const grace = setTimeout(() => settle(new Error(`Installer stalled: no files extracted for 3 minutes and the process would not terminate (progress stopped at ${Math.max(lastFiles, 0)} files; likely a real-time antivirus stall). Rerun the smoke test once the machine settles.`)), 30000);
      child.on('exit', () => {
        if (settle) settle(stalled ? new Error(`Installer stalled: no files extracted for 3 minutes (progress stopped at ${Math.max(lastFiles, 0)} files; likely a real-time antivirus stall). Rerun the smoke test.`) : undefined);
      });
      child.on('error', (error) => { if (settle) settle(error); });
    });
  } finally {
    clearInterval(watched);
  }
  if (!fs.existsSync(appExe) || !fs.existsSync(uninstaller)) throw new Error(`Installer exited after ${((Date.now() - started) / 1000).toFixed(0)}s with ${Math.max(lastFiles, 0)} files extracted and no app executable/uninstaller; it was terminated externally or failed early. Rerun the smoke test.`);
  console.log(`installed in ${((Date.now() - started) / 1000).toFixed(0)}s: ${installDir}`);
};

const silentUninstall = async () => {
  execFileSync(uninstaller, ['/S'], { stdio: 'inherit', windowsHide: true });
  if (!(await waitForRemoval(installDir))) throw new Error(`Silent uninstall left the install folder behind: ${installDir}`);
};

/** What the real installer must leave behind: branding, shortcuts, and an Add/Remove Programs entry. */
const verifyInstalled = () => {
  const expect = (actual, want, label) => {
    if (actual !== want) throw new Error(`${label}: expected ${JSON.stringify(want)}, got ${JSON.stringify(actual)}`);
  };
  expect(regValue(uninstallKey, 'DisplayName'), identity.PRODUCT_NAME, 'Add/Remove Programs DisplayName');
  expect(regValue(uninstallKey, 'Publisher'), identity.PUBLISHER, 'Add/Remove Programs Publisher');
  expect(regValue(uninstallKey, 'DisplayVersion'), packageJson.version, 'Add/Remove Programs DisplayVersion');
  expect(regValue(uninstallKey, 'InstallLocation'), installDir, 'Add/Remove Programs InstallLocation');
  expect(regValue(uninstallKey, 'DisplayIcon'), `${appExe},0`, 'Add/Remove Programs DisplayIcon');
  expect(regValue(uninstallKey, 'UninstallString'), `"${uninstaller}"`, 'Add/Remove Programs UninstallString');
  expect(regValue(uninstallKey, 'QuietUninstallString'), `"${uninstaller}" /S`, 'Add/Remove Programs QuietUninstallString');
  expect(regValue(appKey, 'ApplicationId'), identity.APP_ID, 'app registration ApplicationId');
  expect(regValue(appKey, 'Version'), packageJson.version, 'app registration Version');
  for (const shortcut of [`${identity.PRODUCT_NAME}.lnk`, `Uninstall ${identity.PRODUCT_NAME}.lnk`])
    if (!fs.existsSync(path.join(startMenu, shortcut))) throw new Error(`Start Menu shortcut missing: ${shortcut}`);
  if (!desktopShortcutBefore && fs.existsSync(desktopShortcut)) throw new Error('Silent install created the optional desktop shortcut.');

  const version = JSON.parse(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    `$v = (Get-Item -LiteralPath '${appExe.replaceAll("'", "''")}').VersionInfo; `
    + '[pscustomobject]@{ FileDescription = $v.FileDescription; ProductName = $v.ProductName; CompanyName = $v.CompanyName } | ConvertTo-Json -Compress',
  ], { encoding: 'utf8', windowsHide: true }));
  expect(version.FileDescription, identity.PRODUCT_NAME, 'executable FileDescription');
  expect(version.ProductName, identity.PRODUCT_NAME, 'executable ProductName');
  expect(version.CompanyName, identity.PUBLISHER, 'executable CompanyName');
  console.log('installer state verified: shortcuts, Add/Remove Programs entry, and executable branding');
};

/** Silent uninstall must remove the program, shortcuts and registry entries, and leave user data alone. */
const verifyUninstalled = () => {
  if (regExists(uninstallKey)) throw new Error('Silent uninstall left the Add/Remove Programs entry behind.');
  if (regExists(appKey)) throw new Error('Silent uninstall left the application registry key behind.');
  if (fs.existsSync(startMenu)) throw new Error(`Silent uninstall left the Start Menu folder behind: ${startMenu}`);
  if (!desktopShortcutBefore && fs.existsSync(desktopShortcut)) throw new Error('Silent uninstall left a desktop shortcut it did not create.');
  console.log('uninstall state verified: program, shortcuts and registry entries removed');
};

try {
  // Normal path: the installer writes both markers, and uninstall removes the folder.
  await silentInstall();
  for (const marker of [MARKER, MARKER_BACKUP])
    if (!fs.existsSync(path.join(installDir, marker))) throw new Error(`Silent install did not write the ${marker} marker.`);
  verifyInstalled();
  await silentUninstall();
  verifyUninstalled();
  console.log('uninstalled: application removed');

  // Regression: a first cleanup attempt can delete the primary marker before Windows
  // finishes removing locked files. With only the backup marker left, the uninstaller
  // must still identify the folder and finish the removal.
  await silentInstall();
  fs.rmSync(path.join(installDir, MARKER), { force: true });
  await silentUninstall();
  verifyUninstalled();
  console.log('uninstalled: backup install marker honored; application removed');

  verifyUserDataUntouched();
} finally {
  await cleanup();
}
