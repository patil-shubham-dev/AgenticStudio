import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { protocolRegistrationScripts, writeProtocolScripts } from '../scripts/win-protocol.mjs';

test('the Windows protocol scripts register both schemes under the user key', () => {
  const { register, unregister } = protocolRegistrationScripts();
  for (const scheme of ['claude', 'agentic-studio']) {
    assert.match(register, new RegExp(`HKCU\\\\Software\\\\Classes\\\\${scheme}`));
    assert.match(unregister, new RegExp(`reg delete "HKCU\\\\Software\\\\Classes\\\\${scheme}" /f`));
  }
  assert.match(register, /%~dp0Agentic Studio\.exe/);
  assert.match(register, /if not exist "%APP%"/);
  assert.match(register, /"\\"%APP%\\" \\"%%1\\""/);
  assert.match(register, /"URL Protocol"/);
  assert.doesNotMatch(register, /HKLM/);
  assert.doesNotMatch(unregister, /HKLM/);
});

test('the scripts are written beside the packaged executable with CRLF endings', t => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaude-protocol-'));
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));
  const files = writeProtocolScripts({ appDir, name: 'Agentic Studio' });
  assert.equal(files.register, path.join(appDir, 'register-protocol.cmd'));
  assert.equal(files.unregister, path.join(appDir, 'unregister-protocol.cmd'));
  const register = fs.readFileSync(files.register, 'utf8');
  assert.match(register, /\r\n/);
  assert.equal(register.includes(appDir), false, 'the script uses %~dp0, so the zip can be unpacked anywhere');
});

test('invalid protocol and executable names are refused', () => {
  assert.throws(() => protocolRegistrationScripts({ protocols: ['claude" & calc'] }), /Invalid protocol/);
  assert.throws(() => protocolRegistrationScripts({ protocols: [] }), /Invalid protocol/);
  assert.throws(() => protocolRegistrationScripts({ name: 'Open"Claude' }), /Invalid executable/);
  assert.throws(() => writeProtocolScripts({ appDir: '' }), /packaged app directory/);
});
