#!/usr/bin/env node
// Official Node SEA cross-packager. Writes only beneath .artifacts/windows-build/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.join(ROOT, '.artifacts', 'windows-build');
const NODE_VERSION = 'v24.22.3';
const POSTJECT_VERSION = '1.0.0-alpha.6';
const NODE_ORIGIN = `https://nodejs.org/dist/${NODE_VERSION}`;
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const require = createRequire(import.meta.url);
const { safeArchivePath, readTar, sha256, validateManifest } = require('./windows-bootstrap.cjs');
const SOURCE_ROOTS = ['src', 'web', 'browser', 'skills', 'examples'];
const SOURCE_FILES = ['package.json', 'package-lock.json', 'README.md', 'LICENSE'];
const LOADER_PATH = 'src/windows-sea-loader.cjs';
const LOADER_BYTES = Buffer.from("'use strict';\nmodule.exports = specifier => import(specifier);\n");

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: BUILD, stdio: 'inherit', shell: false, ...options });
    child.on('error', reject);
    child.on('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${path.basename(command)} exited with ${code ?? signal}.`)));
  });
}

async function fetchBytes(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

async function downloadVerifiedRuntime() {
  const cache = path.join(BUILD, 'downloads');
  fs.mkdirSync(cache, { recursive: true });
  const checksums = await fetchBytes(`${NODE_ORIGIN}/SHASUMS256.txt`);
  fs.writeFileSync(path.join(cache, 'SHASUMS256.txt'), checksums);
  const match = checksums.toString('utf8').split(/\r?\n/u).map(line => /^([a-f0-9]{64})\s+(.+)$/u.exec(line)).find(record => record?.[2] === 'win-x64/node.exe');
  if (!match) throw new Error('Official SHASUMS256.txt does not list win-x64/node.exe.');
  const expected = match[1];
  const filename = path.join(cache, `node-${NODE_VERSION}-win-x64.exe`);
  if (!fs.existsSync(filename) || sha256(fs.readFileSync(filename)) !== expected) {
    const temporary = `${filename}.partial`;
    const response = await fetch(`${NODE_ORIGIN}/win-x64/node.exe`, { signal: AbortSignal.timeout(300000) });
    if (!response.ok || !response.body) throw new Error(`Node runtime download failed (${response.status}).`);
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temporary, { mode: 0o600 }));
    const actual = sha256(fs.readFileSync(temporary));
    if (actual !== expected) throw new Error(`Official Node runtime SHA-256 mismatch: expected ${expected}, got ${actual}.`);
    fs.renameSync(temporary, filename);
  }
  const pe = inspectPE(fs.readFileSync(filename));
  if (pe.machine !== 0x8664 || pe.subsystem !== 3) throw new Error('Official runtime is not a Windows x64 console PE executable.');
  console.log(`Verified official ${NODE_VERSION} win-x64/node.exe: ${expected}`);
  return { filename, sha256: expected, url: `${NODE_ORIGIN}/win-x64/node.exe`, checksumsUrl: `${NODE_ORIGIN}/SHASUMS256.txt` };
}

async function installTools() {
  const tools = path.join(BUILD, 'tools');
  fs.mkdirSync(tools, { recursive: true });
  const packageFile = path.join(tools, 'package.json');
  const desired = { name: 'amazon-research-open-windows-build-tools', version: '1.0.0', private: true, dependencies: { postject: POSTJECT_VERSION, commander: '9.5.0' } };
  const desiredText = `${JSON.stringify(desired, null, 2)}\n`;
  if (!fs.existsSync(packageFile) || fs.readFileSync(packageFile, 'utf8') !== desiredText) fs.writeFileSync(packageFile, desiredText);
  const installed = path.join(tools, 'node_modules', 'postject', 'package.json');
  const cli = path.join(tools, 'node_modules', 'postject', 'dist', 'cli.js');
  if (!fs.existsSync(installed) || JSON.parse(fs.readFileSync(installed, 'utf8')).version !== POSTJECT_VERSION || !fs.existsSync(cli)) {
    await run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--prefix', tools, '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact'], { cwd: tools });
  }
  return { cli, version: POSTJECT_VERSION, lockSha256: sha256(fs.readFileSync(path.join(tools, 'package-lock.json'))) };
}

function tarOctal(value, length) {
  const octal = value.toString(8);
  if (octal.length > length - 1) throw new Error('Tar field exceeds the ustar numeric limit.');
  return Buffer.from(`${octal.padStart(length - 1, '0')}\0`, 'ascii');
}

function tarHeader(name, size, { prefix = '', type = '0', mtime = 0 } = {}) {
  const header = Buffer.alloc(512);
  const writeText = (value, offset, length) => {
    const bytes = Buffer.from(value);
    if (bytes.length > length) throw new Error(`Tar text field is too long: ${value}`);
    bytes.copy(header, offset);
  };
  writeText(name, 0, 100);
  tarOctal(type === '5' ? 0o755 : 0o644, 8).copy(header, 100);
  tarOctal(0, 8).copy(header, 108);
  tarOctal(0, 8).copy(header, 116);
  tarOctal(size, 12).copy(header, 124);
  tarOctal(mtime, 12).copy(header, 136);
  header.fill(0x20, 148, 156);
  header[156] = type.charCodeAt(0);
  writeText('ustar\0', 257, 6);
  writeText('00', 263, 2);
  writeText(prefix, 345, 155);
  const sum = header.reduce((total, byte) => total + byte, 0);
  Buffer.from(`${sum.toString(8).padStart(6, '0')}\0 `, 'ascii').copy(header, 148);
  return header;
}

function paxRecord(key, value) {
  const body = `${key}=${value}\n`;
  let length = Buffer.byteLength(body) + 2;
  for (;;) {
    const record = `${length} ${body}`;
    const actual = Buffer.byteLength(record);
    if (actual === length) return Buffer.from(record);
    length = actual;
  }
}

function ustarName(name) {
  if (Buffer.byteLength(name) <= 100) return { name, prefix: '' };
  for (let index = name.lastIndexOf('/'); index > 0; index = name.lastIndexOf('/', index - 1)) {
    const prefix = name.slice(0, index);
    const base = name.slice(index + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(base) <= 100) return { name: base, prefix };
  }
  return undefined;
}

export function createTar(files, { mtime = 0 } = {}) {
  const chunks = [];
  const append = (header, bytes) => chunks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  let index = 0;
  const seen = new Set();
  for (const file of files) {
    safeArchivePath(file.path);
    const key = file.path.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw new Error(`Windows filename collision: ${file.path}`);
    seen.add(key);
    let fields = ustarName(file.path);
    if (!fields) {
      const pax = paxRecord('path', file.path);
      append(tarHeader(`PaxHeaders/${index}`, pax.length, { type: 'x', mtime }), pax);
      fields = { name: `file-${index}`, prefix: '' };
    }
    append(tarHeader(fields.name, file.bytes.length, { prefix: fields.prefix, mtime }), file.bytes);
    index++;
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function collectFiles(directory, archivePrefix, files, { dependency = false } = {}) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (entry.name === '.bin' || entry.name === '.package-lock.json' || entry.name === '.DS_Store') continue;
    const filename = path.join(directory, entry.name);
    const name = `${archivePrefix}/${entry.name}`;
    safeArchivePath(name, { directory: entry.isDirectory() });
    if (entry.isSymbolicLink()) throw new Error(`Symlinks cannot be packaged: ${name}`);
    if (entry.isDirectory()) collectFiles(filename, name, files, { dependency });
    else if (entry.isFile()) {
      if (/\.(?:node|exe|dll|so|dylib|a|lib|o)$/iu.test(entry.name)) throw new Error(`Platform-native dependency cannot be cross-packaged: ${name}`);
      const bytes = fs.readFileSync(filename);
      if (bytes.length > 64 * 1024 * 1024) throw new Error(`Application asset is too large: ${name}`);
      files.push({ path: name, bytes });
    } else throw new Error(`Special file cannot be packaged: ${name}`);
  }
}

async function collectApplication() {
  const packageBytes = fs.readFileSync(path.join(ROOT, 'package.json'));
  const lockBytes = fs.readFileSync(path.join(ROOT, 'package-lock.json'));
  const pkg = JSON.parse(packageBytes);
  const lock = JSON.parse(lockBytes);
  if (pkg.name !== 'amazon-research-open' || typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version) || lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version) throw new Error('Wait for a final, matching release version in package.json and package-lock.json before release packing.');
  if (JSON.stringify(lock.packages?.['']?.dependencies) !== JSON.stringify(pkg.dependencies)) throw new Error('Root production dependencies differ from the lockfile.');
  for (const required of ['src/web-server.js', 'web/index.html']) {
    if (!fs.existsSync(path.join(ROOT, required))) throw new Error(`Wait for the completed server/frontend asset: ${required}`);
  }
  const dependencies = path.join(BUILD, 'app-deps');
  fs.mkdirSync(dependencies, { recursive: true });
  fs.writeFileSync(path.join(dependencies, 'package.json'), packageBytes);
  fs.writeFileSync(path.join(dependencies, 'package-lock.json'), lockBytes);
  await run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--prefix', dependencies, '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dependencies });
  const files = [];
  for (const name of SOURCE_FILES) {
    const bytes = name === 'package.json' ? packageBytes : name === 'package-lock.json' ? lockBytes : fs.readFileSync(path.join(ROOT, name));
    files.push({ path: name, bytes });
  }
  for (const name of SOURCE_ROOTS) collectFiles(path.join(ROOT, name), name, files);
  collectFiles(path.join(dependencies, 'node_modules'), 'node_modules', files, { dependency: true });
  if (files.some(file => file.path === LOADER_PATH)) throw new Error(`Generated SEA loader path is already occupied: ${LOADER_PATH}`);
  files.push({ path: LOADER_PATH, bytes: LOADER_BYTES });
  files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  // Detect concurrent source edits instead of silently publishing a mixed snapshot.
  for (const file of files) {
    if (file.path.startsWith('node_modules/') || file.path === LOADER_PATH) continue;
    if (sha256(fs.readFileSync(path.join(ROOT, file.path))) !== sha256(file.bytes)) throw new Error(`Source changed while packing. Wait for all contributors, then rebuild: ${file.path}`);
  }
  return { pkg, files, lockSha256: sha256(lockBytes) };
}

export function inspectPE(bytes) {
  const check = (offset, length) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + length > bytes.length) throw new Error('Invalid or truncated PE structure.');
    return offset;
  };
  if (bytes.length < 64 || bytes.toString('ascii', 0, 2) !== 'MZ') throw new Error('Not a PE executable.');
  const pe = bytes.readUInt32LE(0x3c);
  check(pe, 24);
  if (bytes.toString('ascii', pe, pe + 4) !== 'PE\0\0') throw new Error('Invalid PE signature.');
  const machine = bytes.readUInt16LE(pe + 4);
  const sectionCount = bytes.readUInt16LE(pe + 6);
  const optionalSize = bytes.readUInt16LE(pe + 20);
  const optional = pe + 24;
  check(optional, optionalSize);
  if (bytes.readUInt16LE(optional) !== 0x20b || optionalSize < 152) throw new Error('Expected a PE32+ executable.');
  const subsystem = bytes.readUInt16LE(optional + 68);
  const directories = optional + 112;
  const securityDirectory = directories + 4 * 8;
  const resourceRva = bytes.readUInt32LE(directories + 2 * 8);
  const resourceSize = bytes.readUInt32LE(directories + 2 * 8 + 4);
  const sections = [];
  for (let index = 0; index < sectionCount; index++) {
    const position = check(optional + optionalSize + index * 40, 40);
    sections.push({ virtualSize: bytes.readUInt32LE(position + 8), rva: bytes.readUInt32LE(position + 12), size: bytes.readUInt32LE(position + 16), offset: bytes.readUInt32LE(position + 20) });
  }
  const fromRva = (rva, length) => {
    const section = sections.find(section => rva >= section.rva && rva - section.rva < Math.max(section.virtualSize, section.size));
    if (!section || rva - section.rva + length > section.size) throw new Error('PE resource RVA has no file-backed section.');
    return check(section.offset + rva - section.rva, length);
  };
  const resources = [];
  const visited = new Set();
  function visit(relative, names, depth) {
    if (depth > 8 || visited.has(relative)) throw new Error('Invalid PE resource directory recursion.');
    visited.add(relative);
    if (relative + 16 > resourceSize) throw new Error('Invalid PE resource directory offset.');
    const directory = fromRva(resourceRva + relative, 16);
    const count = bytes.readUInt16LE(directory + 12) + bytes.readUInt16LE(directory + 14);
    if (count > 10000 || relative + 16 + count * 8 > resourceSize) throw new Error('Invalid PE resource count.');
    for (let index = 0; index < count; index++) {
      const position = fromRva(resourceRva + relative + 16 + index * 8, 8);
      const nameField = bytes.readUInt32LE(position);
      const dataField = bytes.readUInt32LE(position + 4);
      let name = nameField;
      if (nameField & 0x80000000) {
        const nameRelative = nameField & 0x7fffffff;
        if (nameRelative + 2 > resourceSize) throw new Error('Invalid PE resource name offset.');
        const namePosition = fromRva(resourceRva + nameRelative, 2);
        const length = bytes.readUInt16LE(namePosition);
        if (nameRelative + 2 + length * 2 > resourceSize) throw new Error('Invalid PE resource name length.');
        const textPosition = fromRva(resourceRva + nameRelative + 2, length * 2);
        name = bytes.toString('utf16le', textPosition, textPosition + length * 2);
      }
      const nextNames = [...names, name];
      const dataRelative = dataField & 0x7fffffff;
      if (dataField & 0x80000000) visit(dataRelative, nextNames, depth + 1);
      else {
        if (dataRelative + 16 > resourceSize) throw new Error('Invalid PE resource data entry.');
        const data = fromRva(resourceRva + dataRelative, 16);
        const size = bytes.readUInt32LE(data + 4);
        const offset = fromRva(bytes.readUInt32LE(data), size);
        resources.push({ names: nextNames, bytes: bytes.subarray(offset, offset + size) });
      }
    }
  }
  if (resourceRva && resourceSize) visit(0, [], 0);
  return { machine, subsystem, securityDirectory, checksumOffset: optional + 64, resources };
}

function clearWindowsSignature(filename) {
  const bytes = fs.readFileSync(filename);
  const pe = inspectPE(bytes);
  // Injection invalidates upstream Authenticode. Clear its directory explicitly.
  bytes.fill(0, pe.securityDirectory, pe.securityDirectory + 8);
  bytes.fill(0, pe.checksumOffset, pe.checksumOffset + 4);
  fs.writeFileSync(filename, bytes);
}

function verifyWindowsExecutable(filename, blob) {
  const bytes = fs.readFileSync(filename);
  const pe = inspectPE(bytes);
  const resource = pe.resources.find(resource => resource.names.includes('NODE_SEA_BLOB'));
  if (pe.machine !== 0x8664 || pe.subsystem !== 3 || !resource || sha256(resource.bytes) !== sha256(blob)) throw new Error('Windows x64 PE SEA resource verification failed.');
  if (!bytes.includes(Buffer.from(`${FUSE}:1`))) throw new Error('Node SEA sentinel fuse was not enabled.');
  if (bytes.readUInt32LE(pe.securityDirectory) || bytes.readUInt32LE(pe.securityDirectory + 4)) throw new Error('Release must have no stale Authenticode signature entry.');
  return { sha256: sha256(bytes), bytes: bytes.length, machine: 'AMD64 (0x8664)', subsystem: 'Windows console (3)', seaBlobSha256: sha256(resource.bytes), authenticode: 'unsigned' };
}

async function inject(cli, executable, blobFile) {
  await run(process.execPath, [cli, executable, 'NODE_SEA_BLOB', blobFile, '--sentinel-fuse', FUSE]);
}

async function build(argv) {
  if (process.version !== NODE_VERSION) throw new Error(`Use exactly Node ${NODE_VERSION} to generate this runtime's SEA blob; current generator is ${process.version}.`);
  const allowed = new Set(['--prepare', '--host-smoke']);
  if (argv.some(argument => !allowed.has(argument))) throw new Error('Usage: node scripts/build-windows.mjs [--prepare] [--host-smoke]');
  fs.mkdirSync(BUILD, { recursive: true });
  const [runtime, tools] = await Promise.all([downloadVerifiedRuntime(), installTools()]);
  if (argv.includes('--prepare')) {
    console.log(`Windows runtime and postject ${tools.version} are ready under ${BUILD}. No application release was packed.`);
    return;
  }
  const { pkg, files, lockSha256 } = await collectApplication();
  const timestamp = Number(process.env.SOURCE_DATE_EPOCH || 0);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new Error('SOURCE_DATE_EPOCH must be a non-negative integer.');
  const archive = zlib.gzipSync(createTar(files, { mtime: timestamp }), { level: 9 });
  const manifest = validateManifest({ format: 1, name: pkg.name, version: pkg.version, nodeVersion: NODE_VERSION, target: 'win32-x64', archiveSha256: sha256(archive), lockSha256, files: files.map(file => ({ path: file.path, size: file.bytes.length, sha256: sha256(file.bytes) })) });
  // Round-trip the exact archive through the runtime parser before embedding.
  if (readTar(archive).filter(entry => !entry.directory).length !== files.length) throw new Error('Archive round-trip file count mismatch.');
  const archiveFile = path.join(BUILD, 'app.tar.gz');
  const manifestFile = path.join(BUILD, 'app-manifest.json');
  const blobFile = path.join(BUILD, 'sea-prep.blob');
  const bootstrap = path.join(ROOT, 'scripts', 'windows-bootstrap.cjs');
  fs.writeFileSync(archiveFile, archive);
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  const config = { main: bootstrap, output: blobFile, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false, execArgvExtension: 'none', assets: { 'app.tar.gz': archiveFile, 'app-manifest.json': manifestFile } };
  const configFile = path.join(BUILD, 'sea-config.json');
  fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
  await run(process.execPath, ['--experimental-sea-config', configFile]);
  const blob = fs.readFileSync(blobFile);
  const output = path.join(BUILD, `amazon-research-open-${pkg.version}-windows-x64.exe`);
  fs.copyFileSync(runtime.filename, output);
  await inject(tools.cli, output, blobFile);
  clearWindowsSignature(output);
  const verified = verifyWindowsExecutable(output, blob);
  const release = { name: pkg.name, version: pkg.version, filename: path.basename(output), ...verified, archiveSha256: manifest.archiveSha256, archiveBytes: archive.length, unpackedBytes: files.reduce((total, file) => total + file.bytes.length, 0), fileCount: files.length, productionDependencies: pkg.dependencies, rootLockSha256: lockSha256, bootstrapSha256: sha256(fs.readFileSync(bootstrap)), officialRuntime: runtime, buildTools: tools, buildHost: { platform: process.platform, arch: process.arch, node: process.version }, windowsRuntimeTested: false };
  if (argv.includes('--host-smoke')) {
    if (process.platform !== 'linux') throw new Error('--host-smoke currently supports Linux build hosts.');
    const smoke = path.join(BUILD, `amazon-research-open-${pkg.version}-linux-${process.arch}-smoke`);
    fs.copyFileSync(process.execPath, smoke);
    fs.chmodSync(smoke, 0o755);
    await inject(tools.cli, smoke, blobFile);
    release.hostSmoke = { filename: path.basename(smoke), sha256: sha256(fs.readFileSync(smoke)), platform: process.platform, arch: process.arch };
  }
  fs.writeFileSync(path.join(BUILD, 'release.json'), `${JSON.stringify(release, null, 2)}\n`);
  fs.writeFileSync(path.join(BUILD, 'SHA256SUMS.txt'), `${verified.sha256}  ${path.basename(output)}\n`);
  console.log(JSON.stringify({ output, ...verified, archiveSha256: manifest.archiveSha256, fileCount: files.length, hostSmoke: release.hostSmoke || null }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  build(process.argv.slice(2)).catch(error => { console.error(`Windows release build failed: ${error.message}`); process.exitCode = 1; });
}
