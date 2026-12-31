// Packaged Windows desktop smoke harness for Agentic Studio.
//
// Static preflight validates the unpacked Windows build produced by `npm run package:win`:
//   - the packaged app directory/executable can be located under releases/
//   - the Electron executable is a win32-x64 PE binary with matching version metadata
//   - resources/app.asar is a valid asar archive whose package.json version matches source
//   - the Windows Computer Use native module exists at the runtime path native.cjs loads
//     (app.asar.unpacked/native/computer-use/build/win32-x64/computer_use.node) and is an x64 PE
//
// Smoke mode (the default, without --preflight/--dry-run) additionally launches the packaged
// executable with an isolated temporary userData directory (CODE_DESKTOP_DATA), waits a bounded
// time for a readiness marker or Windows window evidence, captures redacted logs, and always
// fails closed with a nonzero exit code when the build is missing, invalid, or never becomes ready.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import identity from '../electron/app-identity.cjs';

const SCRIPT_DIR = path.resolve(import.meta.dirname);
export const APP_ROOT = path.resolve(SCRIPT_DIR, '..');
export const REPO_ROOT = path.resolve(APP_ROOT, '..');
export const DEFAULT_RELEASES_DIR = path.join(REPO_ROOT, 'releases');
export const DEFAULT_TIMEOUT_MS = 45000;
export const MIN_TIMEOUT_MS = 1000;
export const MAX_TIMEOUT_MS = 600000;
export const TARGET_ARCH = 'x64';
export const NATIVE_RELATIVE_PATH = 'native/computer-use/build/win32-x64/computer_use.node';
export const NATIVE_RUNTIME_RELATIVE_PATH = `resources/app.asar.unpacked/${NATIVE_RELATIVE_PATH}`;
export const REQUIRED_ASAR_ENTRIES = Object.freeze(['package.json', 'electron/main.cjs', 'electron/computer-use/native.cjs']);
export const SMOKE_FLAG = '--agentic-studio-smoke';
export const READY_MARKER_RE = /(?:AGENTIC_STUDIO_SMOKE_READY|PACKAGED_DESKTOP_SMOKE_READY|CODE_DESKTOP_SMOKE_READY)/;
export const SMOKE_ENV_KEYS = Object.freeze([
  'CODE_DESKTOP_DATA', 'AGENTIC_STUDIO_SMOKE', 'OPENCLAUDE_SMOKE', 'OPENCLAUDE_DISABLE_DEEP_LINKS',
  'ELECTRON_ENABLE_LOGGING', 'AGENTIC_STUDIO_SMOKE_READY_FILE',
]);
const LEGACY_PRODUCT_NAME = 'OpenClaude Desktop';
const MAX_CAPTURE_CHARS = 64 * 1024;
const LOG_TAIL_CHARS = 4000;

export function parseCliArgs(argv = [], { cwd = process.cwd(), env = process.env } = {}) {
  const options = {
    help: false, json: false, appPath: null,
    releasesDir: env.AGENTIC_STUDIO_RELEASES_DIR ? path.resolve(cwd, env.AGENTIC_STUDIO_RELEASES_DIR) : null,
    preflight: false, dryRun: false, timeoutMs: DEFAULT_TIMEOUT_MS, errors: [],
  };
  const valueOf = (arg, index) => {
    const eq = arg.indexOf('=');
    if (eq !== -1) return { value: arg.slice(eq + 1), next: index };
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) return { value: null, next: index };
    return { value, next: index + 1 };
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--preflight') options.preflight = true;
    else if (arg === '--dry-run') { options.dryRun = true; options.preflight = true; }
    else if (arg === '--app' || arg.startsWith('--app=')) {
      const { value, next } = valueOf(arg, i);
      if (!value) options.errors.push('--app requires a path.');
      else options.appPath = path.resolve(cwd, value);
      i = next;
    } else if (arg === '--releases' || arg.startsWith('--releases=')) {
      const { value, next } = valueOf(arg, i);
      if (!value) options.errors.push('--releases requires a directory.');
      else options.releasesDir = path.resolve(cwd, value);
      i = next;
    } else if (arg === '--timeout' || arg.startsWith('--timeout=')) {
      const { value, next } = valueOf(arg, i);
      if (!value || !/^\d+$/.test(value)) options.errors.push(`--timeout must be an integer number of milliseconds (${MIN_TIMEOUT_MS}-${MAX_TIMEOUT_MS}).`);
      else {
        const timeoutMs = Number(value);
        if (timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) options.errors.push(`--timeout must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} milliseconds.`);
        else options.timeoutMs = timeoutMs;
      }
      i = next;
    } else options.errors.push(`Unknown argument: ${arg}`);
  }
  return options;
}

export function usage() {
  return [
    'Usage: node scripts/packaged-desktop-smoke.mjs [options]',
    '',
    'Validates the unpacked Windows build under new-2.42304.0/releases and, unless --preflight/--dry-run',
    'is given, launches it with an isolated temporary CODE_DESKTOP_DATA profile and waits for readiness',
    'evidence (log marker, ready file, or a visible Windows window). Exits nonzero on any failure.',
    '',
    'Options:',
    '  --help, -h             Show this help and exit.',
    '  --json                 Emit the full structured report as JSON.',
    '  --app <path>           Packaged app directory or executable (default: newest build under releases/).',
    '  --releases <dir>       Releases directory to search (default: new-2.42304.0/releases).',
    '  --preflight            Validate packaged files only; do not launch the app.',
    '  --dry-run              Alias for --preflight.',
    '  --timeout <ms>         Readiness timeout in milliseconds (default 45000, range 1000-600000).',
    '',
    'Statuses: passed, failed, blocked, not_built. In --preflight/--dry-run, a missing build reports',
    'not_built with passed=false and exit code 0; full smoke mode treats not_built as exit code 1.',
    'A present but invalid build always fails with exit code 1.',
  ].join('\n');
}

function safeStat(filePath) {
  try { return fs.statSync(filePath); } catch { return null; }
}
function isDirectory(dir) { const stat = safeStat(dir); return Boolean(stat?.isDirectory()); }
function isFile(file) { const stat = safeStat(file); return Boolean(stat?.isFile()); }

function findInReleases(releasesDir, { productName, exeName }) {
  const artifacts = [];
  if (!isDirectory(releasesDir)) {
    return { found: false, appDir: null, executablePath: null, reason: 'releases_dir_missing', artifacts };
  }
  let entries = [];
  try { entries = fs.readdirSync(releasesDir, { withFileTypes: true }); } catch { entries = []; }
  for (const entry of entries) {
    if (entry.isFile() && /\.(?:exe|zip)$/i.test(entry.name)) artifacts.push(entry.name);
  }
  const preferredNames = [`${productName}-win32-x64`, `${LEGACY_PRODUCT_NAME}-win32-x64`];
  for (const name of preferredNames) {
    const dir = path.join(releasesDir, name);
    if (!isDirectory(dir)) continue;
    const expectedExe = path.join(dir, exeName);
    if (isFile(expectedExe)) return { found: true, appDir: dir, executablePath: expectedExe, reason: null, artifacts };
    const legacyExe = path.join(dir, `${LEGACY_PRODUCT_NAME}.exe`);
    if (name.startsWith(LEGACY_PRODUCT_NAME) && isFile(legacyExe))
      return { found: true, appDir: dir, executablePath: legacyExe, reason: null, artifacts };
    // The expected directory exists but its executable is missing: a broken build, not "not built".
    return { found: true, appDir: dir, executablePath: null, reason: 'executable_missing', artifacts };
  }
  const dirs = entries.filter((entry) => entry.isDirectory() && /-win32-x64$/i.test(entry.name)).map((entry) => entry.name).sort();
  for (const name of dirs) {
    const dir = path.join(releasesDir, name);
    for (const candidate of [exeName, `${LEGACY_PRODUCT_NAME}.exe`]) {
      const exe = path.join(dir, candidate);
      if (isFile(exe)) return { found: true, appDir: dir, executablePath: exe, reason: null, artifacts };
    }
  }
  return { found: false, appDir: null, executablePath: null, reason: artifacts.length ? 'packaged_app_directory_missing' : 'packaged_app_not_found', artifacts };
}

export function locatePackagedApp({
  appPath = null, releasesDir = DEFAULT_RELEASES_DIR,
  productName = identity.PRODUCT_NAME, exeName = identity.EXE_NAME,
} = {}) {
  const resolvedReleases = path.resolve(releasesDir);
  if (appPath) {
    const requested = path.resolve(appPath);
    const stat = safeStat(requested);
    if (!stat) return { found: false, explicit: true, requestedPath: requested, releasesDir: resolvedReleases, appDir: null, executablePath: null, reason: 'app_path_not_found', artifacts: [] };
    if (stat.isFile()) return { found: true, explicit: true, requestedPath: requested, releasesDir: resolvedReleases, appDir: path.dirname(requested), executablePath: requested, reason: null, artifacts: [] };
    if (stat.isDirectory()) {
      const direct = path.join(requested, exeName);
      if (isFile(direct)) return { found: true, explicit: true, requestedPath: requested, releasesDir: resolvedReleases, appDir: requested, executablePath: direct, reason: null, artifacts: [] };
      const nested = findInReleases(requested, { productName, exeName });
      if (nested.found) return { ...nested, explicit: true, requestedPath: requested, releasesDir: resolvedReleases };
      return { found: true, explicit: true, requestedPath: requested, releasesDir: resolvedReleases, appDir: requested, executablePath: null, reason: 'executable_missing', artifacts: nested.artifacts };
    }
    return { found: false, explicit: true, requestedPath: requested, releasesDir: resolvedReleases, appDir: null, executablePath: null, reason: 'app_path_not_file_or_directory', artifacts: [] };
  }
  return { ...findInReleases(resolvedReleases, { productName, exeName }), explicit: false, requestedPath: null, releasesDir: resolvedReleases };
}

export function inspectPe(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 0x40) return { ok: false, error: 'file_too_small_for_pe' };
  if (buffer.readUInt16LE(0) !== 0x5a4d) return { ok: false, error: 'missing_mz_magic' };
  const peOffset = buffer.readUInt32LE(0x3c);
  if (peOffset < 0x40 || peOffset + 24 > buffer.length) return { ok: false, error: 'pe_header_out_of_range', peOffset };
  if (buffer.readUInt32LE(peOffset) !== 0x00004550) return { ok: false, error: 'missing_pe_signature', peOffset };
  const machine = buffer.readUInt16LE(peOffset + 4);
  const optionalHeaderSize = buffer.readUInt16LE(peOffset + 20);
  let optionalMagic = null;
  if (optionalHeaderSize >= 2 && peOffset + 26 <= buffer.length) optionalMagic = buffer.readUInt16LE(peOffset + 24);
  const machineNames = { 0x8664: 'x64', 0xaa64: 'arm64', 0x014c: 'x86' };
  const machineName = machineNames[machine] ?? `unknown_0x${machine.toString(16)}`;
  const optionalMagicName = optionalMagic === 0x20b ? 'PE32+' : optionalMagic === 0x10b ? 'PE32' : optionalMagic === null ? null : `unknown_0x${optionalMagic.toString(16)}`;
  return { ok: true, format: 'PE', peOffset, machine, machineName, optionalMagic, optionalMagicName, is64Bit: optionalMagic === 0x20b };
}

export function inspectPeFile(filePath, { maxBytes = 1024 * 1024 } = {}) {
  const stat = safeStat(filePath);
  if (!stat?.isFile()) return { ok: false, error: 'file_missing' };
  if (stat.size <= 0) return { ok: false, error: 'file_empty' };
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const length = Math.min(stat.size, maxBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, 0);
    return { ...inspectPe(buffer), size: stat.size };
  } catch (error) {
    return { ok: false, error: 'read_failed', message: error.message };
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* best effort */ }
  }
}

export function parseAsarHeader(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return { ok: false, error: 'asar_too_small' };
  const sizeField = buffer.readUInt32LE(0);
  const headerPickleSize = buffer.readUInt32LE(4);
  const jsonLength = buffer.readUInt32LE(12);
  if (sizeField !== 4) return { ok: false, error: 'asar_header_pickle_size_mismatch', sizeField };
  if (jsonLength < 2 || headerPickleSize < jsonLength + 8) return { ok: false, error: 'asar_header_length_invalid', headerPickleSize, jsonLength };
  if (16 + jsonLength > buffer.length) return { ok: false, error: 'asar_header_truncated', jsonLength };
  let header;
  try { header = JSON.parse(buffer.subarray(16, 16 + jsonLength).toString('utf8')); }
  catch { return { ok: false, error: 'asar_header_json_invalid' }; }
  if (!header || typeof header !== 'object' || !header.files || typeof header.files !== 'object') return { ok: false, error: 'asar_header_shape_invalid' };
  return { ok: true, header, baseOffset: 8 + headerPickleSize, headerPickleSize, jsonLength };
}

export function asarEntry(header, relativePath) {
  const parts = String(relativePath).replaceAll('\\', '/').split('/').filter(Boolean);
  let node = header;
  for (const part of parts) {
    if (!node?.files || typeof node.files !== 'object') return null;
    node = node.files[part];
    if (!node) return null;
  }
  return node;
}

export function readAsarFileBuffer(buffer, parsed, relativePath) {
  const entry = asarEntry(parsed.header, relativePath);
  if (!entry || entry.files || entry.unpacked) return null;
  const size = Number(entry.size);
  const offset = Number(entry.offset);
  if (!Number.isFinite(size) || !Number.isFinite(offset) || size < 0 || offset < 0) return null;
  const start = parsed.baseOffset + offset;
  if (start + size > buffer.length) return null;
  return buffer.subarray(start, start + size);
}

export function readAsarFromFile(asarPath, { requiredEntries = REQUIRED_ASAR_ENTRIES } = {}) {
  const stat = safeStat(asarPath);
  if (!stat?.isFile()) return { ok: false, error: 'asar_missing' };
  if (stat.size < 16) return { ok: false, error: 'asar_too_small' };
  let fd;
  try {
    fd = fs.openSync(asarPath, 'r');
    const prefix = Buffer.alloc(16);
    if (fs.readSync(fd, prefix, 0, 16, 0) !== 16) return { ok: false, error: 'asar_header_truncated' };
    const jsonLength = prefix.readUInt32LE(12);
    const headerPickleSize = prefix.readUInt32LE(4);
    if (jsonLength < 2 || headerPickleSize < jsonLength + 8 || jsonLength > 64 * 1024 * 1024) return { ok: false, error: 'asar_header_length_invalid' };
    const total = 16 + jsonLength;
    if (total > stat.size) return { ok: false, error: 'asar_header_truncated' };
    const headerBuffer = Buffer.alloc(total);
    fs.readSync(fd, headerBuffer, 0, total, 0);
    const parsed = parseAsarHeader(headerBuffer);
    if (!parsed.ok) return parsed;
    const readEntry = (relativePath) => {
      const entry = asarEntry(parsed.header, relativePath);
      if (!entry) return { ok: false, error: 'entry_missing' };
      if (entry.files || entry.unpacked) return { ok: false, error: 'entry_not_packed' };
      const size = Number(entry.size);
      const offset = Number(entry.offset);
      if (!Number.isFinite(size) || !Number.isFinite(offset) || size < 0 || offset < 0) return { ok: false, error: 'entry_invalid' };
      const start = parsed.baseOffset + offset;
      if (start + size > stat.size) return { ok: false, error: 'entry_out_of_range' };
      const data = Buffer.alloc(size);
      if (size > 0) fs.readSync(fd, data, 0, size, start);
      return { ok: true, data };
    };
    const packageEntry = readEntry('package.json');
    if (!packageEntry.ok) return { ok: false, error: 'package_json_missing' };
    let packageJson;
    try { packageJson = JSON.parse(packageEntry.data.toString('utf8')); }
    catch { return { ok: false, error: 'package_json_invalid' }; }
    const entries = Object.fromEntries(requiredEntries.map((entry) => [entry, Boolean(asarEntry(parsed.header, entry))]));
    return { ok: true, packageJson, entries, header: parsed.header, baseOffset: parsed.baseOffset, asarSize: stat.size };
  } catch (error) {
    return { ok: false, error: 'asar_read_failed', message: error.message };
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* best effort */ }
  }
}

export function readSourceExpectations({ appRoot = APP_ROOT } = {}) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
    return {
      productName: identity.PRODUCT_NAME,
      exeName: identity.EXE_NAME,
      expectedVersion: typeof pkg.version === 'string' ? pkg.version : null,
      expectedElectronVersion: typeof pkg.devDependencies?.electron === 'string' ? pkg.devDependencies.electron : null,
    };
  } catch {
    return { productName: identity.PRODUCT_NAME, exeName: identity.EXE_NAME, expectedVersion: null, expectedElectronVersion: null };
  }
}

export function redactLogText(value, max = MAX_CAPTURE_CHARS) {
  let text = typeof value === 'string' ? value : String(value ?? '');
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  text = text.replace(/((?:api[_-]?key|token|secret|password|passwd|authorization)["']?\s*[:=]\s*["']?)([^\s"',;]+)/gi, '$1[REDACTED]');
  text = text.replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@');
  text = text.replace(/(https?:\/\/[^\s?]+)\?[^\s]+/gi, '$1?[REDACTED]');
  text = text.replace(/[A-Za-z]:\\Users\\[^\\/\s]+/gi, '<USER_PROFILE>');
  text = text.replace(/\/Users\/[^/\s]+/g, '<USER_PROFILE>');
  return text.length > max ? text.slice(text.length - max) : text;
}

export function buildChecks({
  appDir, executablePath, expectations = readSourceExpectations(),
  nativeRelativePath = NATIVE_RELATIVE_PATH, platform = process.platform,
} = {}) {
  const checks = [];
  const push = (name, ok, detail = {}) => checks.push({ name, ok: ok === true, ...detail });
  push('app_directory', Boolean(appDir) && isDirectory(appDir), { path: appDir ?? null });
  push('executable_present', Boolean(executablePath) && isFile(executablePath), { path: executablePath ?? null });
  if (executablePath && isFile(executablePath)) {
    const pe = inspectPeFile(executablePath);
    push('executable_is_win32_x64_pe', pe.ok === true && pe.machineName === 'x64' && pe.is64Bit === true,
      { machineName: pe.machineName ?? null, optionalMagicName: pe.optionalMagicName ?? null, error: pe.error ?? null, size: pe.size ?? null });
  } else {
    push('executable_is_win32_x64_pe', false, { error: 'executable_missing' });
  }
  const resourcesDir = appDir ? path.join(appDir, 'resources') : null;
  const asarPath = resourcesDir ? path.join(resourcesDir, 'app.asar') : null;
  if (asarPath) {
    const asar = readAsarFromFile(asarPath, { requiredEntries: REQUIRED_ASAR_ENTRIES });
    const missingEntries = asar.ok === true ? REQUIRED_ASAR_ENTRIES.filter((entry) => !asar.entries[entry]) : [];
    push('app_asar_valid', asar.ok === true, { path: asarPath, error: asar.error ?? null });
    if (asar.ok === true) {
      const actualVersion = typeof asar.packageJson?.version === 'string' ? asar.packageJson.version : null;
      const expectedVersion = expectations.expectedVersion;
      push('app_asar_version_matches', Boolean(expectedVersion) && actualVersion === expectedVersion,
        { expected: expectedVersion, actual: actualVersion });
      push('app_asar_required_entries', missingEntries.length === 0, { required: REQUIRED_ASAR_ENTRIES, missing: missingEntries });
    }
  } else {
    push('app_asar_valid', false, { error: 'app_dir_missing' });
  }
  const nativePath = appDir ? path.join(appDir, 'resources', 'app.asar.unpacked', nativeRelativePath) : null;
  if (nativePath) {
    const exists = isFile(nativePath);
    push('native_computer_use_present', exists, { path: nativePath });
    if (exists) {
      const pe = inspectPeFile(nativePath, { maxBytes: 2 * 1024 * 1024 });
      push('native_computer_use_is_x64', pe.ok === true && pe.machineName === 'x64',
        { machineName: pe.machineName ?? null, optionalMagicName: pe.optionalMagicName ?? null, error: pe.error ?? null, size: pe.size ?? null });
    } else {
      push('native_computer_use_is_x64', false, { error: 'native_missing' });
    }
  }
  if (platform === 'win32' && appDir) {
    const versionFile = path.join(appDir, 'version');
    if (isFile(versionFile)) {
      let actual = null;
      try { actual = fs.readFileSync(versionFile, 'utf8').trim(); } catch { /* unreadable */ }
      push('electron_version_matches', !expectations.expectedElectronVersion || actual === expectations.expectedElectronVersion,
        { expected: expectations.expectedElectronVersion ?? null, actual });
    }
  }
  return checks;
}

export function preflightPackagedApp({
  appPath = null, releasesDir = DEFAULT_RELEASES_DIR, appRoot = APP_ROOT,
  productName = identity.PRODUCT_NAME, exeName = identity.EXE_NAME,
  expectations = readSourceExpectations({ appRoot }), nativeRelativePath = NATIVE_RELATIVE_PATH,
  platform = process.platform,
} = {}) {
  const location = locatePackagedApp({ appPath, releasesDir, productName, exeName });
  if (!location.found) {
    return {
      status: 'not_built', passed: false, reason: location.reason,
      location, expected: expectations, checks: [], failures: [],
    };
  }
  const checks = buildChecks({
    appDir: location.appDir, executablePath: location.executablePath,
    expectations, nativeRelativePath, platform,
  });
  const failures = checks.filter((check) => !check.ok);
  const invalidLocation = !location.executablePath ? ['executable_missing'] : [];
  const passed = failures.length === 0;
  return {
    status: passed ? 'passed' : 'failed',
    passed,
    reason: passed ? null : (location.explicit && invalidLocation.length ? 'executable_missing' : (failures[0]?.name ?? 'preflight_failed')),
    location, expected: expectations, checks, failures,
  };
}

function defaultProbeWindow(pid, { execFileImpl = execFile, platform = process.platform } = {}) {
  if (platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) {
    return Promise.resolve({ ok: false, reason: 'unsupported_platform', pid });
  }
  return new Promise((resolve) => {
    const script = [
      '$ErrorActionPreference = "SilentlyContinue"',
      `$p = Get-Process -Id ${pid}`,
      'if ($null -eq $p) { Write-Output "missing"; exit 0 }',
      '$title = ""',
      'try { $title = [string]$p.MainWindowTitle } catch {}',
      'Write-Output ("ready=" + [int]($p.MainWindowHandle -ne 0) + ";responding=" + [int]($p.Responding) + ";title=" + ($title -replace "[\\r\\n]+", " "))',
    ].join('; ');
    execFileImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 8000, windowsHide: true }, (error, stdout) => {
      if (error) return resolve({ ok: false, reason: 'probe_failed', message: redactLogText(error.message, 300), pid });
      const line = String(stdout ?? '').trim();
      const match = /^ready=(\d);responding=(\d);title=(.*)$/.exec(line);
      if (!match) return resolve({ ok: false, reason: line === 'missing' ? 'process_missing' : 'probe_unexpected', line: redactLogText(line, 200), pid });
      resolve({
        ok: match[1] === '1' && match[2] === '1',
        ready: match[1] === '1', responding: match[2] === '1',
        title: redactLogText(match[3], 120), pid,
        reason: match[1] === '1' && match[2] === '1' ? null : 'window_not_ready',
      });
    });
  });
}

export async function runPackagedSmoke({
  appPath = null, releasesDir = DEFAULT_RELEASES_DIR, appRoot = APP_ROOT,
  timeoutMs = DEFAULT_TIMEOUT_MS, spawnImpl = spawn, probeWindow = defaultProbeWindow,
  platform = process.platform, env = process.env, now = () => Date.now(),
  delayImpl = delay, useReadyFile = true,
} = {}) {
  const preflight = preflightPackagedApp({ appPath, releasesDir, appRoot, platform });
  if (!preflight.passed) {
    return {
      mode: 'smoke', status: preflight.status, passed: preflight.passed,
      reason: preflight.reason, preflight,
      durationMs: 0, evidence: null, logs: null,
    };
  }
  const startedAt = now();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-studio-smoke-'));
  const dataDir = path.join(tempRoot, 'data');
  const readyFile = path.join(tempRoot, 'ready.json');
  fs.mkdirSync(dataDir, { recursive: true });
  let stdout = '';
  let stderr = '';
  let exited = null;
  let child = null;
  const append = (current, chunk) => {
    const next = current + String(chunk ?? '');
    return next.length > MAX_CAPTURE_CHARS ? next.slice(next.length - MAX_CAPTURE_CHARS) : next;
  };
  try {
    const childEnv = { ...env };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    delete childEnv.CODE_DESKTOP_OFFSCREEN_LAUNCH;
    Object.assign(childEnv, {
      CODE_DESKTOP_DATA: dataDir,
      AGENTIC_STUDIO_SMOKE: '1',
      OPENCLAUDE_SMOKE: '1',
      OPENCLAUDE_DISABLE_DEEP_LINKS: '1',
      ELECTRON_ENABLE_LOGGING: '1',
    });
    if (useReadyFile) childEnv.AGENTIC_STUDIO_SMOKE_READY_FILE = readyFile;
    try {
      child = spawnImpl(preflight.location.executablePath, [SMOKE_FLAG], {
        cwd: preflight.location.appDir, env: childEnv, windowsHide: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      return {
        mode: 'smoke', status: 'failed', passed: false, reason: 'spawn_failed',
        detail: redactLogText(error?.message ?? error, 300), preflight,
        durationMs: now() - startedAt, evidence: null, logs: { stdoutTail: '', stderrTail: '' },
      };
    }
    child.stdout?.on?.('data', (chunk) => { stdout = append(stdout, chunk); });
    child.stderr?.on?.('data', (chunk) => { stderr = append(stderr, chunk); });
    child.on?.('error', (error) => { stderr = append(stderr, `\n[spawn error] ${error?.message ?? error}`); exited = { error: error?.message ?? String(error) }; });
    child.on?.('exit', (code, signal) => { exited = { code, signal }; });
    const deadline = startedAt + timeoutMs;
    let evidence = null;
    let lastProbe = null;
    while (now() < deadline) {
      if (exited) break;
      if (useReadyFile && isFile(readyFile)) {
        let payload = { ready: true };
        try { payload = JSON.parse(fs.readFileSync(readyFile, 'utf8')); } catch { /* marker exists */ }
        evidence = { kind: 'ready_file', path: readyFile, ready: payload?.ready !== false, pid: child?.pid ?? null };
        break;
      }
      if (READY_MARKER_RE.test(stdout) || READY_MARKER_RE.test(stderr)) {
        evidence = { kind: 'log_marker', pid: child?.pid ?? null };
        break;
      }
      if (child?.pid && platform === 'win32') {
        lastProbe = await probeWindow(child.pid);
        if (lastProbe?.ok) {
          evidence = { kind: 'window', pid: child.pid, title: lastProbe.title ?? '', responding: lastProbe.responding === true };
          break;
        }
      }
      await delayImpl(250);
    }
    if (!evidence && exited) {
      return {
        mode: 'smoke', status: 'failed', passed: false, reason: 'process_exited',
        detail: redactLogText(JSON.stringify(exited), 300), preflight,
        durationMs: now() - startedAt, evidence: null,
        logs: { stdoutTail: redactLogText(stdout, LOG_TAIL_CHARS), stderrTail: redactLogText(stderr, LOG_TAIL_CHARS) },
      };
    }
    if (!evidence) {
      return {
        mode: 'smoke', status: 'failed', passed: false, reason: 'ready_timeout',
        detail: `No readiness evidence within ${timeoutMs} ms.`,
        preflight, durationMs: now() - startedAt, evidence: lastProbe ?? null,
        logs: { stdoutTail: redactLogText(stdout, LOG_TAIL_CHARS), stderrTail: redactLogText(stderr, LOG_TAIL_CHARS) },
      };
    }
    return {
      mode: 'smoke', status: 'passed', passed: true, reason: null,
      preflight, durationMs: now() - startedAt, evidence,
      logs: { stdoutTail: redactLogText(stdout, LOG_TAIL_CHARS), stderrTail: redactLogText(stderr, LOG_TAIL_CHARS) },
    };
  } finally {
    if (child && !exited) {
      try { child.kill(); } catch { /* already gone */ }
      const killBy = now() + 3000;
      while (!exited && now() < killBy) await delayImpl(100).catch(() => {});
      if (!exited) {
        try { child.kill('SIGKILL'); } catch { /* best effort */ }
      }
      if (exited) {
        // Allow Electron child processes to release the isolated profile before cleanup.
        await delayImpl(250).catch(() => {});
      }
    }
    try { fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
    catch { /* temp folder cleanup is best effort */ }
  }
}

export function formatReport(report) {
  const lines = [];
  lines.push(`Packaged desktop smoke (${report.mode ?? 'preflight'}): ${report.status.toUpperCase()}`);
  if (report.reason) lines.push(`Reason: ${report.reason}`);
  const preflight = report.preflight ?? report;
  if (preflight?.location) {
    lines.push(`App directory: ${preflight.location.appDir ?? '(not found)'}`);
    lines.push(`Executable: ${preflight.location.executablePath ?? '(not found)'}`);
  }
  for (const check of preflight?.checks ?? []) {
    lines.push(`  [${check.ok ? 'ok' : 'FAIL'}] ${check.name}${check.ok ? '' : ` (${check.error ?? check.missing?.join(',') ?? check.expected ?? ''})`}`);
  }
  if (report.evidence) lines.push(`Evidence: ${JSON.stringify(report.evidence)}`);
  if (report.logs?.stderrTail) lines.push(`stderr tail:\n${report.logs.stderrTail}`);
  if (report.logs?.stdoutTail) lines.push(`stdout tail:\n${report.logs.stdoutTail}`);
  return lines.join('\n');
}

export async function main(argv = process.argv.slice(2), {
  cwd = process.cwd(), env = process.env, appRoot = APP_ROOT,
  spawnImpl = spawn, probeWindow = defaultProbeWindow, platform = process.platform,
  stdout = process.stdout, stderr = process.stderr,
} = {}) {
  const options = parseCliArgs(argv, { cwd, env });
  if (options.help) { stdout.write(`${usage()}\n`); return 0; }
  if (options.errors.length) {
    stderr.write(`${options.errors.join('\n')}\n\n${usage()}\n`);
    return 2;
  }
  let report;
  if (options.preflight) {
    report = { mode: 'preflight', ...preflightPackagedApp({ appPath: options.appPath, releasesDir: options.releasesDir ?? DEFAULT_RELEASES_DIR, appRoot, platform }) };
  } else {
    report = await runPackagedSmoke({
      appPath: options.appPath, releasesDir: options.releasesDir ?? DEFAULT_RELEASES_DIR,
      appRoot, timeoutMs: options.timeoutMs, spawnImpl, probeWindow, platform, env,
    });
  }
  if (options.json) stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else stdout.write(`${formatReport(report)}\n`);
  if (report.passed) return 0;
  if (report.status === 'not_built') return options.preflight ? 0 : 1;
  return 1;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath && invokedPath.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    process.stderr.write(`Packaged desktop smoke crashed: ${redactLogText(error?.stack ?? error, LOG_TAIL_CHARS)}\n`);
    process.exitCode = 1;
  });
}
