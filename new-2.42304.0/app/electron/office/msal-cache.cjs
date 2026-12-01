'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_CACHE_BYTES = 16 * 1024 * 1024;

function createMsalCache({ file, safeStorage = require('electron').safeStorage } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('An MSAL cache file is required.');
  const directory = path.dirname(file);
  const read = () => {
    if (!fs.existsSync(file)) return '';
    if (fs.statSync(file).size > MAX_CACHE_BYTES) throw new Error('The MSAL cache exceeds the supported size.');
    const encoded = fs.readFileSync(file, 'utf8');
    if (!encoded) return '';
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS-backed encryption is unavailable for the MSAL cache.');
    return safeStorage.decryptString(Buffer.from(encoded, 'base64'));
  };
  const write = (value) => {
    if (typeof value !== 'string') throw new TypeError('MSAL cache must be a string.');
    if (Buffer.byteLength(value, 'utf8') > MAX_CACHE_BYTES) throw new Error('The MSAL cache exceeds the supported size.');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS-backed encryption is unavailable for the MSAL cache.');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const encrypted = safeStorage.encryptString(value);
    // Write-then-rename so a crash cannot leave a half-written cache that then
    // fails decryption and forces a fresh interactive login.
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, encrypted.toString('base64'), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, file);
    } finally {
      try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  };
  return Object.freeze({
    file,
    read,
    write,
    clear: () => { try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; } },
  });
}

module.exports = { MAX_CACHE_BYTES, createMsalCache };
