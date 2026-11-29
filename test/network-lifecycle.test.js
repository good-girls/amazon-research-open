import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { PublicClient } from '../src/network.js';
import { settings } from '../src/config.js';

const robotsUrl = 'https://www.amazon.com/robots.txt';
const targetUrl = 'https://www.amazon.com/s?k=synthetic';
function setup(fetchFn, { minIntervalMs = 0 } = {}) {
  const store = new Store();
  store.cacheSet(robotsUrl, {
    body: 'User-agent: *\nAllow: /', contentType: 'text/plain',
    fetchedAt: new Date().toISOString(), url: robotsUrl
  }, 60_000);
  const client = new PublicClient(store, { ...settings(), minIntervalMs }, fetchFn);
  return { store, client };
}

test('cross-host redirects fail closed before requesting destination host', async () => {
  const calls = [];
  const { store, client } = setup(async url => {
    calls.push(url);
    return new Response(null, { status: 302, headers: { location: 'https://www.amazon.co.uk/dp/B000TEST01' } });
  });
  try {
    await assert.rejects(client.get(targetUrl), error => error.code === 'CROSS_HOST_REDIRECT');
    assert.deepEqual(calls, [targetUrl]);
  } finally { client.close(); store.close(); }
});

test('cache hits retain the final same-host URL as provenance', async () => {
  let calls = 0;
  const finalUrl = 'https://www.amazon.com/redirected-search';
  const { store, client } = setup(async url => {
    calls++;
    if (url === targetUrl) return new Response(null, { status: 302, headers: { location: '/redirected-search' } });
    return new Response('<html>synthetic</html>', { headers: { 'content-type': 'text/html' } });
  });
  try {
    const first = await client.get(targetUrl);
    const cached = await client.get(targetUrl);
    assert.equal(first.url, finalUrl);
    assert.equal(cached.url, finalUrl);
    assert.equal(cached.cached, true);
    assert.equal(store.cacheGet(targetUrl).url, finalUrl);
    assert.equal(calls, 2);
  } finally { client.close(); store.close(); }
});

test('close cancels an in-flight fetch and rejects subsequent requests', async () => {
  let called;
  const started = new Promise(resolve => { called = resolve; });
  let observedAbort = false;
  const { store, client } = setup((url, { signal }) => new Promise((resolve, reject) => {
    called();
    signal.addEventListener('abort', () => {
      observedAbort = true;
      reject(signal.reason);
    }, { once: true });
  }));
  const pending = client.get(targetUrl);
  try {
    await started;
    client.close();
    await assert.rejects(pending, error => error.code === 'CLIENT_CLOSED');
    assert.equal(observedAbort, true);
    await assert.rejects(client.get(targetUrl), error => error.code === 'CLIENT_CLOSED');
  } finally { client.close(); store.close(); }
});

test('close cancels a queued pacing wait without issuing fetch', async () => {
  let calls = 0;
  const { store, client } = setup(async () => {
    calls++;
    return new Response('<html>synthetic</html>', { headers: { 'content-type': 'text/html' } });
  }, { minIntervalMs: 60_000 });
  client.lastRequest.set('www.amazon.com', Date.now());
  const pending = client.get(targetUrl);
  try {
    await new Promise(resolve => setImmediate(resolve));
    client.close();
    await assert.rejects(pending, error => error.code === 'CLIENT_CLOSED');
    assert.equal(calls, 0);
  } finally { client.close(); store.close(); }
});

test('withSignal cancels only its request; a later independent request still works', async () => {
  let rejectFirst;
  let firstStarted;
  const started = new Promise(resolve => { firstStarted = resolve; });
  let calls = 0;
  const { store, client } = setup((url, { signal }) => {
    calls++;
    if (calls === 1) return new Promise((resolve, reject) => {
      rejectFirst = reject;
      firstStarted();
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return Promise.resolve(new Response('<html>synthetic</html>', { headers: { 'content-type': 'text/html' } }));
  });
  const controller = new AbortController();
  const cancelled = client.withSignal(controller.signal, () => client.get(targetUrl));
  try {
    await started;
    controller.abort(new Error('request cancelled'));
    await assert.rejects(cancelled, error => error.code === 'REQUEST_CANCELLED');
    assert.equal(typeof rejectFirst, 'function');
    const independent = await client.get(targetUrl);
    assert.equal(independent.body, '<html>synthetic</html>');
    assert.equal(independent.cached, false);
    assert.equal(calls, 2);
  } finally { client.close(); store.close(); }
});
