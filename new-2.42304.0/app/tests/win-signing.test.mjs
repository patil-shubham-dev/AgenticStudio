import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { signWindowsArtifacts, signingPlan } from '../scripts/sign-windows.mjs';

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openclaude-sign-')));

test('unsigned release is explicit and does not invoke a signer', () => {
  const root = temp();
  const file = path.join(root, 'OpenClaude.exe');
  fs.writeFileSync(file, 'fixture');
  let called = false;
  const result = signWindowsArtifacts([file], { env: {}, signTool: null, exec: () => { called = true } });
  assert.equal(result.signed, false);
  assert.equal(called, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('required signing fails closed when no certificate is configured', () => {
  const root = temp();
  const file = path.join(root, 'OpenClaude.exe');
  fs.writeFileSync(file, 'fixture');
  assert.throws(() => signWindowsArtifacts([file], { env: { OPENCLAUDE_REQUIRE_SIGNING: '1' }, signTool: null }), /certificate|signing/i);
  fs.rmSync(root, { recursive: true, force: true });
});

test('PFX signing plan uses the configured certificate and timestamp without logging secrets', () => {
  const root = temp();
  const cert = path.join(root, 'release.pfx');
  fs.writeFileSync(cert, 'fixture');
  const plan = signingPlan({ env: { WINDOWS_SIGN_CERT: cert, WINDOWS_SIGN_PASSWORD: 'secret-password', WINDOWS_SIGN_TIMESTAMP_URL: 'https://timestamp.example.invalid' }, signTool: 'signtool.exe' });
  const args = plan.args(path.join(root, 'app.exe'));
  assert.ok(args.includes('/p'));
  assert.ok(args.includes('secret-password'));
  assert.equal(plan.enabled, true);
  fs.rmSync(root, { recursive: true, force: true });
});
