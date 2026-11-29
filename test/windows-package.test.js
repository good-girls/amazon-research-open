import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createTar, inspectPE } from '../scripts/build-windows.mjs';

const require = createRequire(import.meta.url);
const { safeArchivePath, readTar, extractArchive, ensureExtracted, installationMatches, configureDirectories, loadApplication, openBrowser, sha256 } = require('../scripts/windows-bootstrap.cjs');
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const build = path.join(project, '.artifacts', 'windows-build');

function temporary(t) {
  fs.mkdirSync(build, { recursive: true });
  const directory = fs.mkdtempSync(path.join(build, 'test-'));
  t.after(() => {
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), build);
    assert.ok(path.basename(resolved).startsWith('test-'));
    fs.rmSync(resolved, { recursive: true });
  });
  return directory;
}

function fixture(extra = []) {
  const files = [
    { path: 'package.json', bytes: Buffer.from(JSON.stringify({ name: 'amazon-research-open', version: '0.2.0', type: 'module' })) },
    { path: 'src/web-server.js', bytes: Buffer.from('export async function main(args, env) { return { args, value: env.TEST_VALUE }; }\n') },
    { path: 'src/windows-sea-loader.cjs', bytes: Buffer.from("module.exports = specifier => import(specifier);\n") },
    { path: 'web/index.html', bytes: Buffer.from('<!doctype html><title>Test app</title>') },
    ...extra
  ];
  const archive = zlib.gzipSync(createTar(files));
  return { files, archive, manifest: manifestFor(archive, files) };
}

function manifestFor(archive, files) {
  return { format: 1, name: 'amazon-research-open', version: '0.2.0', archiveSha256: sha256(archive), files: files.map(file => ({ path: file.path, size: file.bytes.length, sha256: sha256(file.bytes) })) };
}

function header(name, size, type = '0') {
  const result = Buffer.alloc(512);
  Buffer.from(name).copy(result, 0, 0, 100);
  Buffer.from(`${size.toString(8).padStart(11, '0')}\0`).copy(result, 124);
  result[156] = type.charCodeAt(0);
  result.fill(0x20, 148, 156);
  const checksum = result.reduce((sum, byte) => sum + byte, 0);
  Buffer.from(`${checksum.toString(8).padStart(6, '0')}\0 `).copy(result, 148);
  return result;
}

function rawArchive(entries) {
  const chunks = [];
  for (const entry of entries) {
    const bytes = Buffer.from(entry.body || '');
    chunks.push(header(entry.path, bytes.length, entry.type || '0'), bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return zlib.gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
}

function pax(key, value) {
  const body = `${key}=${value}\n`;
  let length = Buffer.byteLength(body) + 2;
  for (;;) {
    const record = `${length} ${body}`;
    if (Buffer.byteLength(record) === length) return record;
    length = Buffer.byteLength(record);
  }
}

test('archive whitelist rejects traversal, Windows paths, private data and device names', () => {
  for (const name of ['../outside', '/src/index.js', 'src/../../outside', 'src\\outside', 'C:/src/file', 'src/a:stream', 'src/CON.txt', 'src/aux', 'src/LPT1.js', 'src/COM¹.txt', 'src/LPT².log', 'web/file. ', 'web/file.', 'src//file', '.data/research.sqlite', 'reports/result.html', 'src/.env', 'src/.env.production', 'src/web-auth.json', 'node_modules/pkg/.npmrc', 'src/secrets.json']) {
    assert.throws(() => safeArchivePath(name), undefined, name);
  }
  assert.equal(safeArchivePath('node_modules/@scope/package/dist/index.js'), 'node_modules/@scope/package/dist/index.js');
});

test('ustar and long PAX names round-trip deterministically', () => {
  const longPath = `web/${'x'.repeat(99)}/${'y'.repeat(99)}/${'z'.repeat(99)}.txt`;
  const files = [{ path: 'src/small.js', bytes: Buffer.from('hello') }, { path: longPath, bytes: Buffer.from('long path') }];
  const first = createTar(files);
  assert.deepEqual(first, createTar(files));
  const entries = readTar(zlib.gzipSync(first));
  assert.deepEqual(entries.map(entry => entry.path), files.map(file => file.path));
  assert.deepEqual(entries.map(entry => entry.bytes.toString()), ['hello', 'long path']);
});

test('GNU long names work, while GNU and PAX traversal are rejected', () => {
  const safe = `web/${'a'.repeat(120)}.txt`;
  assert.equal(readTar(rawArchive([{ path: '././@LongLink', type: 'L', body: `${safe}\0` }, { path: 'placeholder', body: 'ok' }]))[0].path, safe);
  assert.throws(() => readTar(rawArchive([{ path: '././@LongLink', type: 'L', body: 'src/../../outside\0' }, { path: 'placeholder', body: 'bad' }])));
  assert.throws(() => readTar(rawArchive([{ path: 'PaxHeaders/0', type: 'x', body: pax('path', '../outside') }, { path: 'src/safe', body: 'bad' }])));
  assert.throws(() => readTar(rawArchive([{ path: 'PaxHeaders/0', type: 'x', body: pax('linkpath', '../outside') }, { path: 'src/safe', body: 'bad' }])));
});

test('links, special files, duplicate paths and malformed tar are rejected', () => {
  for (const type of ['1', '2', '3', '4', '6', 'K', 'S']) assert.throws(() => readTar(rawArchive([{ path: 'src/file', type, body: '' }])));
  assert.throws(() => readTar(rawArchive([{ path: 'web/A.txt', body: 'one' }, { path: 'web/a.txt', body: 'two' }])));
  assert.throws(() => createTar([{ path: 'web/A.txt', bytes: Buffer.from('one') }, { path: 'web/a.txt', bytes: Buffer.from('two') }]));
  const tar = zlib.gunzipSync(rawArchive([{ path: 'src/file', body: 'okay' }]));
  tar[0] ^= 1;
  assert.throws(() => readTar(zlib.gzipSync(tar)), /checksum/);
  assert.throws(() => readTar(zlib.gzipSync(tar.subarray(0, 600))));
});

test('archive and every extracted file must match the manifest', t => {
  const directory = temporary(t);
  const { files, archive, manifest } = fixture();
  assert.throws(() => extractArchive(archive, directory, { ...manifest, archiveSha256: '0'.repeat(64) }), /SHA-256/);
  const altered = fixture([{ path: 'src/unexpected.js', bytes: Buffer.from('extra') }]);
  assert.throws(() => extractArchive(altered.archive, directory, { ...manifest, archiveSha256: sha256(altered.archive) }), /checksum/);
  const clean = path.join(directory, 'clean');
  fs.mkdirSync(clean);
  extractArchive(archive, clean, manifest);
  assert.ok(installationMatches(clean, manifest));
  assert.equal(fs.readFileSync(path.join(clean, 'web', 'index.html'), 'utf8'), files.at(-1).bytes.toString());
});

test('extractor never follows existing symlinks', t => {
  if (process.platform === 'win32') return t.skip('Creating test symlinks requires Windows privileges.');
  const directory = temporary(t);
  const outside = path.join(directory, 'outside');
  const destination = path.join(directory, 'destination');
  fs.mkdirSync(outside);
  fs.mkdirSync(destination);
  fs.symlinkSync(outside, path.join(destination, 'src'), 'dir');
  const { archive, manifest } = fixture();
  assert.throws(() => extractArchive(archive, destination, manifest), /link|directory/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('atomic version extraction reuses hashes, repairs app files and preserves user data', async t => {
  const home = temporary(t);
  const { archive, manifest } = fixture();
  const env = {};
  configureDirectories(home, env);
  fs.writeFileSync(path.join(env.AMAZON_RESEARCH_DATA_DIR, 'keep.txt'), 'persistent');
  fs.writeFileSync(path.join(env.AMAZON_RESEARCH_REPORT_DIR, 'keep.txt'), 'report');
  const [first, parallel] = await Promise.all([ensureExtracted(archive, manifest, home), ensureExtracted(archive, manifest, home)]);
  assert.equal(first, parallel);
  const marker = fs.statSync(path.join(first, '.aro-install.json')).mtimeMs;
  assert.equal(await ensureExtracted(archive, manifest, home), first);
  assert.equal(fs.statSync(path.join(first, '.aro-install.json')).mtimeMs, marker);
  fs.writeFileSync(path.join(first, 'src', 'web-server.js'), 'damaged');
  assert.equal(installationMatches(first, manifest), false);
  assert.equal(await ensureExtracted(archive, manifest, home), first);
  assert.ok(installationMatches(first, manifest));
  assert.equal(fs.readFileSync(path.join(env.AMAZON_RESEARCH_DATA_DIR, 'keep.txt'), 'utf8'), 'persistent');
  assert.equal(fs.readFileSync(path.join(env.AMAZON_RESEARCH_REPORT_DIR, 'keep.txt'), 'utf8'), 'report');
  assert.ok(fs.readdirSync(home).some(name => name.startsWith('app-0.2.0.previous-')));
  assert.ok(!fs.readdirSync(home).some(name => name.startsWith('.extract-')));
});

test('extracted file-backed loader imports ESM and forwards main arguments', async t => {
  const home = temporary(t);
  const { archive, manifest } = fixture();
  const appDir = await ensureExtracted(archive, manifest, home);
  const application = await loadApplication(appDir);
  assert.deepEqual(await application.main(['--init'], { TEST_VALUE: 'forwarded' }), { args: ['--init'], value: 'forwarded' });
});

test('browser URLs accept bound IPv4/IPv6 addresses and reject executable or injected URLs', t => {
  if (process.platform === 'win32') return t.skip('Avoid opening browsers from the test suite on Windows.');
  for (const url of ['http://127.0.0.1:8787/', 'http://[::1]:8787/', 'http://192.168.1.20:8787/']) assert.doesNotThrow(() => openBrowser(url));
  for (const url of ['file:///C:/Windows/System32/cmd.exe', 'javascript:alert(1)', 'http://example.com/', 'http://user:pass@127.0.0.1/', 'http://127.0.0.1/?run=cmd', 'http://127.0.0.1/#fragment', 'http://127.0.0.1/a%22;calc']) assert.throws(() => openBrowser(url));
});

test('PE inspector rejects non-Windows or truncated binaries', () => {
  assert.throws(() => inspectPE(Buffer.from('not a PE')));
  const fake = Buffer.alloc(64);
  fake.write('MZ');
  fake.writeUInt32LE(4096, 0x3c);
  assert.throws(() => inspectPE(fake), /truncated/);
});
