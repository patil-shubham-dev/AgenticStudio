// Windows registers claude:// under HKCU per user. The portable zip has no
// installer, so package-win writes two opt-in scripts beside the executable:
// running register-protocol.cmd points the scheme at this copy of the app, and
// unregister-protocol.cmd removes the key again. HKLM is never touched.
import fs from 'node:fs';
import path from 'node:path';

const PROTOCOL = 'claude';

export function protocolRegistrationScripts({ name = 'OpenClaude Desktop', protocol = PROTOCOL } = {}) {
  if (!/^[a-z][a-z0-9+.-]*$/i.test(protocol)) throw new Error('Invalid protocol name.');
  if (!name || /["\r\n]/.test(name)) throw new Error('Invalid executable name.');
  const key = `HKCU\\Software\\Classes\\${protocol}`;
  const register = [
    '@echo off',
    'setlocal',
    'rem Point claude:// at this copy of OpenClaude Desktop (current user only).',
    `set "APP=%~dp0${name}.exe"`,
    'if not exist "%APP%" (',
    '  echo OpenClaude Desktop.exe was not found next to this script.',
    '  exit /b 1',
    ')',
    `reg add "${key}" /ve /t REG_SZ /d "URL:${name} protocol" /f >nul || exit /b 1`,
    `reg add "${key}" /v "URL Protocol" /t REG_SZ /d "" /f >nul || exit /b 1`,
    `reg add "${key}\\shell\\open\\command" /ve /t REG_SZ /d "\\"%APP%\\" \\"%%1\\"" /f >nul || exit /b 1`,
    `echo Registered ${protocol}:// for "%APP%".`,
    'endlocal',
    '',
  ].join('\r\n');
  const unregister = [
    '@echo off',
    'setlocal',
    `reg delete "${key}" /f >nul 2>&1`,
    `echo Removed the ${protocol}:// registration for this user.`,
    'endlocal',
    '',
  ].join('\r\n');
  return { register, unregister };
}

export function writeProtocolScripts({ appDir, name = 'OpenClaude Desktop', protocol = PROTOCOL } = {}) {
  if (typeof appDir !== 'string' || !appDir) throw new Error('A packaged app directory is required.');
  const { register, unregister } = protocolRegistrationScripts({ name, protocol });
  const files = {
    register: path.join(appDir, 'register-protocol.cmd'),
    unregister: path.join(appDir, 'unregister-protocol.cmd'),
  };
  fs.writeFileSync(files.register, register, 'utf8');
  fs.writeFileSync(files.unregister, unregister, 'utf8');
  return files;
}
