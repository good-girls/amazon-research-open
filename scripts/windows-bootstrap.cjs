#!/usr/bin/env node
'use strict';

// This file is the complete CommonJS SEA entry point. Keep it built-in-only.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const sea = require('node:sea');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { isIP } = require('node:net');

const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 20000;
const APP_ROOTS = new Set(['src', 'web', 'browser', 'skills', 'examples', 'node_modules']);
const APP_FILES = new Set(['package.json', 'package-lock.json', 'README.md', 'LICENSE']);
const MARKER = '.aro-install.json';
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function safeArchivePath(value, { directory = false } = {}) {
  if (typeof value !== 'string' || !value || value.length > 2048) throw new Error('Invalid archive path.');
  if (directory && value.endsWith('/')) value = value.slice(0, -1);
  if (/[\\\x00-\x1f\x7f<>:"|?*]/u.test(value) || value.startsWith('/')) throw new Error(`Unsafe archive path: ${JSON.stringify(value)}`);
  const parts = value.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[. ]$/u.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part))) {
    throw new Error(`Unsafe archive path: ${JSON.stringify(value)}`);
  }
  if (!(APP_ROOTS.has(parts[0]) || (parts.length === 1 && APP_FILES.has(parts[0])))) throw new Error(`Archive path is outside the application whitelist: ${value}`);
  if (parts.some(part => /^(?:\.env(?:\..*)?|\.npmrc|\.git|\.data|web-auth\.json|secrets?(?:\..*)?|credentials?(?:\..*)?)$/iu.test(part))) {
    throw new Error(`Private file is forbidden in application archive: ${value}`);
  }
  return parts.join('/');
}

function tarNumber(header, start, length) {
  const field = header.subarray(start, start + length);
  if (field[0] & 0x80) throw new Error('Base-256 tar numbers are not supported.');
  const value = field.toString('ascii').replace(/\0.*$/su, '').trim();
  if (!/^[0-7]*$/u.test(value)) throw new Error('Invalid tar numeric field.');
  const number = value ? Number.parseInt(value, 8) : 0;
  if (!Number.isSafeInteger(number) || number < 0) throw new Error('Invalid tar size.');
  return number;
}

function tarText(header, start, length) {
  const field = header.subarray(start, start + length);
  const nul = field.indexOf(0);
  return new TextDecoder('utf-8', { fatal: true }).decode(nul < 0 ? field : field.subarray(0, nul));
}

function parsePax(body) {
  const fields = {};
  let offset = 0;
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset);
    if (space < 0) throw new Error('Invalid PAX record length.');
    const lengthText = body.subarray(offset, space).toString('ascii');
    if (!/^[1-9][0-9]*$/u.test(lengthText)) throw new Error('Invalid PAX record length.');
    const length = Number(lengthText);
    if (!Number.isSafeInteger(length) || length <= space - offset + 2 || offset + length > body.length || body[offset + length - 1] !== 0x0a) throw new Error('Invalid PAX record.');
    const record = new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(space + 1, offset + length - 1));
    const equals = record.indexOf('=');
    if (equals < 1) throw new Error('Invalid PAX key.');
    const key = record.slice(0, equals);
    if (key === 'linkpath' || key.startsWith('GNU.sparse') || key === 'SCHILY.filetype') throw new Error('Archive links, sparse files and special types are forbidden.');
    fields[key] = record.slice(equals + 1);
    offset += length;
  }
  return fields;
}

function readTar(gzipBytes) {
  const tar = zlib.gunzipSync(gzipBytes, { maxOutputLength: MAX_ARCHIVE_BYTES });
  const entries = [];
  const seen = new Set();
  let globalPax = {};
  let localPax = {};
  let longName;
  let offset = 0;
  let ended = false;
  let totalBytes = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) {
      if (offset + 1024 > tar.length || !tar.subarray(offset + 512, offset + 1024).every(byte => byte === 0)) throw new Error('Tar archive is missing its end marker.');
      if (!tar.subarray(offset).every(byte => byte === 0)) throw new Error('Unexpected data after tar end marker.');
      ended = true;
      break;
    }
    let sum = 0;
    for (let index = 0; index < 512; index++) sum += index >= 148 && index < 156 ? 0x20 : header[index];
    if (sum !== tarNumber(header, 148, 8)) throw new Error('Tar header checksum mismatch.');
    let size = tarNumber(header, 124, 12);
    const type = String.fromCharCode(header[156]);
    const meta = ['x', 'g', 'L'].includes(type);
    const pax = { ...globalPax, ...localPax };
    if (!meta && pax.size !== undefined) {
      if (!/^(?:0|[1-9][0-9]*)$/u.test(pax.size)) throw new Error('Invalid PAX file size.');
      size = Number(pax.size);
    }
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES) throw new Error('Tar entry exceeds the permitted size.');
    const dataStart = offset + 512;
    const next = dataStart + Math.ceil(size / 512) * 512;
    if (next > tar.length) throw new Error('Truncated tar entry.');
    const body = tar.subarray(dataStart, dataStart + size);
    offset = next;
    if (type === 'x' || type === 'g') {
      const fields = parsePax(body);
      if (type === 'g') globalPax = { ...globalPax, ...fields };
      else localPax = { ...localPax, ...fields };
      continue;
    }
    if (type === 'L') {
      const raw = body[body.length - 1] === 0 ? body.subarray(0, -1) : body;
      longName = new TextDecoder('utf-8', { fatal: true }).decode(raw);
      continue;
    }
    if (!['0', '\0', '5'].includes(type)) throw new Error(`Archive links and special file types are forbidden (type ${JSON.stringify(type)}).`);
    const shortName = tarText(header, 0, 100);
    const prefix = tarText(header, 345, 155);
    const rawName = pax.path ?? longName ?? (prefix ? `${prefix}/${shortName}` : shortName);
    const name = safeArchivePath(rawName, { directory: type === '5' });
    const key = name.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate or Windows case-colliding archive path: ${name}`);
    seen.add(key);
    localPax = {};
    longName = undefined;
    if (type === '5' && size !== 0) throw new Error('Archive directory has file contents.');
    if (entries.length >= MAX_FILES) throw new Error('Archive has too many entries.');
    totalBytes += size;
    if (totalBytes > MAX_ARCHIVE_BYTES) throw new Error('Archive exceeds the permitted size.');
    entries.push({ path: name, directory: type === '5', bytes: body });
  }
  if (!ended || longName !== undefined || Object.keys(localPax).length) throw new Error('Incomplete tar archive.');
  return entries;
}

function validateManifest(manifest) {
  if (manifest?.format !== 1 || manifest.name !== 'amazon-research-open' || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/u.test(manifest.version || '') || !/^[a-f0-9]{64}$/u.test(manifest.archiveSha256 || '')) {
    throw new Error('Invalid embedded application manifest.');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length < 3 || manifest.files.length > MAX_FILES) throw new Error('Invalid application file manifest.');
  const seen = new Set();
  for (const file of manifest.files) {
    safeArchivePath(file.path);
    const key = file.path.normalize('NFC').toLowerCase();
    if (seen.has(key) || !/^[a-f0-9]{64}$/u.test(file.sha256 || '') || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_FILE_BYTES) throw new Error('Invalid application file record.');
    seen.add(key);
  }
  for (const required of ['package.json', 'src/web-server.js', 'web/index.html']) {
    if (!seen.has(required)) throw new Error(`Application manifest is missing ${required}.`);
  }
  return manifest;
}

function checkedDestination(root, name) {
  const full = path.resolve(root, ...name.split('/'));
  const relative = path.relative(root, full);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Archive extraction escaped its destination.');
  return full;
}

function assertParents(root, filename) {
  const relative = path.relative(root, path.dirname(filename));
  let current = root;
  for (const part of relative ? relative.split(path.sep) : []) {
    current = path.join(current, part);
    if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 });
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Extraction path contains a link or non-directory.');
  }
}

function extractArchive(gzipBytes, destination, manifest) {
  validateManifest(manifest);
  if (sha256(gzipBytes) !== manifest.archiveSha256) throw new Error('Embedded application archive SHA-256 mismatch.');
  const root = path.resolve(destination);
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Extraction destination must be a real directory.');
  const entries = readTar(gzipBytes);
  const expected = new Map(manifest.files.map(file => [file.path, file]));
  for (const entry of entries) {
    const filename = checkedDestination(root, entry.path);
    assertParents(root, filename);
    if (entry.directory) {
      if (!fs.existsSync(filename)) fs.mkdirSync(filename, { mode: 0o700 });
      const stat = fs.lstatSync(filename);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Archive directory collides with another file.');
      continue;
    }
    const file = expected.get(entry.path);
    if (!file || file.size !== entry.bytes.length || file.sha256 !== sha256(entry.bytes)) throw new Error(`Application file checksum mismatch: ${entry.path}`);
    fs.writeFileSync(filename, entry.bytes, { flag: 'wx', mode: 0o600 });
    expected.delete(entry.path);
  }
  if (expected.size) throw new Error('Archive does not contain every manifest file.');
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageJson.name !== manifest.name || packageJson.version !== manifest.version) throw new Error('Application package version does not match its manifest.');
  fs.writeFileSync(path.join(root, MARKER), `${JSON.stringify({ format: 1, version: manifest.version, archiveSha256: manifest.archiveSha256 })}\n`, { flag: 'wx', mode: 0o600 });
  return root;
}

function installationMatches(root, manifest) {
  try {
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    const markerStat = fs.lstatSync(path.join(root, MARKER));
    if (!markerStat.isFile() || markerStat.isSymbolicLink()) return false;
    const marker = JSON.parse(fs.readFileSync(path.join(root, MARKER), 'utf8'));
    if (marker.version !== manifest.version || marker.archiveSha256 !== manifest.archiveSha256) return false;
    const directories = new Set();
    for (const file of manifest.files) {
      const filename = checkedDestination(root, file.path);
      let directory = path.dirname(filename);
      while (directory !== root && !directories.has(directory)) {
        const parentStat = fs.lstatSync(directory);
        if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) return false;
        directories.add(directory);
        directory = path.dirname(directory);
      }
      const fileStat = fs.lstatSync(filename);
      if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size !== file.size || sha256(fs.readFileSync(filename)) !== file.sha256) return false;
    }
    return true;
  } catch { return false; }
}

function removeOwnStage(stage, home, prefix) {
  const resolved = path.resolve(stage);
  if (path.dirname(resolved) !== path.resolve(home) || !path.basename(resolved).startsWith(prefix) || fs.lstatSync(resolved).isSymbolicLink()) throw new Error('Refusing to remove an unexpected extraction path.');
  fs.rmSync(resolved, { recursive: true });
}

async function ensureExtracted(gzipBytes, manifest, home) {
  validateManifest(manifest);
  if (sha256(gzipBytes) !== manifest.archiveSha256) throw new Error('Embedded application archive SHA-256 mismatch.');
  home = path.resolve(home);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(home).isSymbolicLink()) throw new Error('Application home must not be a symbolic link.');
  const appDir = path.join(home, `app-${manifest.version}`);
  if (installationMatches(appDir, manifest)) return appDir;
  const lock = path.join(home, `.extract-${manifest.version}.lock`);
  let descriptor;
  const deadline = Date.now() + 30000;
  while (descriptor === undefined) {
    try {
      descriptor = fs.openSync(lock, 'wx', 0o600);
      fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (installationMatches(appDir, manifest)) return appDir;
      try {
        const lockStat = fs.lstatSync(lock);
        if (!lockStat.isFile() || lockStat.isSymbolicLink()) throw new Error('Unexpected extraction lock type.');
        const owner = JSON.parse(fs.readFileSync(lock, 'utf8'));
        let alive = true;
        try { process.kill(owner.pid, 0); } catch (checkError) { if (checkError.code === 'ESRCH') alive = false; }
        if (!alive && Date.now() - owner.createdAt > 1000) {
          // The resolved, fixed-name lock was checked above; persistent data is never removed.
          fs.unlinkSync(lock);
          continue;
        }
      } catch (checkError) { if (checkError.code !== 'ENOENT') throw checkError; }
      if (Date.now() >= deadline) throw new Error('Another application instance is extracting files. Try again shortly.');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  let stage;
  try {
    if (installationMatches(appDir, manifest)) return appDir;
    const prefix = `.extract-${manifest.version}-`;
    stage = fs.mkdtempSync(path.join(home, prefix));
    extractArchive(gzipBytes, stage, manifest);
    let previous;
    if (fs.existsSync(appDir)) {
      const oldStat = fs.lstatSync(appDir);
      if (!oldStat.isDirectory() || oldStat.isSymbolicLink()) throw new Error('Versioned application path must be a real directory.');
      previous = path.join(home, `app-${manifest.version}.previous-${crypto.randomBytes(6).toString('hex')}`);
      fs.renameSync(appDir, previous);
    }
    try { fs.renameSync(stage, appDir); stage = undefined; }
    catch (error) { if (previous && !fs.existsSync(appDir)) fs.renameSync(previous, appDir); throw error; }
    return appDir;
  } finally {
    if (stage && fs.existsSync(stage)) removeOwnStage(stage, home, `.extract-${manifest.version}-`);
    fs.closeSync(descriptor);
    // This is the fixed-name lock created exclusively by this instance.
    if (path.dirname(path.resolve(lock)) !== home) throw new Error('Invalid extraction lock path.');
    fs.unlinkSync(lock);
  }
}

function applicationHome(env = process.env) {
  if (env.AMAZON_RESEARCH_HOME) return path.resolve(env.AMAZON_RESEARCH_HOME);
  const parent = process.platform === 'win32'
    ? (env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'))
    : (env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'));
  return path.join(parent, 'AmazonResearchOpen');
}

function configureDirectories(home, env = process.env) {
  for (const [key, child] of [['AMAZON_RESEARCH_DATA_DIR', 'data'], ['AMAZON_RESEARCH_REPORT_DIR', 'reports'], ['AMAZON_RESEARCH_IMPORT_DIR', 'incoming']]) {
    env[key] = path.resolve(env[key] || path.join(home, child));
    fs.mkdirSync(env[key], { recursive: true, mode: 0o700 });
  }
}

async function loadApplication(appDir) {
  // A real file-backed CJS trampoline gives dynamic import the normal ESM loader.
  // SEA's injected require can only load built-ins, hence createRequire here.
  const fileRequire = createRequire(path.join(appDir, 'package.json'));
  const loader = fileRequire(path.join(appDir, 'src', 'windows-sea-loader.cjs'));
  return loader(pathToFileURL(path.join(appDir, 'src', 'web-server.js')).href);
}

function openBrowser(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' || !isIP(parsed.hostname.replace(/^\[|\]$/gu, '')) || !/^\/[a-zA-Z0-9/_-]*$/u.test(parsed.pathname) || parsed.search || parsed.hash || parsed.username || parsed.password) throw new Error('Unexpected local browser URL.');
  if (process.platform !== 'win32') return;
  // Only the constant script is parsed as PowerShell; URL data travels in env.
  const script = 'Start-Process -FilePath $env:ARO_BROWSER_URL';
  const env = { ...process.env, ARO_BROWSER_URL: parsed.href };
  delete env.WEB_PASSWORD;
  delete env.AMAZON_RESEARCH_WEB_PASSWORD;
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { env, windowsHide: true, stdio: 'ignore' });
  child.on('error', () => console.warn(`Open your browser at ${parsed.href}`));
  child.unref();
}

async function main(argv = process.argv.slice(2), env = process.env) {
  if (!sea.isSea()) throw new Error('Run the built single executable. Import this file only to test its exported helpers.');
  const manifest = validateManifest(JSON.parse(sea.getAsset('app-manifest.json', 'utf8')));
  const archive = Buffer.from(sea.getAsset('app.tar.gz'));
  const home = applicationHome(env);
  const appDir = await ensureExtracted(archive, manifest, home);
  if (argv.includes('--extract-only') || argv.includes('--package-info')) {
    console.log(JSON.stringify({ name: manifest.name, version: manifest.version, nodeVersion: process.version, platform: process.platform, arch: process.arch, appDir, home, archiveSha256: manifest.archiveSha256, fileCount: manifest.files.length }));
    return { appDir, home };
  }
  configureDirectories(home, env);
  const noBrowser = argv.includes('--no-browser') || /^(?:1|true|yes)$/iu.test(env.AMAZON_RESEARCH_NO_BROWSER || '');
  const args = argv.filter(argument => argument !== '--no-browser');
  const application = await loadApplication(appDir);
  if (typeof application.main !== 'function') throw new Error('The packaged web server does not export main().');
  const result = await application.main(args, env);
  if (result?.server) {
    const address = result.server.address();
    const port = typeof address === 'object' && address ? address.port : Number(env.AMAZON_RESEARCH_WEB_PORT || env.PORT || 8787);
    const boundHost = typeof address === 'object' && address ? address.address : '127.0.0.1';
    const browserHost = ['0.0.0.0', '::'].includes(boundHost) ? '127.0.0.1' : boundHost;
    const url = `http://${browserHost.includes(':') ? `[${browserHost}]` : browserHost}:${port}/`;
    console.log(`Local browser: ${url}`);
    console.log(`Persistent files: ${home}`);
    console.log('Keep this console open. Close it or press Ctrl+C to stop the server.');
    if (!noBrowser && !args.includes('--init')) openBrowser(url);
  }
  return result;
}

module.exports = { safeArchivePath, readTar, parsePax, validateManifest, extractArchive, installationMatches, ensureExtracted, applicationHome, configureDirectories, loadApplication, openBrowser, main, sha256 };
if (sea.isSea() || require.main === module) {
  main().catch(error => { console.error(`Amazon Research Open: ${error.message}`); process.exitCode = 1; });
}
