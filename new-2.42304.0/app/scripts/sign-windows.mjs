import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const SIGNING_HINT = 'Set WINDOWS_SIGN_CERT to a .pfx file or WINDOWS_SIGN_CERT_SHA1 to a certificate-store thumbprint. Set WINDOWS_SIGN_PASSWORD only for a .pfx password.';

function existing(file) {
  try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}

export function findSignTool({ env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  if (env.WINDOWS_SIGNTOOL) return exists(env.WINDOWS_SIGNTOOL) ? env.WINDOWS_SIGNTOOL : null;
  if (platform !== 'win32') return null;
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.ProgramW6432].filter(Boolean);
  for (const root of roots) {
    const kits = path.join(root, 'Windows Kits', '10', 'bin');
    if (!exists(kits)) continue;
    const versions = fs.readdirSync(kits, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().reverse();
    for (const version of versions) {
      for (const arch of ['x64', 'x86']) {
        const candidate = path.join(kits, version, arch, 'signtool.exe');
        if (exists(candidate)) return candidate;
      }
    }
  }
  for (const dir of String(env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, 'signtool.exe');
    if (exists(candidate)) return candidate;
  }
  return null;
}

export function signingConfigured(env = process.env) {
  return Boolean(String(env.WINDOWS_SIGN_CERT ?? '').trim() || String(env.WINDOWS_SIGN_CERT_SHA1 ?? '').trim());
}

export function signingPlan({ env = process.env, signTool = findSignTool({ env }) } = {}) {
  const cert = String(env.WINDOWS_SIGN_CERT ?? '').trim();
  const thumbprint = String(env.WINDOWS_SIGN_CERT_SHA1 ?? '').trim();
  const password = String(env.WINDOWS_SIGN_PASSWORD ?? '');
  if (!cert && !thumbprint) return { enabled: false, signTool: null, args: null };
  if (cert && !existing(cert)) throw new Error(`WINDOWS_SIGN_CERT does not point to a readable .pfx file: ${cert}`);
  if (thumbprint && !/^[0-9a-f]{40}$/i.test(thumbprint.replace(/\s+/g, ''))) throw new Error('WINDOWS_SIGN_CERT_SHA1 must be a 40-character certificate thumbprint.');
  if (!signTool) throw new Error(`Authenticode signing was requested but signtool.exe was not found. Install the Windows SDK or set WINDOWS_SIGNTOOL. ${SIGNING_HINT}`);
  if (cert && !password && env.WINDOWS_SIGN_CERT_REQUIRE_PASSWORD === '1') throw new Error('WINDOWS_SIGN_CERT_REQUIRE_PASSWORD=1 but WINDOWS_SIGN_PASSWORD is empty.');
  return {
    enabled: true,
    signTool,
    args: (file) => ['sign', '/fd', 'SHA256', ...(cert ? ['/f', cert, ...(password ? ['/p', password] : [])] : ['/sha1', thumbprint.replace(/\s+/g, '')]), ...(env.WINDOWS_SIGN_TIMESTAMP_URL ? ['/tr', env.WINDOWS_SIGN_TIMESTAMP_URL, '/td', 'SHA256'] : []), file],
  };
}

export function signWindowsArtifacts(files, { env = process.env, signTool = findSignTool({ env }), exec = execFileSync, log = console.log } = {}) {
  const plan = signingPlan({ env, signTool });
  const artifacts = [...new Set(files)].map((file) => path.resolve(file));
  for (const file of artifacts) if (!existing(file)) throw new Error(`Cannot sign missing Windows artifact: ${file}`);
  if (!plan.enabled) {
    if (env.OPENCLAUDE_REQUIRE_SIGNING === '1') throw new Error(`A signed release was requested but no certificate was configured. ${SIGNING_HINT}`);
    log(`unsigned Windows release (no certificate configured); ${SIGNING_HINT}`);
    return { signed: false, files: artifacts, signTool: null };
  }
  for (const file of artifacts) {
    exec(plan.signTool, plan.args(file), { stdio: 'inherit', windowsHide: true });
    log(`signed ${path.basename(file)}`);
  }
  return { signed: true, files: artifacts, signTool: plan.signTool };
}
