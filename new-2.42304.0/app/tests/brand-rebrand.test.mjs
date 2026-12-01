import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DATA_DIR_NAME, PRODUCT_NAME, PUBLISHER, APP_ID } from '../scripts/win-installer.mjs';

const appRoot = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(appRoot, file), 'utf8');

test('the app surfaces Agentic Studio without moving the pre-rename data folder', () => {
  const identity = createRequire(import.meta.url)('../electron/app-identity.cjs');
  assert.equal(PRODUCT_NAME, 'Agentic Studio');
  assert.equal(PUBLISHER, 'Agentic Studio');
  assert.equal(APP_ID, 'AgenticStudio.Desktop');
  assert.equal(DATA_DIR_NAME, 'OpenClaude Desktop');
  assert.equal(identity.DATA_DIR_NAME, DATA_DIR_NAME);

  const main = read('electron/main.cjs');
  assert.match(main, /app\.setPath\("userData", path\.join\(app\.getPath\("appData"\), DATA_DIR_NAME\)\)/,
    'the renamed app must keep reading the sessions it created before the rebrand');
  assert.match(main, /app\.setPath\("userData", process\.env\.CODE_DESKTOP_DATA\)/,
    'an isolated test profile still overrides the pinned folder');

  assert.match(read('index.html'), /<title>Agentic Studio<\/title>/);
  assert.match(read('src/source-onboarding.jsx'), /Agentic <em>Studio<\/em>/);
  assert.match(read('electron/app-menu.cjs'), /const APP_NAME = "Agentic Studio"/);
  assert.match(read('src/source-home.jsx'), /agentic-studio-symbol\.svg/);
  assert.doesNotMatch(read('src/source-home.jsx'), /claude-spark\.svg/);
  assert.match(read('src/source-settings-persona.jsx'), /agentic-studio-symbol\.svg/);

  assert.match(read('public/openclaude-icon.svg'), /Agentic Studio app icon/);
  assert.match(read('public/agentic-studio-symbol.svg'), /Agentic Studio symbol/);
});
