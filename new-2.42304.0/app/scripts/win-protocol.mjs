// Windows registers claude:// and agentic-studio:// under HKCU per user. The
// portable zip has no installer, so package-win writes two opt-in scripts beside
// the executable: running register-protocol.cmd points both schemes at this copy
// of the app, and unregister-protocol.cmd removes the keys again. HKLM is never
// touched.
import fs from 'node:fs';
import path from 'node:path';
import identity from '../electron/app-identity.cjs';

const PROTOCOLS = Object.freeze(['claude', 'agentic-studio']);
const PROTOCOL_NAME = /^[a-z][a-z0-9+.-]*$/i;

export function protocolRegistrationScripts({ name = identity.PRODUCT_NAME, protocols = PROTOCOLS } = {}) {
  const list = Array.isArray(protocols) ? protocols : [protocols];
  if (!list.length || list.some((protocol) => typeof protocol !== 'string' || !PROTOCOL_NAME.test(protocol))) {
    throw new Error('Invalid protocol name.');
  }
  if (!name || /["\r\n]/.test(name)) throw new Error('Invalid executable name.');
  const keys = list.map((protocol) => `HKCU\\Software\\Classes\\${protocol}`);
  const schemes = list.map((protocol) => `${protocol}://`);
  const register = [
    '@echo off',
    'setlocal',
    `rem Point ${schemes.join(' and ')} at this copy of ${name} (current user only).`,
    `set "APP=%~dp0${name}.exe"`,
    'if not exist "%APP%" (',
    `  echo ${name}.exe was not found next to this script.`,
    '  exit /b 1',
    ')',
    ...keys.flatMap((key, index) => [
      `reg add "${key}" /ve /t REG_SZ /d "URL:${name} ${list[index]} links" /f >nul || exit /b 1`,
      `reg add "${key}" /v "URL Protocol" /t REG_SZ /d "" /f >nul || exit /b 1`,
      `reg add "${key}\\shell\\open\\command" /ve /t REG_SZ /d "\\"%APP%\\" \\"%%1\\"" /f >nul || exit /b 1`,
    ]),
    `echo Registered ${schemes.join(' and ')} for "%APP%".`,
    'endlocal',
    '',
  ].join('\r\n');
  const unregister = [
    '@echo off',
    'setlocal',
    ...keys.map((key) => `reg delete "${key}" /f >nul 2>&1`),
    `echo Removed the ${schemes.join(' and ')} registrations for this user.`,
    'endlocal',
    '',
  ].join('\r\n');
  return { register, unregister };
}

export function writeProtocolScripts({ appDir, name = identity.PRODUCT_NAME, protocols = PROTOCOLS } = {}) {
  if (typeof appDir !== 'string' || !appDir) throw new Error('A packaged app directory is required.');
  const { register, unregister } = protocolRegistrationScripts({ name, protocols });
  const files = {
    register: path.join(appDir, 'register-protocol.cmd'),
    unregister: path.join(appDir, 'unregister-protocol.cmd'),
  };
  fs.writeFileSync(files.register, register, 'utf8');
  fs.writeFileSync(files.unregister, unregister, 'utf8');
  return files;
}
