import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  APP_ID, DATA_DIR_NAME, EXE_NAME, INSTALL_HINT, PRODUCT_NAME, PUBLISHER,
  compileInstaller, findMakensis, installerFileName, measureAppDir, renderNsis,
} from '../scripts/win-installer.mjs';
import { buildIco } from '../scripts/win-icon.mjs';

const appRoot = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));

function sample(overrides = {}) {
  return {
    version: pkg.version,
    appDir: 'C:\\stage\\app',
    output: `C:\\releases\\${installerFileName(pkg.version)}`,
    icon: 'C:\\app\\build\\icon.ico',
    appSizeKb: 12345,
    maxInstallDirLength: 80,
    ...overrides,
  };
}

test('the installer, executable, and app share one product identity', () => {
  const identity = createRequire(import.meta.url)('../electron/app-identity.cjs');
  assert.equal(identity.PRODUCT_NAME, 'Agentic Studio');
  assert.equal(identity.PUBLISHER, 'Agentic Studio');
  assert.equal(identity.APP_ID, 'AgenticStudio.Desktop');
  assert.equal(identity.DATA_DIR_NAME, 'OpenClaude Desktop', 'the pre-rename data folder is pinned');
  assert.equal(identity.EXE_NAME, 'Agentic Studio.exe');
  assert.equal(PRODUCT_NAME, identity.PRODUCT_NAME);
  assert.equal(PUBLISHER, identity.PUBLISHER);
  assert.equal(APP_ID, identity.APP_ID);
  assert.equal(DATA_DIR_NAME, identity.DATA_DIR_NAME);
  assert.equal(EXE_NAME, identity.EXE_NAME);
  assert.equal(installerFileName(pkg.version), `Agentic-Studio-${pkg.version}-win32-x64-setup.exe`);

  const main = fs.readFileSync(path.join(appRoot, 'electron/main.cjs'), 'utf8');
  assert.match(main, /app\.setName\(PRODUCT_NAME\)/);
  assert.match(main, /process\.platform === "win32"\) app\.setAppUserModelId\(APP_ID\)/);

  const packageWin = fs.readFileSync(path.join(appRoot, 'scripts/package-win.mjs'), 'utf8');
  assert.match(packageWin, /compileInstaller/);
  assert.match(packageWin, /OPENCLAUDE_SKIP_INSTALLER/);
  assert.match(packageWin, /process\.env\.npm_execpath/);
  assert.doesNotMatch(packageWin, /execFileSync\('npm'/, 'npm is a .cmd shim on Windows and cannot be spawned directly');
  assert.match(packageWin, /\/\^\\\/\\\.env\//, 'a developer .env must never be packed into a release');
  assert.doesNotMatch(packageWin, /\bditto\b/, 'Windows has tar; the macOS-only ditto call cannot run there');
});

test('the NSIS script installs per user with branded shortcuts and an Add/Remove Programs entry', () => {
  const script = renderNsis(sample());
  assert.ok(script.includes('RequestExecutionLevel user'));
  assert.ok(script.includes('InstallDir "$LOCALAPPDATA\\Programs\\${PRODUCT_NAME}"'));
  assert.ok(script.includes('InstallDirRegKey HKCU "${APP_REG_KEY}" "InstallLocation"'));
  assert.ok(script.includes('Icon "${ICON_FILE}"'));
  assert.ok(script.includes('UninstallIcon "${ICON_FILE}"'));
  assert.ok(script.includes('CreateDirectory "$SMPROGRAMS\\${PRODUCT_NAME}"'));
  assert.ok(script.includes('CreateShortcut "$SMPROGRAMS\\${PRODUCT_NAME}\\${PRODUCT_NAME}.lnk"'));
  assert.ok(script.includes('Section /o "Desktop shortcut"'));
  assert.ok(script.includes('MUI_FINISHPAGE_RUN'));
  assert.ok(script.includes('WriteUninstaller "$INSTDIR\\${UNINSTALL_EXE}"'));
  assert.ok(script.includes('File /r "${APP_DIR}\\*"'));
  assert.ok(script.includes('APP_MARKER_BACKUP'));
  // Both markers must be written at install time: after a partially failed uninstall
  // (locked file), at least one must survive so a retry can still identify the folder.
  assert.ok(script.includes('FileOpen $0 "$INSTDIR\\${APP_MARKER}" w'));
  assert.ok(script.includes('FileOpen $0 "$INSTDIR\\${APP_MARKER_BACKUP}" w'));
  assert.ok(script.includes('VIProductVersion "0.2.187.0"'));

  for (const value of ['DisplayName', 'DisplayVersion', 'Publisher', 'DisplayIcon', 'InstallLocation',
    'UninstallString', 'QuietUninstallString', 'NoModify', 'NoRepair', 'EstimatedSize'])
    assert.ok(script.includes(`"${value}"`), `Add/Remove Programs entry is missing ${value}`);
  assert.ok(script.includes('"ApplicationId" "${APP_ID}"'));
  assert.ok(script.includes('"DisplayVersion" "${PRODUCT_VERSION}"'));
});

test('uninstall asks before deleting user data and keeps it by default and in silent runs', () => {
  const script = renderNsis(sample());
  const prompt = script.indexOf('Also delete your conversations');
  const deleteData = script.indexOf('RMDir /r "$APPDATA\\${DATA_DIR_NAME}"');
  assert.ok(prompt > 0 && deleteData > prompt, 'data deletion must come only after the explicit prompt');
  assert.ok(script.includes('MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2'), 'No must be the default button');
  assert.ok(script.includes('IDNO keep_user_data'));
  assert.ok(script.includes('IfSilent keep_user_data'), 'an unattended uninstall must never delete conversations');
  assert.ok(script.includes('$APPDATA\\${DATA_DIR_NAME}'), 'uninstall deletes the pinned legacy data folder');
  assert.ok(!script.includes('$APPDATA\\${PRODUCT_NAME}'), 'uninstall must not target a new empty data folder');
  assert.ok(script.includes('OpenCode\'s own sign-in data is managed by OpenCode and is not removed'));
  assert.ok(script.includes('could not find its install marker'));
  const silentMarkerSkip = script.indexOf('IfSilent uninstall_done');
  const markerDialog = script.indexOf('could not find its install marker');
  assert.ok(silentMarkerSkip > -1 && silentMarkerSkip < markerDialog, 'a silent uninstall must skip the marker dialog instead of blocking on it');
  assert.ok(script.includes('"$INSTDIR\\${APP_MARKER_BACKUP}"'));
  assert.ok(script.includes('Goto remove_install'));
  assert.ok(script.includes('RMDir /r "$INSTDIR"'));
});

test('a too-long install folder is refused before extraction starts', () => {
  const script = renderNsis(sample({ maxInstallDirLength: 82 }));
  assert.ok(script.includes('Function .onVerifyInstDir'));
  assert.ok(script.includes('${If} $0 <= 3'));
  assert.ok(script.includes('${If} $0 > ${MAX_INSTALL_DIR}'));
  assert.ok(script.includes('!define MAX_INSTALL_DIR 82'));
  assert.ok(script.includes('The install folder can be at most ${MAX_INSTALL_DIR} characters.'));
});

test('unsafe or malformed installer input is refused', () => {
  assert.throws(() => renderNsis(sample({ version: '0.2' })), /version must look like/);
  assert.throws(() => renderNsis(sample({ version: '70000.0.0' })), /at most 65535/);
  assert.throws(() => renderNsis(sample({ productName: 'Open"Claude' })), /productName/);
  assert.throws(() => renderNsis(sample({ publisher: 'Open\nClaude' })), /publisher/);
  assert.throws(() => renderNsis(sample({ appDir: 'relative\\app' })), /appDir must be an absolute path/);
  assert.throws(() => renderNsis(sample({ output: 'setup.zip' })), /output must be an \.exe/);
  assert.throws(() => renderNsis(sample({ icon: 'icon.ico' })), /icon must be an absolute path/);
  assert.throws(() => renderNsis(sample({ appSizeKb: 0 })), /appSizeKb/);
  assert.throws(() => renderNsis(sample({ maxInstallDirLength: 19 })), /maxInstallDirLength/);
});

test('makensis is found from MAKENSIS, the standard install folders, or PATH', () => {
  const explicit = 'C:\\tools\\nsis\\makensis.exe';
  assert.equal(findMakensis({ env: { MAKENSIS: explicit }, platform: 'win32', exists: (file) => file === explicit }), explicit);
  assert.throws(
    () => findMakensis({ env: { MAKENSIS: 'C:\\missing.exe' }, platform: 'win32', exists: () => false }),
    new RegExp(INSTALL_HINT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );
  const standard = findMakensis({
    env: { 'ProgramFiles(x86)': 'C:\\PF86' }, platform: 'win32',
    exists: (file) => file === 'C:\\PF86\\NSIS\\makensis.exe',
  });
  assert.equal(standard, 'C:\\PF86\\NSIS\\makensis.exe');
  const fromPath = findMakensis({
    env: { PATH: `C:\\bin;D:\\tools` }, platform: 'win32',
    exists: (file) => file === 'D:\\tools\\makensis.exe',
  });
  assert.equal(fromPath, 'D:\\tools\\makensis.exe');
  assert.equal(findMakensis({ env: { PATH: '' }, platform: 'win32', exists: () => false }), null);
});

test('the staged app is measured for size and its deepest relative path', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-measure-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'resources', 'harness'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Agentic Studio.exe'), '12345');
  fs.writeFileSync(path.join(dir, 'resources', 'harness', 'entry.mjs'), 'export {};');
  const measured = measureAppDir(dir);
  assert.equal(measured.bytes, 5 + 10);
  assert.equal(measured.longest, path.join('resources', 'harness', 'entry.mjs'));
  assert.throws(() => measureAppDir(path.join(dir, 'missing')), /existing directory/);
});

test('the real NSIS compiler accepts the generated installer', (t) => {
  const makensis = findMakensis();
  if (!makensis) return t.skip(`NSIS is not installed. ${INSTALL_HINT}`);
  const iconSet = path.join(appRoot, 'build/icon.iconset');
  if (!fs.existsSync(path.join(iconSet, 'icon_32x32.png'))) return t.skip('build/icon.iconset is missing.');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-nsis-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const appDir = path.join(dir, 'app');
  fs.mkdirSync(path.join(appDir, 'resources', 'harness'), { recursive: true });
  fs.writeFileSync(path.join(appDir, EXE_NAME), 'placeholder');
  fs.writeFileSync(path.join(appDir, 'resources', 'harness', 'entry.mjs'), 'export {};');
  const icon = path.join(dir, 'icon.ico');
  buildIco({ iconSet, output: icon });
  const output = path.join(dir, installerFileName(pkg.version));

  const built = compileInstaller({ appDir, version: pkg.version, output, icon, makensis });
  assert.equal(built.setup, output);
  assert.equal(built.maxRelativePath, path.join('resources', 'harness', 'entry.mjs'));
  assert.equal(fs.readFileSync(output).subarray(0, 2).toString('latin1'), 'MZ', 'the setup program is a Windows exe');
  assert.ok(fs.statSync(output).size > 0);
  const script = fs.readFileSync(built.script, 'utf8');
  assert.ok(script.includes(`!define APP_DIR "${appDir}"`));
  assert.ok(script.includes('File /r "${APP_DIR}\\*"'));
  assert.ok(script.includes(`!define MAX_INSTALL_DIR ${built.maxInstallDirLength}`));
  assert.throws(
    () => compileInstaller({ appDir, version: pkg.version, output: path.join(appDir, 'setup.exe'), icon, makensis }),
    /must not be inside the app directory/,
  );
});
