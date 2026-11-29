import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { MonitorStore, MonitorScheduler, sanitizeError } from '../src/monitors.js';

const HOUR = 60 * 60 * 1000;
const asin = 'B000TEST01';
const input = (extra = {}) => ({ asin, site: 'US', keywords: ['wireless mouse'], ...extra });

function clock(start = Date.UTC(2026, 0, 1)) {
  let time = start;
  return { now: () => time, set: value => { time = value; }, advance: amount => { time += amount; }, value: () => time };
}

async function tempDb(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aro-monitor-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return path.join(dir, 'research.sqlite');
}

test('monitor schema migrates alongside and preserves existing observations and cache', async t => {
  const filename = await tempDb(t);
  const legacy = new Store(filename);
  legacy.add('product', { asin, site: 'US', title: 'retained legacy evidence', observedAt: '2026-01-01T00:00:00Z' });
  legacy.cacheSet('https://www.amazon.com/dp/B000TEST01', { body: 'retained cache', fetchedAt: '2026-01-01T00:00:00Z' }, HOUR);
  const monitors = new MonitorStore(legacy.db, { now: () => Date.UTC(2026, 0, 1) });
  const created = monitors.create(input());
  assert.equal(created.enabled, false);
  assert.equal(created.intervalHours, 24);
  assert.equal(created.nextRunAt, null);
  assert.deepEqual(legacy.list('product')[0].title, 'retained legacy evidence');
  assert.equal(legacy.cacheGet('https://www.amazon.com/dp/B000TEST01').body, 'retained cache');
  legacy.close();

  const reopened = new Store(filename);
  const afterRestart = new MonitorStore(reopened.db);
  assert.equal(afterRestart.get(created.id).asin, asin);
  assert.deepEqual(reopened.list('product')[0].title, 'retained legacy evidence');
  assert.equal(reopened.cacheGet('https://www.amazon.com/dp/B000TEST01').body, 'retained cache');
  reopened.close();
});

test('create/update validate exact fields, defaults, limits, dedupe, and safe string data', () => {
  const store = new Store();
  try {
    const monitors = new MonitorStore(store.db, { now: () => Date.UTC(2026, 0, 1) });
    const created = monitors.create({ asin: ' b000test01 ', site: 'uk', keywords: [' test ', 'TEST', '新品'] });
    assert.equal(created.site, 'GB');
    assert.deepEqual(created.keywords, ['test', '新品']);
    assert.throws(() => monitors.create({ ...input(), nextRunAt: '2099-01-01T00:00:00Z' }), /Unknown monitor field/);
    assert.throws(() => monitors.create(Object.assign(Object.create({ polluted: true }), input())), /plain object/);
    const extraKeywordField = ['safe']; extraKeywordField.extra = 'ignored';
    assert.throws(() => monitors.create(input({ keywords: extraKeywordField })), /only string items/);
    const accessorKeywords = [];
    Object.defineProperty(accessorKeywords, '0', { enumerable: true, get() { throw new Error('must not execute'); } });
    accessorKeywords.length = 1;
    assert.throws(() => monitors.create(input({ keywords: accessorKeywords })), /only string items/);
    assert.throws(() => monitors.create(input({ intervalHours: 0 })), /1 to 720/);
    assert.throws(() => monitors.create(input({ keywords: ['x'.repeat(101)] })), /1 to 100/);
    assert.throws(() => monitors.create(input({ keywords: ['x'.repeat(100), ''] })), /1 to 100/);
    assert.throws(() => monitors.update(created.id, { nextRunAt: '2040-01-01' }), /Unknown monitor field/);
    assert.throws(() => monitors.create(input({ enabled: 'yes' })), /enabled must be boolean/);
    assert.equal(monitors.update(created.id, { intervalHours: 720 }).intervalHours, 720);
    for (let i = 1; i < 19; i += 1) monitors.create(input({ asin: `B000TEST${String(i).padStart(2, '0')}` }));
    assert.equal(monitors.list().length, 19);
    monitors.create(input({ asin: 'B000TEST20' }));
    assert.throws(() => monitors.create(input({ asin: 'B000TEST21' })), error => error.code === 'MONITOR_LIMIT');
  } finally { store.close(); }
});

test('disabled monitors never due; enabling and manual claim schedule and persist lifecycle', () => {
  const store = new Store();
  const time = clock();
  try {
    const monitors = new MonitorStore(store.db, { now: time.now });
    const monitor = monitors.create(input({ intervalHours: 2 }));
    time.advance(4 * HOUR);
    assert.equal(monitors.claimDue().length, 0);
    const manual = monitors.claim(monitor.id, { manual: true });
    assert.equal(manual.lastStatus, 'queued');
    assert.equal(monitors.claim(monitor.id, { manual: true }), null);
    assert.equal(monitors.markQueued(monitor.id, 'job-manual', { runId: manual.runId }).lastJobId, 'job-manual');
    assert.equal(monitors.markRunning(monitor.id, 'job-manual', { runId: manual.runId }).lastStatus, 'running');
    const finished = monitors.finish(monitor.id, { jobId: 'job-manual', runId: manual.runId, status: 'succeeded', summary: { products: 1 } });
    assert.equal(finished.lastStatus, 'succeeded');
    assert.equal(finished.nextRunAt, null);
    assert.deepEqual(monitors.runs(monitor.id)[0].summary, { products: 1 });
    const enabled = monitors.update(monitor.id, { enabled: true });
    assert.equal(enabled.nextRunAt, new Date(time.value() + 2 * HOUR).toISOString());
    assert.equal(monitors.claimDue().length, 0);
    time.advance(2 * HOUR);
    assert.equal(monitors.claimDue().length, 1);
    assert.equal(monitors.claimDue().length, 0);
    assert.equal(monitors.update(monitor.id, { enabled: false }).nextRunAt, null);
  } finally { store.close(); }
});

test('claim/finish isolation: deleting a running monitor and stale callbacks are harmless', () => {
  const store = new Store();
  try {
    const monitors = new MonitorStore(store.db);
    const first = monitors.create(input({ enabled: true }));
    const second = monitors.create(input({ asin: 'B000TEST02', enabled: true }));
    const claimedFirst = monitors.claim(first.id);
    monitors.markQueued(first.id, 'job-a', { runId: claimedFirst.runId });
    monitors.markRunning(first.id, 'job-a', { runId: claimedFirst.runId });
    const claimedSecond = monitors.claim(second.id);
    monitors.markQueued(second.id, 'job-b', { runId: claimedSecond.runId });
    monitors.remove(first.id);
    assert.equal(monitors.markRunning(first.id, 'job-a'), null);
    assert.equal(monitors.finish(first.id, { jobId: 'job-a', status: 'succeeded' }), null);
    assert.equal(monitors.get(second.id).lastStatus, 'queued');
    assert.equal(monitors.markRunning(second.id, 'wrong-job'), null);
    assert.equal(monitors.get(second.id).lastStatus, 'queued');
    monitors.markRunning(second.id, 'job-b');
    monitors.finish(second.id, { jobId: 'job-b', status: 'failed', error: 'Authorization: Bearer secret-value ' + 'x'.repeat(3000) });
    assert.equal(monitors.get(second.id).lastStatus, 'failed');
    assert.ok(monitors.get(second.id).lastError.length <= 1000);
    assert.ok(!monitors.get(second.id).lastError.includes('secret-value'));
    assert.equal(monitors.runs(first.id)[0].status, 'running');
  } finally { store.close(); }
});

test('due time and minimum interval prevent early or duplicate claims', () => {
  const store = new Store();
  const time = clock();
  try {
    const monitors = new MonitorStore(store.db, { now: time.now });
    const monitor = monitors.create(input({ enabled: true, intervalHours: 1 }));
    const claimed = monitors.claimDue();
    assert.equal(claimed.length, 1);
    monitors.markQueued(monitor.id, 'job-one', { runId: claimed[0].runId });
    monitors.finish(monitor.id, { status: 'succeeded', jobId: 'job-one' });
    assert.equal(monitors.claimDue().length, 0);
    time.advance(HOUR - 1);
    assert.equal(monitors.claimDue().length, 0);
    time.advance(1);
    assert.equal(monitors.claimDue().length, 1);
  } finally { store.close(); }
});

test('scheduler start/stop, offline/paused, queue rejection backoff, and concurrent tick', async () => {
  const store = new Store();
  const time = clock();
  try {
    const monitors = new MonitorStore(store.db, { now: time.now });
    const due = monitors.create(input({ enabled: true, intervalHours: 1 }));
    let enqueues = 0;
    const offline = new MonitorScheduler({ store: monitors, offline: true, enqueue: () => { enqueues += 1; } });
    assert.equal((await offline.tick()).reason, 'offline');
    assert.equal(enqueues, 0);
    assert.equal(monitors.get(due.id).lastStatus, null);

    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const scheduler = new MonitorScheduler({ store: monitors, intervalMs: 1, enqueue: async monitor => {
      enqueues += 1;
      await gate;
      return { id: 'scheduled-job' };
    } });
    scheduler.start();
    assert.equal(scheduler.status().started, true);
    const a = scheduler.tick(); const b = scheduler.tick();
    await Promise.resolve();
    assert.equal(enqueues, 1);
    release();
    await Promise.all([a, b]);
    assert.equal(monitors.get(due.id).lastStatus, 'queued');
    scheduler.stop();
    assert.equal(scheduler.status().started, false);

    const rejected = monitors.create(input({ asin: 'B000TEST02', enabled: true, intervalHours: 1 }));
    const failing = new MonitorScheduler({ store: monitors, enqueue: () => { throw new Error('queue full'); } });
    assert.equal((await failing.tick()).failed, 1);
    const afterFail = monitors.get(rejected.id);
    assert.equal(afterFail.lastStatus, 'failed');
    assert.ok(Date.parse(afterFail.nextRunAt) > time.value());
    const previous = afterFail.nextRunAt;
    assert.equal((await failing.tick()).failed, 0);
    assert.equal(monitors.get(rejected.id).nextRunAt, previous);
  } finally { store.close(); }
});

test('restart recovery interrupts queued/running records without claiming success', () => {
  const filename = ':memory:';
  const store = new Store(filename);
  const time = clock();
  try {
    let monitors = new MonitorStore(store.db, { now: time.now });
    const queued = monitors.create(input({ enabled: true }));
    const queuedClaim = monitors.claim(queued.id);
    monitors.markQueued(queued.id, 'queued-job', { runId: queuedClaim.runId });
    const running = monitors.create(input({ asin: 'B000TEST02', enabled: true }));
    const runningClaim = monitors.claim(running.id);
    monitors.markQueued(running.id, 'running-job', { runId: runningClaim.runId });
    monitors.markRunning(running.id, 'running-job');
    // Simulate a new process opening the same underlying DatabaseSync.
    monitors = new MonitorStore(store.db, { now: time.now });
    assert.equal(monitors.recoverInterrupted(), 2);
    assert.equal(monitors.recoverInterrupted(), 0);
    assert.equal(monitors.get(queued.id).lastStatus, 'interrupted');
    assert.equal(monitors.get(running.id).lastStatus, 'interrupted');
    assert.equal(monitors.runs(queued.id)[0].status, 'interrupted');
    assert.equal(monitors.runs(running.id)[0].status, 'interrupted');
    assert.ok(Date.parse(monitors.get(queued.id).nextRunAt) > time.value());
    assert.equal(monitors.finish(running.id, { status: 'succeeded', jobId: 'running-job' }), null);
    assert.equal(monitors.get(running.id).lastStatus, 'interrupted');
  } finally { store.close(); }
});

test('cross-country normalization keeps site as an independent market field', () => {
  const store = new Store();
  try {
    const monitors = new MonitorStore(store.db);
    const us = monitors.create(input({ site: 'US' }));
    const de = monitors.create(input({ site: 'DE' }));
    assert.equal(monitors.list({ asin, site: 'US' }).length, 1);
    assert.equal(monitors.list({ asin, site: 'DE' }).length, 1);
    assert.notEqual(us.site, de.site);
  } finally { store.close(); }
});

test('cancel and disable preserve ownership, history, and the minimum future interval', () => {
  const store = new Store(); const time = clock();
  try {
    const monitors = new MonitorStore(store.db, { now: time.now });
    const monitor = monitors.create(input({ enabled: true, intervalHours: 1 }));
    const first = monitors.claim(monitor.id);
    monitors.markQueued(monitor.id, 'old-job', { runId: first.runId });
    monitors.markRunning(monitor.id, 'old-job', { runId: first.runId });
    assert.equal(monitors.update(monitor.id, { enabled: false }).lastStatus, 'running');
    assert.equal(monitors.get(monitor.id).nextRunAt, null);
    assert.equal(monitors.claim(monitor.id, { manual: true }), null);
    monitors.finish(monitor.id, { status: 'cancelled', jobId: 'old-job', runId: first.runId });
    assert.equal(monitors.runs(monitor.id)[0].status, 'cancelled');
    assert.equal(monitors.get(monitor.id).nextRunAt, null);
    monitors.update(monitor.id, { enabled: true });
    assert.equal(monitors.get(monitor.id).nextRunAt, new Date(time.value() + HOUR).toISOString());
    const second = monitors.claim(monitor.id, { manual: true });
    assert.notEqual(second.runId, first.runId);
    assert.equal(monitors.finish(monitor.id, { status: 'failed' }), null);
    assert.equal(monitors.markQueued(monitor.id, 'late-job', { runId: first.runId }), null);
    assert.equal(monitors.markRunning(monitor.id, 'old-job', { runId: first.runId }), null);
    assert.equal(monitors.finish(monitor.id, { status: 'succeeded', jobId: 'old-job', runId: first.runId }), null);
    assert.equal(monitors.get(monitor.id).lastStatus, 'queued');
    monitors.markQueued(monitor.id, 'new-job', { runId: second.runId });
    assert.equal(monitors.finish(monitor.id, { status: 'cancelled', jobId: 'new-job', runId: second.runId }).lastStatus, 'cancelled');
    assert.equal(monitors.runs(monitor.id).length, 2);
  } finally { store.close(); }
});

test('scheduler timer hooks unref, pause, stop, and restart without creating phantom runs', async () => {
  const store = new Store(); const time = clock();
  try {
    const monitors = new MonitorStore(store.db, { now: time.now });
    const monitor = monitors.create(input({ enabled: true }));
    let callback; let clears = 0; let unrefs = 0; let timerStarts = 0; let enqueues = 0; let paused = true;
    const timer = { unref() { unrefs += 1; } };
    const scheduler = new MonitorScheduler({ store: monitors, paused: () => paused,
      enqueue: () => { enqueues += 1; return { id: `timer-job-${enqueues}` }; },
      setIntervalFn(fn, interval) { callback = fn; timerStarts += 1; assert.equal(interval, 60000); return timer; },
      clearIntervalFn(value) { assert.equal(value, timer); clears += 1; }
    });
    scheduler.start(); scheduler.start();
    assert.equal(timerStarts, 1); assert.equal(unrefs, 1);
    assert.equal((await scheduler.tick()).reason, 'paused');
    assert.equal(monitors.runs(monitor.id).length, 0);
    assert.equal(monitors.get(monitor.id).nextRunAt, new Date(time.value()).toISOString());
    scheduler.stop(); paused = false;
    callback();
    assert.equal((await scheduler.tick()).reason, 'stopped');
    assert.equal(enqueues, 0);
    scheduler.start();
    assert.equal(timerStarts, 2);
    assert.equal((await scheduler.tick()).enqueued, 1);
    scheduler.stop(); scheduler.stop();
    assert.equal(clears, 2);
    assert.equal((await scheduler.tick()).reason, 'stopped');
  } finally { store.close(); }
});

test('two schedulers share atomic claims and rejected job ids cannot strand a queued claim', async () => {
  const store = new Store(); const time = clock();
  try {
    const monitors = new MonitorStore(store.db, { now: time.now });
    const one = monitors.create(input({ enabled: true, intervalHours: 1 }));
    let attempts = 0;
    const enqueue = monitor => {
      attempts += 1;
      assert.equal(typeof monitor.runId, 'number');
      assert.equal(Object.keys(monitor).includes('runId'), false);
      return { id: 'same-job' };
    };
    const first = new MonitorScheduler({ store: monitors, enqueue });
    const second = new MonitorScheduler({ store: new MonitorStore(store.db, { now: time.now }), enqueue });
    const both = await Promise.all([first.tick(), second.tick()]);
    assert.equal(both.reduce((sum, row) => sum + row.enqueued, 0), 1);
    assert.equal(attempts, 1);
    monitors.finish(one.id, { status: 'succeeded', jobId: 'same-job' });
    const other = monitors.create(input({ asin: 'B000TEST02', enabled: true, intervalHours: 1 }));
    assert.equal((await second.tick()).failed, 1);
    assert.equal(monitors.get(other.id).lastStatus, 'failed');
    assert.equal(monitors.runs(other.id)[0].summary.stage, 'enqueue');
    assert.equal(monitors.claimDue().length, 0);
  } finally { store.close(); }
});

test('queue callbacks may start or finish before asynchronous enqueue returns', async () => {
  const store = new Store(); const time = clock();
  try {
    const monitors = new MonitorStore(store.db, { now: time.now });
    const monitor = monitors.create(input({ enabled: true }));
    const scheduler = new MonitorScheduler({ store: monitors, enqueue: async claimed => {
      assert.equal(monitors.markRunning(claimed.id, 'fast-job', { runId: claimed.runId }).lastStatus, 'running');
      monitors.finish(claimed.id, { status: 'succeeded', jobId: 'fast-job', runId: claimed.runId });
      return { id: 'fast-job' };
    } });
    assert.equal((await scheduler.tick()).enqueued, 1);
    assert.equal(monitors.get(monitor.id).lastStatus, 'succeeded');
    assert.equal(monitors.runs(monitor.id).length, 1);
  } finally { store.close(); }
});

test('reopening the SQLite file retains configs, completed history, and explicit interruption recovery', async t => {
  const filename = await tempDb(t); const time = clock();
  let db = new DatabaseSync(filename);
  let monitors = new MonitorStore(db, { now: time.now });
  const monitor = monitors.create(input({ enabled: true, intervalHours: 2 }));
  const completed = monitors.claim(monitor.id);
  monitors.markQueued(monitor.id, 'completed-job', { runId: completed.runId });
  monitors.finish(monitor.id, { status: 'succeeded', jobId: 'completed-job', runId: completed.runId });
  time.advance(2 * HOUR);
  const unfinished = monitors.claimDue()[0];
  monitors.markQueued(monitor.id, 'unfinished-job', { runId: unfinished.runId });
  db.close(); time.advance(HOUR);
  db = new DatabaseSync(filename);
  try {
    monitors = new MonitorStore(db, { now: time.now });
    assert.equal(monitors.get(monitor.id).lastStatus, 'queued');
    assert.equal(monitors.recoverInterrupted(), 1);
    assert.deepEqual(monitors.runs(monitor.id).map(row => row.status), ['interrupted', 'succeeded']);
    assert.equal(monitors.get(monitor.id).nextRunAt, new Date(time.value() + 2 * HOUR).toISOString());
    assert.equal(monitors.claimDue().length, 0);
    assert.equal(monitors.get(monitor.id).keywords[0], 'wireless mouse');
  } finally { db.close(); }
});

test('extreme inputs and secret-bearing summaries are bounded without mutating configuration', () => {
  const store = new Store(); const time = clock();
  try {
    const monitors = new MonitorStore(store.db, { now: time.now });
    const monitor = monitors.create(input({ keywords: ['😀'.repeat(100), "literal %_' OR 1=1--"] }));
    for (const id of [0, -1, NaN, Infinity, 1.5, '1 OR 1=1', {}, null]) assert.throws(() => monitors.get(id), /positive integer/);
    for (const intervalHours of [null, '24', 0, 721, Infinity, 1.1]) assert.throws(() => monitors.update(monitor.id, { intervalHours }), /integer/);
    assert.throws(() => monitors.create(input({ keywords: ['😀'.repeat(101)] })), /1 to 100/);
    assert.throws(() => monitors.update(monitor.id, JSON.parse('{"__proto__":{"enabled":true}}')), /Unknown monitor field/);
    assert.throws(() => monitors.update(monitor.id, { lastStatus: 'succeeded' }), /Unknown monitor field/);
    assert.equal(monitors.list({ site: 'US', asin }).length, 1);
    const claimed = monitors.claim(monitor.id, { manual: true });
    monitors.finish(monitor.id, { status: 'failed', runId: claimed.runId,
      error: new Error('request failed token=TOP_SECRET'),
      summary: { token: 'TOP_SECRET', headers: { cookie: 'TOP_SECRET' }, nested: { text: 'Authorization: Bearer TOP_SECRET', count: 2 } }
    });
    assert.equal(JSON.stringify(monitors.runs(monitor.id)).includes('TOP_SECRET'), false);
    assert.equal(monitors.runs(monitor.id)[0].summary.nested.count, 2);
    assert.equal(monitors.get(monitor.id).enabled, false);
    assert.equal(monitors.get(monitor.id).keywords.length, 2);
  } finally { store.close(); }
});

for (const method of ['markQueued', 'markRunning']) test(`${method} requires claim ownership for initial binding but accepts callbacks for an already-bound job`, t => {
  const store = new Store(); t.after(() => store.close());
  const monitors = new MonitorStore(store.db);
  const monitor = monitors.create(input());
  const first = monitors.claim(monitor.id, { manual: true });
  assert.equal(monitors.finish(monitor.id, { status: 'failed', runId: first.runId, error: 'enqueue failed' }).lastStatus, 'failed');
  const second = monitors.claim(monitor.id, { manual: true });
  assert.notEqual(first.runId, second.runId);
  assert.equal(monitors[method](monitor.id, 'old-late-job'), null);
  assert.equal(monitors[method](monitor.id, 'old-late-job', { runId: first.runId }), null);
  assert.equal(monitors.get(monitor.id).lastStatus, 'queued');
  assert.equal(monitors.get(monitor.id).lastJobId, null);
  const active = monitors.runs(monitor.id)[0];
  assert.equal(active.id, second.runId); assert.equal(active.status, 'queued'); assert.equal(active.jobId, null);
  assert.equal(monitors[method](monitor.id, 'current-job', { runId: second.runId }).lastJobId, 'current-job');
  assert.equal(monitors.markQueued(monitor.id, 'current-job').lastJobId, 'current-job');
  assert.equal(monitors.markRunning(monitor.id, 'current-job').lastStatus, 'running');
  assert.equal(monitors.markRunning(monitor.id).lastStatus, 'running');
  assert.equal(monitors.markQueued(monitor.id, 'wrong-job'), null);
  assert.equal(monitors.markRunning(monitor.id, 'wrong-job'), null);
  assert.equal(monitors.finish(monitor.id, { status: 'succeeded', jobId: 'current-job' }).lastStatus, 'succeeded');
  assert.equal(monitors.runs(monitor.id).length, 2);
});

test('credential sanitizer clips retained errors', () => {
  const value = sanitizeError(new Error('Cookie: session=SECRET; Authorization: Bearer abcdefghi; ' + 'x'.repeat(3000)));
  assert.ok(value.length <= 1000);
  assert.ok(!value.includes('SECRET'));
  assert.ok(!value.includes('abcdefghi'));
});
