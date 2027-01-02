// Packaged animation smoke for the installed Agentic Studio application.
//
// Launches a packaged executable (the installed release build, or an unpacked release build)
// with an isolated profile, a deterministic app-server fixture (tests/fixtures/codex-animation-server.cjs),
// and Electron's remote debugging port. It proves, in the real packaged renderer:
//   - the Home pet is mounted once and moving,
//   - the landing texture canvas is attached once and drawing,
//   - the Code working/thinking line animates while a turn is running and tears down cleanly,
//   - repeated Chat -> Code -> Chat -> Code switches remount the pet/landing without freezing or duplicating,
//   - a new session after switching still animates,
//   - reduced motion stops the decorative animations and restoring resumes them,
//   - the visible, focused window's minimize/restore, hide/show and resize lifecycle resumes animation,
//   - no renderer exceptions/console errors and no animation resource request failures occur.
//
// This script performs runtime checks only. It never edits app code, copies files into the
// installer, forces animations with CSS, or signs in to any account.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import identity from '../electron/app-identity.cjs';

const SCRIPT_DIR = path.resolve(import.meta.dirname);
export const APP_ROOT = path.resolve(SCRIPT_DIR, '..');
export const REPO_ROOT = path.resolve(APP_ROOT, '..', '..');
export const DEFAULT_EXE = path.join(REPO_ROOT, 'releases', 'Agentic Studio-win32-x64', identity.EXE_NAME);
export const FIXTURE_PATH = path.join(APP_ROOT, 'tests', 'fixtures', 'codex-animation-server.cjs');
export const DEFAULT_TIMEOUT_MS = 90000;
export const ALLOWED_RESOURCE_ERROR_URLS = Object.freeze([
  /^file:\/\/\/[a-z]:\/assets\/legacy-utilities\.css$/i,
  /^file:\/\/\/[a-z]:\/assets\/current-chat\/layout\.css$/i,
]);

export function parseCliArgs(argv = [], { cwd = process.cwd(), env = process.env } = {}) {
  const options = {
    exe: env.AGENTIC_STUDIO_EXE ? path.resolve(cwd, env.AGENTIC_STUDIO_EXE) : DEFAULT_EXE,
    reportPath: null, screenshotsDir: null, json: false, help: false, keepProfile: false,
    timeoutMs: DEFAULT_TIMEOUT_MS, errors: [],
  };
  const valueOf = (arg, i) => {
    const eq = arg.indexOf('=');
    if (eq !== -1) return { value: arg.slice(eq + 1), next: i };
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) return { value: null, next: i };
    return { value, next: i + 1 };
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--keep-profile') options.keepProfile = true;
    else if (arg === '--exe' || arg.startsWith('--exe=')) {
      const { value, next } = valueOf(arg, i);
      if (!value) options.errors.push('--exe requires a path.');
      else options.exe = path.resolve(cwd, value);
      i = next;
    } else if (arg === '--report' || arg.startsWith('--report=')) {
      const { value, next } = valueOf(arg, i);
      if (!value) options.errors.push('--report requires a path.');
      else options.reportPath = path.resolve(cwd, value);
      i = next;
    } else if (arg === '--screenshots' || arg.startsWith('--screenshots=')) {
      const { value, next } = valueOf(arg, i);
      if (!value) options.errors.push('--screenshots requires a directory.');
      else options.screenshotsDir = path.resolve(cwd, value);
      i = next;
    } else if (arg === '--timeout' || arg.startsWith('--timeout=')) {
      const { value, next } = valueOf(arg, i);
      if (!value || !/^\d+$/.test(value)) options.errors.push('--timeout must be an integer number of milliseconds.');
      else options.timeoutMs = Math.max(10000, Math.min(600000, Number(value)));
      i = next;
    } else options.errors.push(`Unknown argument: ${arg}`);
  }
  return options;
}

export function usage() {
  return [
    'Usage: node scripts/packaged-animation-smoke.mjs [options]',
    '',
    'Runs the installed/packaged animation smoke against a visible, focused Agentic Studio window.',
    'Close every running Agentic Studio instance before launching the smoke.',
    '',
    'Options:',
    '  --exe <path>          Installed or unpacked Agentic Studio executable (default: releases/Agentic Studio-win32-x64/Agentic Studio.exe).',
    '  --report <path>       Write the full JSON report to this file.',
    '  --screenshots <dir>   Save visual evidence PNGs for pet, thinking, Chat and Code states.',
    '  --timeout <ms>        Overall launch/readiness timeout budget (10000-600000, default 90000).',
    '  --json                Print the full JSON report to stdout.',
    '  --keep-profile        Keep the isolated temporary profile for inspection.',
    '  --help, -h            Show this help and exit.',
  ].join('\n');
}

/** Returns why a failed request/log entry is tolerated, or null when it must fail the smoke. */
export function allowedResourceError(entry = {}) {
  const url = String(entry.url ?? '');
  const text = String(entry.text ?? entry.errorText ?? '');
  const fileNotFound = /ERR_FILE_NOT_FOUND|Failed to load resource/i.test(text);
  if (fileNotFound && ALLOWED_RESOURCE_ERROR_URLS.some((pattern) => pattern.test(url))) return 'pre-existing_missing_css_link';
  return null;
}

export function findPackagedApp(exePath) {
  const exe = path.resolve(exePath);
  const appDir = path.dirname(exe);
  const asar = path.join(appDir, 'resources', 'app.asar');
  const result = { exe, appDir, asar, exists: fs.existsSync(exe), packaged: false, asarExists: fs.existsSync(asar), error: null };
  if (!result.exists) { result.error = 'executable_missing'; return result; }
  if (!result.asarExists) { result.error = 'app_asar_missing'; return result; }
  result.packaged = true;
  return result;
}

export function createFixtureProfile(profile) {
  const workspace = path.join(profile, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(path.join(profile, 'workspaces', 'chat'), { recursive: true });
  fs.mkdirSync(path.join(profile, 'workspaces', 'cowork'), { recursive: true });
  fs.mkdirSync(path.join(profile, 'codex-home'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'preferences.json'), JSON.stringify({
    cwd: workspace, theme: 'light', model: 'fixture', effort: 'low', mode: 'code',
    threadIds: [], archivedThreadIds: [], threadMetadata: {}, stats: {},
    activity: { startedAt: new Date().toISOString(), days: {} },
    displayName: '', sidebarWidth: 288, sidebarCollapsed: false, onboarded: true,
  }, null, 2));
  return { workspace, codexHome: path.join(profile, 'codex-home') };
}

export function fixtureWrapperContent(nodePath = process.execPath, fixturePath = FIXTURE_PATH) {
  return `@echo off\r\n"${nodePath}" "${fixturePath}" %*\r\n`;
}

function hashText(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 16);
}

function readProcessList() {
  const result = spawnSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
  return (result.stdout || '').split(/\r?\n/).map((line) => {
    const match = line.match(/^"([^"]+)","(\d+)"/);
    return match ? { name: match[1], pid: Number(match[2]) } : null;
  }).filter(Boolean);
}

export function runningAppProcesses() {
  const exeName = identity.EXE_NAME.toLowerCase();
  return readProcessList().filter((entry) => entry.name.toLowerCase() === exeName);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  });
}

const INSTRUMENTATION = `(() => {
  if (window.__animDiag) return;
  const diag = window.__animDiag = {
    raf: { created: 0, fired: 0, cancelled: 0, active: new Map(), ids: 0 },
    timers: { active: new Map(), ids: 0, created: 0 },
    waapi: { created: [], cancelled: 0 },
    webgl: { draws: 0, contexts: 0, loseContextCalls: 0 },
    errors: [],
  };
  const stack = () => (new Error().stack || '').split('\\n').slice(2, 7).map((line) => line.trim()).join(' | ').slice(0, 400);
  const origRAF = window.requestAnimationFrame.bind(window);
  const origCancelRAF = window.cancelAnimationFrame.bind(window);
  window.requestAnimationFrame = function(callback) {
    const id = ++diag.raf.ids;
    diag.raf.created += 1;
    diag.raf.active.set(id, stack());
    return origRAF((timestamp) => {
      diag.raf.fired += 1;
      diag.raf.active.delete(id);
      try { return callback(timestamp); } catch (error) { diag.errors.push('raf:' + (error && error.stack || error)); throw error; }
    });
  };
  window.cancelAnimationFrame = function(id) {
    if (diag.raf.active.has(id)) diag.raf.cancelled += 1;
    diag.raf.active.delete(id);
    return origCancelRAF(id);
  };
  const origSetTimeout = window.setTimeout.bind(window);
  const origClearTimeout = window.clearTimeout.bind(window);
  window.setTimeout = function(callback, ms, ...args) {
    let id;
    const record = stack();
    id = origSetTimeout(() => {
      diag.timers.active.delete(id);
      try { return typeof callback === 'function' ? callback(...args) : null; }
      catch (error) { diag.errors.push('timeout:' + (error && error.stack || error)); throw error; }
    }, ms);
    diag.timers.created += 1;
    diag.timers.active.set(id, record);
    return id;
  };
  window.clearTimeout = function(id) { diag.timers.active.delete(id); return origClearTimeout(id); };
  if (window.Element && Element.prototype.animate) {
    const origAnimate = Element.prototype.animate;
    Element.prototype.animate = function(keyframes, options) {
      const animation = origAnimate.call(this, keyframes, options);
      diag.waapi.created.push({ at: Math.round(performance.now()), target: this.tagName + '.' + String(this.getAttribute('class') || '').slice(0, 80) });
      const origCancel = animation.cancel?.bind(animation);
      if (origCancel) animation.cancel = function() { diag.waapi.cancelled += 1; return origCancel(); };
      return animation;
    };
  }
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(type, options) {
    const context = origGetContext.call(this, type, options);
    if (context && /webgl/i.test(String(type)) && !context.__animSmokeWrapped) {
      context.__animSmokeWrapped = true;
      diag.webgl.contexts += 1;
      for (const method of ['drawArrays', 'drawElements']) {
        const original = context[method]?.bind(context);
        if (original) context[method] = function(...args) { diag.webgl.draws += 1; return original(...args); };
      }
      const originalLose = context.getExtension?.bind(context);
      if (originalLose) context.getExtension = function(name) {
        const extension = originalLose(name);
        if (extension && name === 'WEBGL_lose_context' && extension.loseContext) {
          const lose = extension.loseContext.bind(extension);
          extension.loseContext = function() { diag.webgl.loseContextCalls += 1; return lose(); };
        }
        return extension;
      };
    }
    return context;
  };
  window.addEventListener('error', (event) => diag.errors.push('error:' + (event.message || event.error)));
  window.addEventListener('unhandledrejection', (event) => diag.errors.push('rejection:' + (event.reason?.stack || event.reason)));
})();`;

const PAGE_HELPERS = `(() => {
  const diag = window.__animDiag;
  const pet = () => {
    const slots = [...document.querySelectorAll('.sc-pet-animation')];
    const slot = slots[0] || null;
    const svg = slot?.querySelector('svg') || null;
    const html = svg ? svg.outerHTML : '';
    let hash = 0;
    for (let i = 0; i < html.length; i += 1) hash = ((hash << 5) - hash + html.charCodeAt(i)) | 0;
    return { slotCount: slots.length, svgCount: slot ? slot.querySelectorAll('svg').length : 0, ready: slot?.hasAttribute('data-ready') ?? false, hash, htmlLength: html.length, opacity: slot ? getComputedStyle(slot).opacity : null };
  };
  const pane = () => document.querySelector('.source-chat-tile-content');
  const landing = () => {
    const p = pane();
    const layers = p ? [...p.children].filter((el) => el.getAttribute('aria-hidden') === 'true') : [];
    const layer = layers[0] || null;
    const canvas = layer?.querySelector('canvas') || null;
    return {
      paneCount: document.querySelectorAll('.source-chat-tile-content').length,
      surface: p?.getAttribute('data-surface') ?? null,
      home: p?.getAttribute('data-home') ?? null,
      section: p?.getAttribute('data-section') ?? null,
      layerCount: layers.length,
      layerClass: layer ? String(layer.className).slice(0, 100) : null,
      canvasCount: layer ? layer.querySelectorAll('canvas').length : 0,
      totalCanvasCount: document.querySelectorAll('canvas').length,
      canvasWidth: canvas?.width ?? null,
      canvasHeight: canvas?.height ?? null,
      canvasState: canvas?.dataset?.state ?? null,
      landingTexture: layer?.dataset?.landingTexture ?? null,
    };
  };
  const vis = () => ({ hidden: document.hidden, visibilityState: document.visibilityState, focus: document.hasFocus(), innerWidth, innerHeight });
  const mode = () => ({ selectedMode: document.querySelector('.df-app-switch [aria-checked=true]')?.dataset?.mode ?? null, surface: pane()?.getAttribute('data-surface') ?? null });
  const workingAnims = () => {
    const root = document.querySelector('[data-testid=code-working-line]');
    if (!root) return [];
    return [...document.getAnimations()].filter((animation) => animation.effect?.target && (root === animation.effect.target || root.contains(animation.effect.target))).map((animation) => {
      const timing = animation.effect.getComputedTiming?.() || {};
      const target = animation.effect.target;
      return {
        state: animation.playState, currentTime: Math.round(Number(animation.currentTime) || 0), duration: timing.duration ?? null, iterations: timing.iterations ?? null,
        name: animation.animationName || animation.constructor.name, targetTag: target.tagName, targetClass: String(target.className || '').slice(0, 60),
      };
    });
  };
  const working = () => {
    const root = document.querySelector('[data-testid=code-working-line]');
    return {
      present: !!root, turnWorking: root?.getAttribute('data-turn-working') ?? null, htmlLength: root?.outerHTML?.length ?? 0,
      statusRunning: document.querySelector('.source-transcript-status')?.getAttribute('data-transcript-status') ?? null,
      busyCount: document.querySelectorAll('[data-cds=TurnStatus][data-state=busy]').length,
      markCount: document.querySelectorAll('[data-testid=TurnStatusClayMark]').length,
      markSvgCount: document.querySelectorAll('[data-testid=TurnStatusClayMark] svg, [data-testid=TurnStatusClayMark] img').length,
      workingLineCount: document.querySelectorAll('[data-testid=code-working-line]').length,
      anims: workingAnims(),
      waapiCreated: diag?.waapi?.created?.length ?? null,
      waapiCancelled: diag?.waapi?.cancelled ?? null,
    };
  };
  window.__animSmoke = {
    state() {
      return { vis: vis(), mode: mode(), pet: pet(), landing: landing(), diagnosticsErrors: [...(diag?.errors || [])] };
    },
    measure(ms) {
      return new Promise((resolve) => {
        const startPet = pet();
        const startLanding = landing();
        const start = { draws: diag?.webgl?.draws ?? 0, rafFired: diag?.raf?.fired ?? 0, rafCreated: diag?.raf?.created ?? 0, waapiCreated: diag?.waapi?.created?.length ?? 0, errors: (diag?.errors || []).length };
        const hashes = new Set([startPet.hash]);
        let mutations = 0;
        const slot = document.querySelector('.sc-pet-animation');
        const observer = slot ? new MutationObserver((records) => { mutations += records.length; }) : null;
        observer?.observe(slot, { subtree: true, childList: true, attributes: true, characterData: true });
        const interval = setInterval(() => hashes.add(pet().hash), 80);
        setTimeout(() => {
          clearInterval(interval);
          observer?.disconnect();
          const endPet = pet();
          const endLanding = landing();
          const activeRafStacks = [...(diag?.raf?.active?.values?.() || [])];
          const activeTimerStacks = [...(diag?.timers?.active?.values?.() || [])];
          resolve({
            ms,
            vis: vis(),
            pet: { ...endPet, slotCountStart: startPet.slotCount, changed: hashes.size > 1 || mutations > 0, hashes: hashes.size, mutations },
            landing: {
              ...endLanding, drawsDelta: (diag?.webgl?.draws ?? 0) - start.draws,
              landingCanvasAttached: endLanding.canvasCount === 1, canvasIdsStart: startLanding.canvasCount,
            },
            raf: { firedDelta: (diag?.raf?.fired ?? 0) - start.rafFired, createdDelta: (diag?.raf?.created ?? 0) - start.rafCreated, activeCount: activeRafStacks.length, activeStacks: activeRafStacks },
            timers: { activeCount: activeTimerStacks.length, activeStacks: activeTimerStacks },
            waapiCreated: diag?.waapi?.created?.length ?? 0,
            waapiCreatedDelta: (diag?.waapi?.created?.length ?? 0) - start.waapiCreated,
            newDiagnosticsErrors: (diag?.errors || []).slice(start.errors),
          });
        }, ms);
      });
    },
    working,
    workingAnims,
    activeOtherAnimations() {
      const root = document.querySelector('[data-testid=code-working-line]');
      const status = document.querySelector('.source-transcript-status');
      return [...document.getAnimations()].filter((animation) => {
        const target = animation.effect?.target;
        if (!target) return false;
        return (root && (root === target || root.contains(target))) || (status && (status === target || status.contains(target))) || target.closest?.('[data-testid=TurnStatusClayMark]');
      }).map((animation) => ({ state: animation.playState, target: animation.effect.target?.tagName, cls: String(animation.effect.target?.className || '').slice(0, 60), currentTime: Math.round(Number(animation.currentTime) || 0) }));
    },
    clickMode(target) {
      if (target === 'code') {
        const button = document.querySelector('.df-app-switch [data-mode=code]');
        if (!button) return false;
        button.click();
        return 'clicked';
      }
      if (target === 'chat') {
        const direct = document.querySelector('.df-app-switch [data-mode=chat]');
        if (direct) {
          direct.click();
          return 'clicked';
        }
        // A fresh profile starts on Code, so the shell's remembered home surface is
        // still its default "cowork"; the home segment leads to the Cowork coming-soon
        // page, whose "Open Chat" action switches to Chat.
        const home = document.querySelector('.df-app-switch [role=radio]:not([data-mode=code])');
        if (!home) return false;
        home.click();
        return 'cowork';
      }
      return false;
    },
    newSession() {
      const button = [...document.querySelectorAll('button.source-sidebar-nav-row')].find((el) => /\\bNew\\b/.test((el.innerText || '').trim()));
      if (!button) return false;
      button.click();
      return true;
    },
    insertPrompt(text) {
      const editor = document.querySelector('[role=textbox][aria-label="Message DeepSeek"]');
      if (!editor) return 'no_editor';
      editor.focus();
      const inserted = document.execCommand('insertText', false, text);
      return inserted ? 'inserted' : 'insert_failed';
    },
    sendPrompt() {
      const button = document.querySelector('[data-testid=code-prompt-send]') || document.querySelector('button[aria-label="Send message"]');
      if (!button) return 'no_send_button';
      button.click();
      return 'clicked';
    },
    setReducedMotion(reduce) {
      const root = document.documentElement;
      if (reduce) {
        root.dataset.reduceMotion = 'true';
        root.dataset.localMotion = 'reduce';
      } else {
        delete root.dataset.reduceMotion;
        root.dataset.localMotion = 'system';
      }
      window.dispatchEvent(new Event('local-motion-change'));
      return { reduceMotion: root.dataset.reduceMotion ?? null, localMotion: root.dataset.localMotion ?? null };
    },
  };
})();`;

function selectNewStacks(afterStacks, baselineSet) {
  return [...new Set(afterStacks.filter((entry) => !baselineSet.has(entry)))];
}

export async function runPackagedAnimationSmoke(options = {}) {
  const exeInfo = findPackagedApp(options.exe ?? DEFAULT_EXE);
  if (options.help) return { help: true, usage: usage() };
  if (options.errors?.length) throw new Error(options.errors.join(' '));
  if (process.platform !== 'win32') throw new Error('packaged-animation-smoke.mjs must run on Windows.');
  if (!exeInfo.packaged) throw new Error(`Not a packaged build (${exeInfo.error}): ${exeInfo.exe}`);
  const running = runningAppProcesses();
  if (!options.allowRunningApp && running.length) {
    throw new Error(`Close every running ${identity.PRODUCT_NAME} instance before running the animation smoke (found PIDs: ${running.map((entry) => entry.pid).join(', ')}).`);
  }
  if (!fs.existsSync(FIXTURE_PATH)) throw new Error(`Animation fixture missing: ${FIXTURE_PATH}`);

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'agentic-animation-smoke-'));
  const fixtureProfile = createFixtureProfile(profile);
  const wrapper = path.join(profile, 'codex-animation-fixture.cmd');
  fs.writeFileSync(wrapper, fixtureWrapperContent(process.execPath, FIXTURE_PATH));
  const port = await freePort();
  const screenshotsDir = options.screenshotsDir;
  if (screenshotsDir) fs.mkdirSync(screenshotsDir, { recursive: true });

  const env = {
    ...process.env,
    CODE_DESKTOP_DATA: profile,
    CODEX_HOME: fixtureProfile.codexHome,
    CODEX_BINARY: wrapper,
    OPENCLAUDE_DISABLE_DEEP_LINKS: '1',
    ELECTRON_ENABLE_LOGGING: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CODE_DESKTOP_OFFSCREEN_LAUNCH;
  delete env.CODE_DESKTOP_CORE;
  delete env.AGENTIC_STUDIO_EXE;

  const flags = [
    `--remote-debugging-port=${port}`,
    '--disable-features=CalculateNativeWinOcclusion',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
  ];
  const startedAt = new Date().toISOString();
  let child;
  let stdout = '';
  let stderr = '';
  let exited = null;
  const report = {
    exe: exeInfo.exe, appDir: exeInfo.appDir, asar: exeInfo.asar, profile, fixture: FIXTURE_PATH,
    startedAt, passed: false, phase: 'launch',
    checks: {}, evidence: {},
    runtimeErrors: [], consoleErrors: [], logErrors: [], failedRequests: [], allowedResourceErrors: [],
  };
  let reportPhase = report.phase;
  Object.defineProperty(report, 'phase', {
    enumerable: true,
    get: () => reportPhase,
    set: (value) => {
      reportPhase = value;
      if (options.reportPath) {
        try { fs.writeFileSync(options.reportPath, JSON.stringify({ ...report, partial: true }, null, 2)); } catch { /* best effort progress */ }
      }
    },
  });
  let ws;
  try {
    child = spawn(exeInfo.exe, flags, { cwd: exeInfo.appDir, env, windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
    report.appPid = child.pid;
    child.stdout.on('data', (chunk) => { stdout = (stdout + String(chunk)).slice(-65536); });
    child.stderr.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-65536); });
    child.on('exit', (code, signal) => { exited = { code, signal }; });

    const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let target;
    while (Date.now() < deadline) {
      if (exited) throw new Error(`App exited before the debugger was ready: ${JSON.stringify(exited)}`);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (response.ok) {
          const targets = await response.json();
          target = targets.find((entry) => entry.type === 'page' && /index\.html/.test(entry.url ?? '')) ?? targets.find((entry) => entry.type === 'page');
          if (target?.webSocketDebuggerUrl) break;
        }
      } catch { /* retry until deadline */ }
      await delay(200);
    }
    if (!target?.webSocketDebuggerUrl) throw new Error(`No debuggable page target on port ${port} within ${options.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`);
    report.target = { id: target.id, title: target.title, url: target.url, type: target.type };

    report.phase = 'connect';
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('CDP WebSocket connection failed')); });
    let seq = 0;
    const pending = new Map();
    const requestUrls = new Map();
    let reloading = false;
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') {
        report.runtimeErrors.push(message.params.exceptionDetails?.exception?.description ?? message.params.exceptionDetails?.text ?? 'exception');
      } else if (message.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(message.params.type)) {
        report.consoleErrors.push(message.params.args?.map((arg) => arg.value ?? arg.description ?? '').join(' ').slice(0, 600));
      } else if (message.method === 'Log.entryAdded' && message.params.entry?.level === 'error') {
        report.logErrors.push({ text: message.params.entry.text, url: message.params.entry.url });
      } else if (message.method === 'Network.requestWillBeSent') {
        requestUrls.set(message.params.requestId, message.params.request?.url ?? '');
      } else if (message.method === 'Network.loadingFailed') {
        const url = requestUrls.get(message.params.requestId) ?? '';
        const entry = { url, errorText: message.params.errorText, canceled: Boolean(message.params.canceled), type: message.params.type };
        if (entry.canceled && reloading) report.allowedResourceErrors.push({ ...entry, reason: 'reload_cancelled' });
        else report.failedRequests.push(entry);
      } else if (message.method === 'Network.responseReceived' && message.params.response?.status >= 400) {
        report.failedRequests.push({ url: message.params.response.url, status: message.params.response.status, type: message.params.type });
      }
    };
    const send = (method, params = {}, timeoutMs = 20000) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`CDP request timed out: ${method}`));
        }
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'evaluate exception');
      return result.result?.value;
    };
    await send('Runtime.enable');
    await send('Log.enable');
    await send('Network.enable');
    await send('Page.enable');
    try { await send('Page.bringToFront', {}, 5000); } catch { /* focus also applied through the native window helper */ }
    await evaluate(INSTRUMENTATION);
    await evaluate(PAGE_HELPERS);

    let windowHandle = null;
    const windowAction = (action, width, height) => {
      const result = windowActionForPid(child.pid, action, width, height, windowHandle);
      if (result?.hwnd) windowHandle = result.hwnd;
      return result;
    };
    const setPhase = (phase) => {
      report.phase = phase;
    };
    void setPhase;
    const captureScreenshot = async (name) => {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const buffer = Buffer.from(shot.data, 'base64');
      if (screenshotsDir && name) fs.writeFileSync(path.join(screenshotsDir, `${name}.png`), buffer);
      return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    };
    const bringVisibleFocused = async () => {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        windowAction('top');
        try { await send('Page.bringToFront'); } catch { /* native top already focused */ }
        await delay(350);
        const vis = await evaluate('window.__animSmoke.state().vis');
        if (!vis.hidden && vis.focus) return vis;
      }
      return evaluate('window.__animSmoke.state().vis');
    };
    const waitFor = async (label, predicate, timeoutMs = 30000, intervalMs = 150) => {
      const until = Date.now() + timeoutMs;
      let last;
      while (Date.now() < until) {
        if (exited) throw new Error(`App exited while waiting for ${label}: ${JSON.stringify(exited)}`);
        try { last = await evaluate(predicate); } catch (error) { last = { error: String(error) }; }
        if (last === true || (last && last.ok === true)) return last;
        await delay(intervalMs);
      }
      throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
    };
    const waitMode = async (mode, timeoutMs = 8000) => waitFor(`mode ${mode}`, `(() => { const s = window.__animSmoke.state(); return s.mode.surface === ${JSON.stringify(mode)} && !s.vis.hidden; })()`, timeoutMs);
    const measure = (ms) => evaluate(`window.__animSmoke.measure(${ms})`);
    const state = () => evaluate('window.__animSmoke.state()');
    const waitLandingReady = async (timeoutMs = 20000) => {
      await waitFor('code home animations ready', `(() => { const s = window.__animSmoke.state(); return { ok: s.mode.surface === 'code' && s.pet.slotCount === 1 && s.pet.svgCount >= 1 && s.landing.paneCount === 1 && s.landing.layerCount === 1 && s.landing.canvasCount === 1 && s.landing.landingTexture === 'canvas', state: s }; })()`, timeoutMs, 200);
      await delay(300);
    };
    const switchMode = async (mode) => {
      const clicked = await evaluate(`window.__animSmoke.clickMode(${JSON.stringify(mode)})`);
      if (!clicked) throw new Error(`Mode button not found: ${mode}`);
      if (clicked === 'cowork') {
        await waitFor('Open Chat action', `(() => {
          const button = [...document.querySelectorAll('button')].find((el) => /\\bOpen Chat\\b/.test((el.innerText || '').trim()));
          if (!button) return false;
          button.click();
          return true;
        })()`, 8000, 150);
      }
      await waitMode(mode);
      if (mode === 'code') await waitLandingReady();
      await delay(400);
    };

    // Wait for the packaged window and app shell.
    report.phase = 'ready';
    let ready = false;
    while (Date.now() < deadline) {
      if (exited) throw new Error(`App exited before the renderer became ready: ${JSON.stringify(exited)}`);
      try {
        ready = await evaluate(`Boolean(document.querySelector('.sc-pet-animation')) && Boolean(document.querySelector('.source-chat-tile-content'))`);
      } catch { ready = false; }
      if (ready) break;
      await delay(250);
    }
    report.checks.rendererReady = ready;
    if (!ready) throw new Error('Packaged renderer did not reach the Code home');
    report.target.urlAfterReady = await evaluate('location.href');
    report.checks.packagedFileUrl = /^file:\/\//.test(report.target.urlAfterReady ?? '') && /app\.asar/i.test(report.target.urlAfterReady ?? '');
    report.evidence.initialVisibility = await bringVisibleFocused();
    report.checks.visibleAndFocused = report.evidence.initialVisibility.hidden === false && report.evidence.initialVisibility.focus === true;
    if (!report.checks.visibleAndFocused) throw new Error(`Animation smoke requires a visible, focused window: ${JSON.stringify(report.evidence.initialVisibility)}`);

    // Let the landing reveal delay pass and the lazy texture chunk mount.
    report.phase = 'initial-animations';
    let initialMeasure = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      initialMeasure = await measure(1200);
      const current = await state();
      const landingReady = current.landing.canvasCount === 1 && current.landing.layerCount === 1;
      if (landingReady && initialMeasure.landing.drawsDelta > 0 && initialMeasure.pet.changed) break;
      await bringVisibleFocused();
      await delay(300);
    }
    report.evidence.initialPet = initialMeasure.pet;
    report.evidence.initialLanding = initialMeasure.landing;
    report.evidence.initialRaf = { firedDelta: initialMeasure.raf.firedDelta, activeCount: initialMeasure.raf.activeCount };
    const initialShotA = await captureScreenshot();
    await delay(700);
    const initialShotB = await captureScreenshot('01-code-home');
    report.evidence.initialScreenshots = { a: initialShotA, b: initialShotB, changed: initialShotA !== initialShotB };
    report.checks.petMountedOnce = initialMeasure.pet.slotCount === 1 && initialMeasure.pet.svgCount >= 1;
    report.checks.petMoving = initialMeasure.pet.changed === true && initialMeasure.pet.mutations > 0;
    report.checks.landingCanvasActive = initialMeasure.landing.paneCount === 1 && initialMeasure.landing.layerCount === 1
      && initialMeasure.landing.canvasCount === 1 && initialMeasure.landing.drawsDelta > 0;
    report.checks.initialVisualChanged = initialShotA !== initialShotB;

    const baseline = initialMeasure;

    // Repeated Chat -> Code switches must remount and animate pet/landing every time.
    report.phase = 'mode-switches';
    const cycles = [];
    for (let index = 0; index < 3; index += 1) {
      await bringVisibleFocused();
      await switchMode('chat');
      const chatState = await state();
      const chatShot = await captureScreenshot(index === 0 ? '04-chat' : undefined);
      await switchMode('code');
      const codeState = await state();
      const codeMeasure = await measure(1000);
      const codeShot = await captureScreenshot(index === 0 ? '05-code-after-cycle' : undefined);
      cycles.push({
        index,
        chat: { state: chatState, screenshot: chatShot },
        code: { state: codeState, measure: { pet: codeMeasure.pet, landing: codeMeasure.landing, vis: codeMeasure.vis }, screenshot: codeShot },
      });
    }
    report.evidence.modeCycles = cycles;
    report.checks.repeatedChatCodeNoFreeze = cycles.every((cycle) => cycle.code.state.mode.surface === 'code'
      && cycle.code.state.pet.slotCount === 1 && cycle.code.state.pet.svgCount >= 1
      && cycle.code.measure.pet.changed && cycle.code.measure.landing.canvasCount === 1 && cycle.code.measure.landing.drawsDelta > 0);
    report.checks.repeatedChatCodeNoDuplicateInstances = cycles.every((cycle) => cycle.chat.state.pet.slotCount === 0
      && cycle.code.state.pet.slotCount === 1
      && cycle.code.state.landing.paneCount === 1 && cycle.code.state.landing.layerCount === 1 && cycle.code.state.landing.canvasCount === 1);

    // New session after switching still mounts/animate pet and landing.
    report.phase = 'new-session-after-switch';
    const newAfter = await evaluate('window.__animSmoke.newSession()');
    if (!newAfter) throw new Error('New session button not found after switch');
    await delay(500);
    await bringVisibleFocused();
    await waitLandingReady();
    const newSessionState = await state();
    const newSessionMeasure = await measure(1100);
    const newSessionShot = await captureScreenshot('06-new-session-after-switch');
    report.evidence.newSessionAfterSwitch = { state: newSessionState, measure: { pet: newSessionMeasure.pet, landing: newSessionMeasure.landing, vis: newSessionMeasure.vis }, screenshot: newSessionShot };
    report.checks.newSessionAfterSwitchAnimates = newSessionState.pet.slotCount === 1 && newSessionState.pet.svgCount >= 1
      && newSessionMeasure.pet.changed && newSessionMeasure.landing.canvasCount === 1 && newSessionMeasure.landing.drawsDelta > 0;

    // Reduced motion toggle on Code home: decorative animations stop, DOM remains intact, restoring resumes.
    report.phase = 'reduced-motion';
    await evaluate('window.__animSmoke.setReducedMotion(true)');
    await delay(900);
    const reducedState = await state();
    const reducedMeasure = await measure(900);
    await evaluate('window.__animSmoke.setReducedMotion(false)');
    await delay(900);
    const restoredState = await state();
    const restoredMeasure = await measure(1200);
    report.evidence.reducedMotion = {
      reduced: { state: reducedState, measure: { petChanged: reducedMeasure.pet.changed, petMutations: reducedMeasure.pet.mutations, petSvgCount: reducedMeasure.pet.svgCount, landingDrawsDelta: reducedMeasure.landing.drawsDelta, rafFiredDelta: reducedMeasure.raf.firedDelta, landing: reducedMeasure.landing } },
      restored: { state: restoredState, measure: { petChanged: restoredMeasure.pet.changed, petMutations: restoredMeasure.pet.mutations, landingDrawsDelta: restoredMeasure.landing.drawsDelta, rafFiredDelta: restoredMeasure.raf.firedDelta, landing: restoredMeasure.landing } },
    };
    report.checks.reducedMotionStopsDecorativeAnimations = reducedState.pet.slotCount === 1 && reducedState.pet.svgCount >= 1
      && reducedMeasure.pet.changed === false && reducedMeasure.landing.canvasCount === 1 && reducedMeasure.landing.drawsDelta === 0;
    report.checks.restoredMotionResumesAnimations = restoredMeasure.pet.changed === true
      && restoredMeasure.landing.canvasCount === 1 && restoredMeasure.landing.drawsDelta > 0;

    // Window lifecycle: visible/focused restore after minimize, hide and resize.
    report.phase = 'window-lifecycle';
    const windowChecks = {};
    windowAction('min');
    await delay(700);
    const minimizedVis = await evaluate('window.__animSmoke.state().vis');
    windowAction('top');
    await delay(600);
    const afterMinimize = await bringVisibleFocused();
    const afterMinimizeMeasure = await measure(1000);
    windowChecks.minimize = { whileMinimized: minimizedVis, restored: afterMinimize, petChanged: afterMinimizeMeasure.pet.changed, landingDrawsDelta: afterMinimizeMeasure.landing.drawsDelta };

    windowAction('hide');
    await delay(700);
    const hiddenVis = await evaluate('window.__animSmoke.state().vis');
    windowAction('top');
    await delay(600);
    const afterShow = await bringVisibleFocused();
    const afterShowMeasure = await measure(1000);
    windowChecks.hide = { whileHidden: hiddenVis, shown: afterShow, petChanged: afterShowMeasure.pet.changed, landingDrawsDelta: afterShowMeasure.landing.drawsDelta };

    windowAction('resize', 960, 700);
    await delay(500);
    const resizedVis = await bringVisibleFocused();
    const resizedMeasure = await measure(900);
    windowAction('resize', 1280, 820);
    await delay(500);
    const restoredSizeVis = await bringVisibleFocused();
    const restoredSizeMeasure = await measure(900);
    windowChecks.resize = {
      resized: { vis: resizedVis, petChanged: resizedMeasure.pet.changed, landingDrawsDelta: resizedMeasure.landing.drawsDelta, landing: resizedMeasure.landing },
      restored: { vis: restoredSizeVis, petChanged: restoredSizeMeasure.pet.changed, landingDrawsDelta: restoredSizeMeasure.landing.drawsDelta, landing: restoredSizeMeasure.landing },
    };
    report.evidence.windowLifecycle = windowChecks;
    report.checks.windowMinimizeRestoreResumes = afterMinimize.hidden === false && afterMinimize.focus === true && afterMinimizeMeasure.pet.changed && afterMinimizeMeasure.landing.drawsDelta > 0;
    report.checks.windowHideShowResumes = afterShow.hidden === false && afterShow.focus === true && afterShowMeasure.pet.changed && afterShowMeasure.landing.drawsDelta > 0;
    report.checks.windowResizeKeepsAnimating = resizedVis.hidden === false && resizedMeasure.pet.changed && resizedMeasure.landing.drawsDelta > 0
      && restoredSizeVis.hidden === false && restoredSizeMeasure.pet.changed && restoredSizeMeasure.landing.drawsDelta > 0;

    // Thinking / working line: submit the deterministic held turn and sample its animation lifecycle.
    report.phase = 'thinking';
    const newClicked = await evaluate('window.__animSmoke.newSession()');
    if (!newClicked) throw new Error('New session button not found');
    await delay(600);
    const inserted = await evaluate(`window.__animSmoke.insertPrompt('fixture:hold')`);
    if (inserted !== 'inserted') throw new Error(`Could not insert prompt: ${inserted}`);
    await delay(150);
    const sent = await evaluate('window.__animSmoke.sendPrompt()');
    if (sent !== 'clicked') throw new Error(`Could not send prompt: ${sent}`);
    const thinkingSamples = [];
    const sampleUntil = Date.now() + 4000;
    while (Date.now() < sampleUntil) {
      const sample = await evaluate(`(() => ({ t: Math.round(performance.now()), working: window.__animSmoke.working(), errors: [...(window.__animDiag?.errors || [])] }))()`);
      thinkingSamples.push(sample);
      const animated = sample.working.anims.some((animation) => animation.state === 'running' && (animation.duration ?? 0) > 0);
      if (animated && thinkingSamples.filter((entry) => entry.working.anims.some((animation) => animation.state === 'running' && (animation.duration ?? 0) > 0)).length >= 3) break;
      if (!sample.working.present && thinkingSamples.length > 6) break;
      await delay(180);
    }
    const thinkingShotA = await captureScreenshot();
    await delay(350);
    const thinkingShotB = await captureScreenshot('02-thinking');
    const animatedSamples = thinkingSamples.filter((sample) => sample.working.present && sample.working.anims.some((animation) => animation.state === 'running' && (animation.duration ?? 0) > 0));
    const progressed = animatedSamples.length >= 2 && animatedSamples.some((sample, index) => index > 0 && (
      sample.working.anims.some((animation, animIndex) => animation.currentTime > (animatedSamples[index - 1].working.anims[animIndex]?.currentTime ?? Number.MAX_SAFE_INTEGER))
      || sample.working.waapiCreated > animatedSamples[index - 1].working.waapiCreated
    ));
    report.evidence.thinking = {
      sampleCount: thinkingSamples.length,
      samples: thinkingSamples.map((sample) => ({
        t: sample.t, present: sample.working.present, turnWorking: sample.working.turnWorking,
        busyCount: sample.working.busyCount, markCount: sample.working.markCount, markSvgCount: sample.working.markSvgCount,
        workingLineCount: sample.working.workingLineCount, waapiCreated: sample.working.waapiCreated,
        anims: sample.working.anims,
      })),
      screenshots: { a: thinkingShotA, b: thinkingShotB, changed: thinkingShotA !== thinkingShotB },
    };
    report.checks.thinkingVisible = thinkingSamples.some((sample) => sample.working.present && sample.working.busyCount > 0);
    report.checks.thinkingAnimated = animatedSamples.length >= 2 && progressed;
    report.checks.thinkingVisualChanged = thinkingShotA !== thinkingShotB;

    // Wait for the held turn to complete, then verify teardown.
    report.phase = 'thinking-teardown';
    const completionStart = Date.now();
    await waitFor('held turn completion', `(() => { const w = window.__animSmoke.working(); return { ok: !w.present || (w.turnWorking !== 'true' && w.busyCount === 0 && w.anims.every((a) => a.state !== 'running')), working: w }; })()`, 20000, 250);
    report.evidence.thinkingCompletionMs = Date.now() - completionStart;
    await delay(800);
    const afterTeardown = await measure(900);
    const otherAnims = await evaluate('window.__animSmoke.activeOtherAnimations()');
    const workingAfter = await evaluate('window.__animSmoke.working()');
    const baselineRafStacks = new Set(baseline.raf.activeStacks);
    const newRafStacks = selectNewStacks(afterTeardown.raf.activeStacks, baselineRafStacks);
    report.evidence.teardown = {
      working: workingAfter, otherAnims, measure: {
        rafActiveCount: afterTeardown.raf.activeCount,
        rafFiredDelta: afterTeardown.raf.firedDelta,
        rafActiveStacks: afterTeardown.raf.activeStacks,
        newRafStacks,
        timersActiveCount: afterTeardown.timers.activeCount,
        waapiCreated: afterTeardown.waapiCreated, waapiCancelled: workingAfter.waapiCancelled,
        newDiagnosticsErrors: afterTeardown.newDiagnosticsErrors,
      },
      baselineRafActiveCount: baseline.raf.activeCount,
    };
    report.checks.thinkingTornDown = workingAfter.present === false || (workingAfter.turnWorking !== 'true' && workingAfter.busyCount === 0);
    report.checks.thinkingNoDuplicateInstances = workingAfter.workingLineCount <= 1 && workingAfter.markCount === 0;
    report.checks.thinkingAnimationsStopped = otherAnims.filter((animation) => animation.state === 'running').length === 0;
    report.checks.noLeakedRafAfterTeardown = newRafStacks.length === 0;
    const postShot = await captureScreenshot('03-after-thinking-teardown');
    report.evidence.teardown.screenshot = postShot;

    // Error and resource accounting.
    report.phase = 'cleanup';
    report.checks.noRuntimeExceptions = report.runtimeErrors.length === 0;
    report.checks.noConsoleErrors = report.consoleErrors.length === 0;
    const unexpectedLogErrors = report.logErrors.filter((entry) => !allowedResourceError(entry));
    const unexpectedFailedRequests = report.failedRequests.filter((entry) => !allowedResourceError(entry));
    report.allowedResourceErrors.push(...report.logErrors.filter((entry) => allowedResourceError(entry)).map((entry) => ({ ...entry, reason: allowedResourceError(entry) })));
    report.allowedResourceErrors.push(...report.failedRequests.filter((entry) => allowedResourceError(entry)).map((entry) => ({ ...entry, reason: allowedResourceError(entry), errorText: entry.errorText ?? 'HTTP failure' })));
    report.logErrors = unexpectedLogErrors;
    report.failedRequests = unexpectedFailedRequests;
    report.checks.noResourceErrors = unexpectedLogErrors.length === 0 && unexpectedFailedRequests.length === 0;
    const diagnosticsErrors = await evaluate('window.__animDiag?.errors ?? []');
    report.evidence.diagnosticsErrors = diagnosticsErrors;
    report.checks.noDiagnosticsErrors = diagnosticsErrors.length === 0;

    report.passed = Boolean(Object.values(report.checks).every(Boolean));
  } catch (error) {
    report.error = error?.stack ?? String(error);
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    if (child?.pid) {
      try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true }); } catch { /* ignore */ }
      const until = Date.now() + 6000;
      while (!exited && Date.now() < until) await delay(100);
      if (!exited) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        await delay(500);
      }
    }
    if (!options.keepProfile && profile.startsWith(os.tmpdir())) {
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch { /* best effort */ }
    }
    report.finishedAt = new Date().toISOString();
    report.logTail = { stdout: stdout.slice(-3000), stderr: stderr.slice(-5000) };
    if (options.reportPath) {
      fs.mkdirSync(path.dirname(options.reportPath), { recursive: true });
      fs.writeFileSync(options.reportPath, JSON.stringify(report, null, 2));
    }
    report.failedChecks = Object.entries(report.checks).filter(([, value]) => !value).map(([name]) => name);
  }
  return report;
}

function windowActionForPid(pid, action, width = 1000, height = 760, knownHwnd = null) {
  if (process.platform !== 'win32') return { ok: false, skipped: 'non-windows' };
  const ps = `
$sig = @"
using System;
using System.Runtime.InteropServices;
public class AnimWinOp {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int ht, bool repaint);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  public static readonly IntPtr TOPMOST = new IntPtr(-1);
}
"@
Add-Type -TypeDefinition $sig
$h = [IntPtr]0
$known = ${Number(knownHwnd ?? 0)}
if ($known -ne 0) {
  $candidate = [IntPtr]$known
  if ([AnimWinOp]::IsWindow($candidate)) { $h = $candidate }
}
if ($h -eq [IntPtr]0) {
  $p = $null
  for ($i = 0; $i -lt 20; $i++) {
    $p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
    if ($p) { $p.Refresh(); if ($p.MainWindowHandle -ne 0) { $h = $p.MainWindowHandle; break } }
    Start-Sleep -Milliseconds 200
  }
  if (-not $p) { Write-Output '{"ok":false,"why":"no-process"}'; exit }
}
if ($h -eq [IntPtr]0) { Write-Output '{"ok":false,"why":"no-window"}'; exit }
$action = '${action}'
switch ($action) {
  'min' { [void][AnimWinOp]::ShowWindow($h, 6) }
  'max' { [void][AnimWinOp]::ShowWindow($h, 3) }
  'restore' { [void][AnimWinOp]::ShowWindow($h, 9) }
  'hide' { [void][AnimWinOp]::ShowWindow($h, 0) }
  'show' { [void][AnimWinOp]::ShowWindow($h, 5) }
  'top' {
    if ([AnimWinOp]::IsIconic($h)) { [void][AnimWinOp]::ShowWindow($h, 9) }
    if (-not [AnimWinOp]::IsWindowVisible($h)) { [void][AnimWinOp]::ShowWindow($h, 5) }
    [void][AnimWinOp]::SetWindowPos($h, [AnimWinOp]::TOPMOST, 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040)
    [void][AnimWinOp]::SetForegroundWindow($h)
  }
  'resize' {
    if (-not [AnimWinOp]::IsWindowVisible($h)) { [void][AnimWinOp]::ShowWindow($h, 5) }
    if ([AnimWinOp]::IsIconic($h)) { [void][AnimWinOp]::ShowWindow($h, 9) }
    [void][AnimWinOp]::MoveWindow($h, 100, 100, ${Number(width)}, ${Number(height)}, $true)
  }
}
Write-Output ('{"ok":true,"action":"' + $action + '","visible":' + [AnimWinOp]::IsWindowVisible($h).ToString().ToLower() + ',"iconic":' + [AnimWinOp]::IsIconic($h).ToString().ToLower() + ',"hwnd":' + $h.ToInt64() + '}')
`;
  const result = spawnSync('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  const line = (result.stdout || '').trim().split(/\r?\n/).pop() || '';
  try { return JSON.parse(line); } catch { return { ok: false, raw: line, stderr: (result.stderr || '').slice(0, 500) }; }
}

function printSummary(report, fullJson) {
  if (fullJson) { console.log(JSON.stringify(report, null, 2)); return; }
  const lines = [
    `Packaged animation smoke: ${report.passed ? 'PASS' : 'FAIL'}`,
    `  exe: ${report.exe}`,
    `  target: ${report.target?.urlAfterReady ?? report.target?.url ?? '(none)'}`,
    `  failed checks: ${report.failedChecks?.join(', ') || '(none)'}`,
    ...Object.entries(report.checks).map(([name, value]) => `  ${value ? 'PASS' : 'FAIL'} ${name}`),
  ];
  if (report.error) lines.push(`  error: ${report.error.split('\n')[0]}`);
  if (report.reportWritten) lines.push(`  report: ${report.reportWritten}`);
  console.log(lines.join('\n'));
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.help) { console.log(usage()); return; }
  if (options.errors.length) { console.error(options.errors.join('\n')); process.exitCode = 2; return; }
  const report = await runPackagedAnimationSmoke(options);
  if (options.reportPath) report.reportWritten = options.reportPath;
  printSummary(report, options.json);
  process.exitCode = report.passed ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
