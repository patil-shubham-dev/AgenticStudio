// Windows x64 build of Agentic Studio: `npm run package:win`.
//
// 1. build/icon.ico from build/icon.iconset (PNG-compressed ICO entries, which Windows Vista and later read);
// 2. electron-packager for win32/x64 into a short temp staging folder (resedit edits the exe's icon and version
//    info in pure JS, no Wine), with node-pty's win32-x64 ConPTY prebuilds unpacked beside app.asar. Optional Win32
//    computer-use and Cowork service resources are copied out of build/ when they exist; without them Windows
//    reports both features unavailable. Staging is short because NSIS cannot read paths of 260+ characters and the
//    bundled harness is deep; the finished app is moved to releases/ after the setup program is compiled;
// 3. the DeepSeek Harness core in resources/harness: this checkout's harness (the Mac install the app ships with)
//    with its platform packages swapped for the win32-x64 ones of a `npm ci --os=win32 --cpu=x64` install
//    (releases/harness-win32-x64, made by this script when missing). Symlinks are copied as files: a zip
//    extracted by Explorer has none;
// 4. releases/Agentic-Studio-<version>-win32-x64-setup.exe: per-user NSIS installer (Start Menu and optional
//    desktop shortcuts, launch after install, Add/Remove Programs entry, branded uninstaller that asks before
//    deleting user data). Set OPENCLAUDE_SKIP_INSTALLER=1 to build only the portable zip;
// 5. releases/Agentic-Studio-<version>-win32-x64.zip (portable: unzip, run Agentic Studio.exe).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { packager } from '@electron/packager';
import { writeProtocolScripts } from './win-protocol.mjs';
import { buildIco } from './win-icon.mjs';
import identity from '../electron/app-identity.cjs';
import { compileInstaller, findMakensis, INSTALL_HINT, installerFileName } from './win-installer.mjs';
import { signWindowsArtifacts } from './sign-windows.mjs';

const root = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(root, '..', '..');
const releases = path.join(repo, 'releases');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const { PRODUCT_NAME: NAME, EXE_NAME } = identity;
const step = (text) => console.log(`\n== ${text}`);
// A just-written tree can still be open in Windows Defender or an editor, and a directory rename then fails with
// EPERM/EBUSY. Retry briefly; if a scanner keeps it open, copy instead so the build still finishes.
async function moveTree(from, to, { dereference = false } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const transient = ['EPERM', 'EBUSY', 'EACCES'].includes(error.code);
      if (transient && attempt < 9) {
        await delay(250 * (attempt + 1));
        continue;
      }
      if (transient || error.code === 'EXDEV') {
        fs.cpSync(from, to, { recursive: true, dereference });
        fs.rmSync(from, { recursive: true, force: true });
        return;
      }
      throw error;
    }
  }
}
// @electron/packager renames the extracted Electron template into place and the executable inside it. On Windows
// those renames can hit the same transient lock and packager does not retry them (`move()` only falls back on
// EXDEV), so a scan of the freshly written `app.asar` aborted the whole build with EPERM. Patch `fs.promises.rename`
// for the duration of the packager call: graceful-fs shares this object, so packager sees the retrying version.
async function withRenameRetries(run) {
  const rename = fs.promises.rename;
  fs.promises.rename = async (from, to) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await rename(from, to);
      } catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 9) throw error;
        await delay(250 * (attempt + 1));
      }
    }
  };
  try {
    return await run();
  } finally {
    fs.promises.rename = rename;
  }
}
// `npm` on Windows is a .cmd shim, which execFileSync cannot spawn (EINVAL). Run npm's CLI
// with Node instead: npm_execpath is set when this script is started by `npm run`, and a
// normal Node install keeps npm-cli.js beside node.exe.
const npm = (() => {
  const cli = process.env.npm_execpath;
  if (cli && /\.[cm]?js$/.test(cli) && fs.existsSync(cli)) return { command: process.execPath, prefix: [cli] };
  const bundled = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (fs.existsSync(bundled)) return { command: process.execPath, prefix: [bundled] };
  throw new Error('npm CLI not found. Run `npm run package:win` from a Node install that includes npm.');
})();
const optionalResources = [
  path.join(root, 'build/cowork/win32-x64'),
].filter((entry) => fs.existsSync(entry));
const win32ComputerUseSource = path.join(root, 'native/computer-use/build/win32-x64');
const win32ComputerUseExists = fs.existsSync(win32ComputerUseSource);

execFileSync(process.execPath, [path.join(root, 'scripts/generate-icon.mjs')], { stdio: 'inherit' });

if (!fs.existsSync(path.join(root, 'dist/index.html'))) throw new Error('Run `npm run build` first: dist/ is missing.');

// NSIS stops at MAX_PATH and the harness is deep, so package into a short temp folder and compile the
// installer from there. The finished app moves to releases/ once the setup program no longer reads it.
const stage = path.join(os.tmpdir(), `ocwin-${process.pid}`);
step('staging folder');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
fs.mkdirSync(releases, { recursive: true });
console.log(stage);

step('icon.ico');
const builtIcon = buildIco({ iconSet: path.join(root, 'build/icon.iconset'), output: path.join(root, 'build/icon.ico') });
console.log(`${builtIcon.file}: ${builtIcon.sizes.join(', ')}`);

step('electron-packager win32/x64');
const keepSrc = '(workflow-progress-model|bridge-text-model|deliverable-records|agent-tool-titles|thread-history-model|turn-error-model|host-path-model)';
// Every src/ module the main process reaches through relative imports must be in keepSrc, or the packaged app stops
// in app.whenReady (ERR_MODULE_NOT_FOUND, no window). Walk electron/ and fail the build on a miss.
{
  const seen = new Set(), missing = new Set();
  const importRe = /(?:require\(|from\s+|import\(|import\s+)\s*["'](\.{1,2}\/[^"']+)["']/g;
  const visit = (file) => {
    if (seen.has(file) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return;
    seen.add(file);
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (rel.startsWith('src/') && !new RegExp(`^src/${keepSrc}\\.mjs$`).test(rel)) missing.add(rel);
    for (const match of fs.readFileSync(file, 'utf8').matchAll(importRe)) visit(path.resolve(path.dirname(file), match[1]));
  };
  const scripts = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
    ? (entry.name === 'node_modules' ? [] : scripts(path.join(dir, entry.name))) : /\.(c|m)?js$/.test(entry.name) ? [path.join(dir, entry.name)] : []);
  for (const file of scripts(path.join(root, 'electron'))) visit(file);
  if (missing.size) throw new Error(`electron/ imports src files the package leaves out; add them to keepSrc (and package.json's package --ignore): ${[...missing].join(', ')}`);
}
const [packedDir] = await withRenameRetries(() => packager({
  dir: root, name: NAME, executableName: NAME, platform: 'win32', arch: 'x64', out: stage, overwrite: true, prune: true,
  // Build directly in `stage/<name>-win32-x64` instead of packager's temp folder: the final move of the assembled
  // tree (with its just-written app.asar) is the rename Windows scanners most often block.
  tmpdir: false,
  icon: path.join(root, 'build/icon.ico'), appVersion: pkg.version, buildVersion: pkg.version,
  appCopyright: 'Agentic Studio contributors',
  win32metadata: { CompanyName: identity.PUBLISHER, ProductName: NAME, FileDescription: NAME, InternalName: NAME, OriginalFilename: EXE_NAME },
  ignore: [
    new RegExp(`^/src/(?!${keepSrc}\\.mjs$)`),
    /^\/(tests|scripts|public|build|vite\.config\.js|index\.html|composer-fixture\.html|package-lock\.json)(\/|$)/,
    // A developer's local secrets must never be packed into the app a release ships.
    /^\/\.env/,
    /^\/node_modules\/(?!node-pty(\/|$))/,
    /^\/node_modules\/node-pty\/(?!(package\.json|LICENSE|lib|prebuilds)(\/|$))/,
    /^\/node_modules\/node-pty\/prebuilds\/(?!win32-x64(\/|$))/,
    /^\/node_modules\/node-pty\/lib\/.*\.(test\.js|map)$/,
    /^\/native(\/|$)/,
  ],
  // ConPTY needs conpty.node, conpty.dll and OpenConsole.exe as real files. One path, no braces: minimatch doesn't
  // expand a single-item {…}, so '{node_modules/node-pty/prebuilds}' matched nothing and packed them into the asar.
  asar: { unpackDir: 'node_modules/node-pty/prebuilds' },
  ...(optionalResources.length ? { extraResource: optionalResources } : {}),
}));
const appDir = path.join(stage, 'app');
await moveTree(packedDir, appDir);
// native.cjs rewrites app.asar -> app.asar.unpacked and loads
// resources/app.asar.unpacked/native/computer-use/build/win32-x64/computer_use.node.
// Copy it there explicitly: extraResource would place win32-x64 directly under
// resources/ (and collide with the cowork resource of the same basename).
if (win32ComputerUseExists) {
  const nativeDest = path.join(appDir, 'resources', 'app.asar.unpacked', 'native', 'computer-use', 'build', 'win32-x64');
  fs.mkdirSync(path.dirname(nativeDest), { recursive: true });
  fs.cpSync(win32ComputerUseSource, nativeDest, { recursive: true, dereference: true });
  console.log(`Win32 computer-use native module: ${nativeDest}`);
} else {
  console.log('no Win32 computer-use native build found; runtime remains fail-closed');
}
console.log(`${appDir}${optionalResources.length ? `\noptional native resources: ${optionalResources.join(', ')}` : '\nno optional Cowork native resources found'}`);

step('Authenticode sign packaged executable');
signWindowsArtifacts([path.join(appDir, EXE_NAME)]);

step('claude:// registration scripts');
const protocolScripts = writeProtocolScripts({ appDir, name: NAME });
console.log(`${protocolScripts.register}\n${protocolScripts.unregister} (current user; run only if you want the portable copy to handle claude:// links)`);

step('harness (DeepSeek core) for win32-x64');
const harness = path.join(repo, 'runtime', 'harness');
const winInstall = path.join(releases, 'harness-win32-x64');
if (!fs.existsSync(path.join(winInstall, 'node_modules'))) {
  fs.mkdirSync(winInstall, { recursive: true });
  for (const entry of ['package.json', 'package-lock.json', 'bin', 'packages', 'profile', 'vendor-packages'])
    fs.cpSync(path.join(harness, entry), path.join(winInstall, entry), { recursive: true });
  execFileSync(npm.command, [...npm.prefix, 'ci', '--os=win32', '--cpu=x64', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: winInstall, stdio: 'inherit' });
}
const target = path.join(appDir, 'resources/harness');
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
for (const entry of ['package.json', 'bin', 'packages', 'profile', 'node_modules'])
  fs.cpSync(path.join(harness, entry), path.join(target, entry), { recursive: true, dereference: true,
    // .bin holds shell launchers of the Mac install; nothing in the core runs them, and on Windows they are dead files.
    // npm leaves .<name>-XXXX staging folders behind after an interrupted install; one here links back to its own
    // parent, which dereference would follow for ever. Skip every dot entry inside node_modules but the lockfile.
    filter: (source) => !source.includes(`${path.sep}node_modules${path.sep}.bin`)
      && !/[\\/]node_modules[\\/](@[^\\/]+[\\/])?\.(?!package-lock\.json$)[^\\/]+/.test(source)
      // Source maps and Windows debugger symbols are not loaded by the runtime.
      // They add tens of megabytes to the installer and slow NSIS extraction.
      && !/\.(?:map|pdb)$/i.test(source) });
// Swap every platform package: drop the Mac ones, copy the win32-x64 ones the Windows install chose.
const platformDir = /(darwin|linux|win32|win-x64|win-arm64)/;
const listPackages = (dir) => fs.readdirSync(dir).flatMap((name) => name.startsWith('@')
  ? fs.readdirSync(path.join(dir, name)).map((inner) => `${name}/${inner}`) : [name]);
const macModules = path.join(target, 'node_modules'), winModules = path.join(winInstall, 'node_modules');
const removed = listPackages(macModules).filter((name) => platformDir.test(name) && !fs.existsSync(path.join(winModules, name)));
for (const name of removed) fs.rmSync(path.join(macModules, name), { recursive: true, force: true });
const added = listPackages(winModules).filter((name) => /(win32|win-x64)/.test(name));
for (const name of added) fs.cpSync(path.join(winModules, name), path.join(macModules, name), { recursive: true, dereference: true });
console.log(`removed ${removed.join(', ')}\nadded ${added.join(', ')}`);
const leftovers = [];
const walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
  const file = path.join(dir, entry.name);
  if (entry.isSymbolicLink()) leftovers.push(file); else if (entry.isDirectory()) walk(file);
  else if (entry.name.endsWith('.node') && /darwin/.test(file)) leftovers.push(file);
} };
walk(appDir);
if (leftovers.length) console.warn(`Mac-only files or links left (harmless when unused):\n${leftovers.slice(0, 20).join('\n')}`);

step('installer (NSIS)');
const setup = path.join(releases, installerFileName(pkg.version));
if (process.env.OPENCLAUDE_SKIP_INSTALLER === '1') {
  console.log('skipped: OPENCLAUDE_SKIP_INSTALLER=1');
} else {
  if (fs.existsSync(setup)) console.log(`replacing existing ${setup}`);
  const makensis = findMakensis();
  if (!makensis) throw new Error(`NSIS was not found, so the installer cannot be built. ${INSTALL_HINT} Set OPENCLAUDE_SKIP_INSTALLER=1 to build only the portable zip.`);
  const built = compileInstaller({ appDir, version: pkg.version, output: setup, icon: path.join(root, 'build/icon.ico'), makensis });
  console.log(`${built.setup} (${(fs.statSync(built.setup).size / 1048576).toFixed(1)} MB)`);
  step('Authenticode sign installer');
  signWindowsArtifacts([built.setup]);
}

step('move the staged app into releases');
// The setup program and zip are the release artifacts; the unpacked tree stays beside them for smoke tests.
const finalAppDir = path.join(releases, `${NAME}-win32-x64`);
if (fs.existsSync(finalAppDir)) {
  console.log(`replacing existing ${finalAppDir}`);
  fs.rmSync(finalAppDir, { recursive: true, force: true });
}
await moveTree(appDir, finalAppDir, { dereference: true });

step('zip');
const zip = path.join(releases, `Agentic-Studio-${pkg.version}-win32-x64.zip`);
if (fs.existsSync(zip)) console.log(`replacing existing ${zip}`);
// Windows ships bsdtar as tar.exe; it understands long paths (unlike Explorer's zip extraction, which is why the
// README asks for a short folder). `-a` picks the zip format from the output extension.
const tar = process.platform === 'win32' && fs.existsSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'))
  ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  : 'tar';
fs.rmSync(zip, { force: true });
execFileSync(tar, ['-a', '-c', '-f', zip, '-C', releases, path.basename(finalAppDir)], { stdio: 'inherit' });
console.log(`${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MB)`);

step('cleanup');
fs.rmSync(stage, { recursive: true, force: true });
console.log(`removed ${stage}`);
