import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const install = join(root, 'scripts/install.sh');
const uninstall = join(root, 'scripts/uninstall.sh');
const linux = process.platform === 'linux';
const cleanEnv = () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^ARO_TEST_|^AMAZON_RESEARCH_|^(HOST|PORT)$/.test(key)) delete env[key];
  return env;
};
function fixture(t, distro = 'debian', version = '12', like = '') {
  // Use the workspace filesystem: /tmp may be mounted noexec on build hosts.
  const base = mkdtempSync(join(root, '.installer-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const source = join(base, 'source');
  mkdirSync(join(source, 'src'), { recursive: true });
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'installer-fixture', version: '1.0.0', type: 'module', private: true }));
  writeFileSync(join(source, 'package-lock.json'), JSON.stringify({ name: 'installer-fixture', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'installer-fixture', version: '1.0.0' } } }));
  // Tests exercise deployment lifecycle only, without invoking the real API or a network listener.
  writeFileSync(join(source, 'src/web-server.js'), `import {existsSync,writeFileSync} from 'node:fs';import {join} from 'node:path';const f=join(process.env.AMAZON_RESEARCH_DATA_DIR,'web-auth.json');if(!existsSync(f))writeFileSync(f,JSON.stringify({hash:'fixture-hash'}));console.log('fixture-initialized');`);
  const os = join(base, 'os-release');
  writeFileSync(os, `ID=${distro}\nVERSION_ID="${version}"\nID_LIKE="${like}"\n`);
  return { base, source, os, prefix: join(base, 'install') };
}
function run(args, env = {}) {
  return spawnSync('sh', [install, ...args], { cwd: root, encoding: 'utf8', env: { ...cleanEnv(), ...env }, timeout: 30_000 });
}
function dry(f, env = {}, args = []) {
  return run(['--dry-run', '--source-dir', f.source, '--prefix', f.prefix, ...args], {
    ARO_TEST_OS_RELEASE: f.os, ARO_TEST_ARCH: 'x86_64', ARO_TEST_LIBC: 'glibc', ARO_TEST_GLIBC: '2.36', ARO_TEST_KERNEL: '6.1', ARO_TEST_NODE_VERSION: '0', ...env,
  });
}
const combined = result => `${result.stdout}\n${result.stderr}`;

test('installer and uninstaller have portable shell syntax', { skip: !linux }, () => {
  for (const file of [install, uninstall]) {
    const result = spawnSync('sh', ['-n', file], { encoding: 'utf8' });
    assert.equal(result.status, 0, combined(result));
  }
});

for (const [id, version, like, init] of [
  ['debian', '12', '', 'systemd'], ['ubuntu', '24.04', 'debian', 'systemd'],
  ['centos', '9', 'rhel fedora', 'systemd'], ['rocky', '9.5', 'rhel centos fedora', 'systemd'],
]) {
  test(`dry-run ${id} ${version}: pinned verified glibc runtime and no writes`, { skip: !linux }, t => {
    const f = fixture(t, id, version, like);
    const result = dry(f, {}, ['--system']);
    assert.equal(result.status, 0, combined(result));
    assert.match(result.stdout, /24\.22\.3.*SHASUMS256/);
    assert.match(result.stdout, new RegExp(`init=${init}`));
    assert.match(result.stdout, /no downloads, writes/);
    assert.equal(existsSync(f.prefix), false);
  });
}
for (const arch of ['x86_64', 'aarch64']) {
  test(`Alpine ${arch} uses apk with no glibc tarball`, { skip: !linux }, t => {
    const f = fixture(t, 'alpine', '3.23');
    const result = dry(f, { ARO_TEST_ARCH: arch, ARO_TEST_LIBC: 'musl' }, ['--system']);
    assert.equal(result.status, 0, combined(result));
    assert.match(result.stdout, /init=openrc/);
    assert.match(result.stdout, /apk add --no-cache nodejs npm/);
    assert.doesNotMatch(result.stdout, /download official .*linux-.*tar/);
    assert.equal(existsSync(f.prefix), false);
  });
}
test('suitable local Node 22.13+ is reused', { skip: !linux }, t => {
  const f = fixture(t);
  const result = dry(f, { ARO_TEST_NODE_VERSION: '22.13.0' });
  assert.equal(result.status, 0, combined(result));
  assert.match(result.stdout, /reuse suitable local Node/);
  assert.doesNotMatch(result.stdout, /download official/);
});
for (const version of ['7', '8', '8.5']) {
  test(`CentOS ${version} is explicitly refused`, { skip: !linux }, t => {
    const f = fixture(t, 'centos', version, 'rhel fedora');
    const result = dry(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not supported native targets.*Upgrade.*Docker/);
    assert.equal(existsSync(f.prefix), false);
  });
}
test('old glibc, unsupported architecture and privileged ports are refused', { skip: !linux }, t => {
  const f = fixture(t);
  for (const [env, args, pattern] of [
    [{ ARO_TEST_GLIBC: '2.17' }, [], /glibc 2\.17 is too old/],
    [{ ARO_TEST_ARCH: 'armv7l' }, [], /Unsupported architecture/],
    [{}, ['--port', '80'], /1024\.\.65535/],
  ]) {
    const result = dry(f, env, args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
  }
});
test('unsafe and unrelated prefixes are never overwritten', { skip: !linux }, t => {
  const f = fixture(t);
  const unrelated = join(f.base, 'unrelated');
  mkdirSync(unrelated);
  writeFileSync(join(unrelated, 'keep'), 'do not touch');
  const link = join(f.base, 'linked');
  symlinkSync(unrelated, link, 'dir');
  for (const prefix of ['/opt', join(f.base, 'space path'), `${f.base}/../oops`, unrelated, join(link, 'child')]) {
    const result = dry(f, {}, ['--prefix', prefix]);
    assert.notEqual(result.status, 0, prefix);
  }
  assert.equal(readFileSync(join(unrelated, 'keep'), 'utf8'), 'do not touch');
  mkdirSync(join(f.prefix, 'var'), { recursive: true });
  symlinkSync(unrelated, join(f.prefix, 'var/data'), 'dir');
  const stateLink = dry(f);
  assert.notEqual(stateLink.status, 0);
  assert.match(stateLink.stderr, /Unexpected symlink in persistent state/);
});
test('dry-run never logs a password', { skip: !linux }, t => {
  const f = fixture(t);
  const secret = 'never-print-this-fixture-secret';
  const result = dry(f, { AMAZON_RESEARCH_WEB_PASSWORD: secret });
  assert.equal(result.status, 0, combined(result));
  assert.doesNotMatch(combined(result), new RegExp(secret));
});

test('isolated real install, upgrade and uninstall preserve data and reject fixture overrides', { skip: !linux }, t => {
  const f = fixture(t);
  // The fixture variables deliberately lie. A non-dry-run must ignore all of them.
  const args = ['--source-dir', f.source, '--prefix', f.prefix, '--no-service', '--port', '8899'];
  const result = run(args, { ARO_TEST_OS_RELEASE: '/does-not-exist', ARO_TEST_ARCH: 'bad-arch', ARO_TEST_LIBC: 'unsupported' });
  assert.equal(result.status, 0, combined(result));
  assert.match(readFileSync(join(f.prefix, 'config.env'), 'utf8'), /^PORT=8899$/m);
  assert.equal(readFileSync(join(f.prefix, 'config.env'), 'utf8').includes('PASSWORD'), false);
  const auth = join(f.prefix, 'var/data/web-auth.json');
  assert.equal(JSON.parse(readFileSync(auth, 'utf8')).hash, 'fixture-hash');
  const firstRelease = readlinkSync(join(f.prefix, 'current'));
  writeFileSync(join(f.prefix, 'var/data/preserve.txt'), 'existing-research');
  const upgrade = run(['--source-dir', f.source, '--prefix', f.prefix, '--no-service']);
  assert.equal(upgrade.status, 0, combined(upgrade));
  assert.notEqual(readlinkSync(join(f.prefix, 'current')), firstRelease);
  assert.equal(readdirSync(join(f.prefix, 'releases')).length, 2);
  assert.equal(readFileSync(join(f.prefix, 'var/data/preserve.txt'), 'utf8'), 'existing-research');
  assert.match(readFileSync(join(f.prefix, 'config.env'), 'utf8'), /^PORT=8899$/m);
  assert.equal(existsSync(join(firstRelease, 'current')), false, 'mv must not follow the old current symlink');
  const remove = spawnSync('sh', [uninstall, '--prefix', f.prefix], { encoding: 'utf8', env: cleanEnv() });
  assert.equal(remove.status, 0, combined(remove));
  assert.equal(existsSync(join(f.prefix, 'releases')), false);
  assert.equal(existsSync(auth), true);
  assert.equal(existsSync(join(f.prefix, 'config.env')), true);
  const purge = spawnSync('sh', [uninstall, '--prefix', f.prefix, '--purge-data'], { encoding: 'utf8', env: cleanEnv() });
  assert.equal(purge.status, 0, combined(purge));
  assert.equal(existsSync(auth), false);
});

test('local archive install works without a hosted application URL', { skip: !linux }, t => {
  const f = fixture(t);
  const archive = join(f.base, 'source.tar.gz');
  const pack = spawnSync('tar', ['-czf', archive, '-C', f.base, 'source'], { encoding: 'utf8' });
  assert.equal(pack.status, 0, combined(pack));
  const result = run(['--archive', archive, '--prefix', f.prefix, '--no-service']);
  assert.equal(result.status, 0, combined(result));
  assert.equal(existsSync(join(f.prefix, 'var/data/web-auth.json')), true);
});

test('offline mode refuses runtime downloads and package operations', { skip: !linux }, t => {
  const f = fixture(t);
  const result = dry(f, {}, ['--offline']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--offline requires a working local Node/);
  assert.equal(existsSync(f.prefix), false);
});

test('trusted bundled dependencies install offline and omit executable links', { skip: !linux }, t => {
  const f = fixture(t);
  const modules = join(f.source, 'node_modules');
  mkdirSync(join(modules, 'fixture-dependency'), { recursive: true });
  mkdirSync(join(modules, '.bin'));
  writeFileSync(join(modules, 'fixture-dependency/package.json'), JSON.stringify({ name: 'fixture-dependency', type: 'module', exports: './index.js' }));
  writeFileSync(join(modules, 'fixture-dependency/index.js'), 'export default true;');
  symlinkSync('../fixture-dependency/index.js', join(modules, '.bin/tool'));
  const server = join(f.source, 'src/web-server.js');
  writeFileSync(server, `import 'fixture-dependency';\n${readFileSync(server, 'utf8')}`);
  const result = run(['--source-dir', f.source, '--prefix', f.prefix, '--no-service', '--offline']);
  assert.equal(result.status, 0, combined(result));
  assert.match(result.stdout, /npm ci skipped/);
  assert.equal(existsSync(join(f.prefix, 'current/node_modules/fixture-dependency/index.js')), true);
  assert.equal(existsSync(join(f.prefix, 'current/node_modules/.bin')), false);
});

test('failed bundled install can be retried and external dependency links are refused', { skip: !linux }, t => {
  const f = fixture(t);
  const args = ['--source-dir', f.source, '--prefix', f.prefix, '--no-service', '--skip-install'];
  const first = run(args);
  assert.notEqual(first.status, 0);
  assert.match(first.stderr, /requires a trusted bundled node_modules/);
  const modules = join(f.source, 'node_modules');
  mkdirSync(modules);
  symlinkSync('/etc', join(modules, 'outside'));
  const unsafe = run(args);
  assert.notEqual(unsafe.status, 0);
  assert.match(unsafe.stderr, /non-.bin symlink/);
  rmSync(join(modules, 'outside'));
  const retry = run(args);
  assert.equal(retry.status, 0, combined(retry));
  assert.equal(existsSync(join(f.prefix, 'var/data/web-auth.json')), true);
});

test('upgrades refuse changing persisted system mode implicitly', { skip: !linux }, t => {
  const f = fixture(t);
  mkdirSync(f.prefix);
  writeFileSync(join(f.prefix, '.amazon-research-install'), 'amazon-research-open-install-v1\nsystem=yes\ninit=systemd\n');
  const result = dry(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /same --system mode/);
});

test('Docker deployment uses nonroot official Node 24 and persistent named volumes', () => {
  const docker = readFileSync(join(root, 'Dockerfile'), 'utf8');
  const compose = readFileSync(join(root, 'compose.yaml'), 'utf8');
  assert.match(docker, /^FROM node:24-alpine$/m);
  assert.match(docker, /npm ci --omit=dev --ignore-scripts/);
  assert.match(docker, /^USER node$/m);
  assert.match(docker, /127\.0\.0\.1:8787\/api\/health/);
  assert.match(docker, /--init && unset AMAZON_RESEARCH_WEB_PASSWORD && exec node/);
  for (const [volume, path] of [['research-data', 'data'], ['research-reports', 'reports'], ['research-incoming', 'incoming']]) {
    assert.match(compose, new RegExp(`${volume}:/app/${path}`));
  }
  assert.doesNotMatch(compose, /\.\/:\/app/);
});
