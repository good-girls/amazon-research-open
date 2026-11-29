import robotsParser from 'robots-parser';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { SITES, ResearchError } from './config.js';

// A queued operation can stop waiting immediately without breaking the host's
// scheduling chain for the operations that are still active.
function untilAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
    if (signal.aborted) { Promise.resolve(promise).catch(() => {}); abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(value => {
      signal.removeEventListener('abort', abort); resolve(value);
    }, error => {
      signal.removeEventListener('abort', abort); reject(error);
    });
  });
}

const HOSTS = new Set([...Object.values(SITES).map(s => s.domain), 'completion.amazon.com', 'completion.amazon.co.uk', 'completion.amazon.de', 'completion.amazon.fr', 'completion.amazon.it', 'completion.amazon.es', 'completion.amazon.ca', 'completion.amazon.co.jp', 'completion.amazon.com.au', 'completion.amazon.in', 'completion.amazon.com.mx', 'completion.amazon.com.br', 'completion.amazon.ae', 'completion.amazon.sa']);
export function validatePublicUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new ResearchError('INVALID_URL', 'An absolute HTTPS Amazon URL is required.'); }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !HOSTS.has(url.hostname))
    throw new ResearchError('URL_NOT_ALLOWED', 'Only known public Amazon hosts over HTTPS are allowed.');
  return url;
}
export class PublicClient {
  constructor(store, config, fetchFn = globalThis.fetch) {
    this.store = store; this.config = config; this.fetchFn = fetchFn;
    this.robots = new Map(); this.queues = new Map(); this.lastRequest = new Map();
    this.shutdown = new AbortController(); this.requestContext = new AsyncLocalStorage();
  }
  assertActive() {
    if (this.shutdown.signal.aborted) throw new ResearchError('CLIENT_CLOSED', 'The public client is closed.');
    if (this.requestContext.getStore()?.aborted) throw new ResearchError('REQUEST_CANCELLED', 'The research request was cancelled.');
  }
  signal(timeout = false) {
    const signals = [this.shutdown.signal];
    const request = this.requestContext.getStore();
    if (request) signals.push(request);
    if (timeout) signals.push(AbortSignal.timeout(this.config.timeoutMs));
    return AbortSignal.any(signals);
  }
  async withSignal(signal, fn) {
    return this.requestContext.run(signal, () => { this.assertActive(); return fn(); });
  }
  close() {
    if (this.shutdown.signal.aborted) return;
    this.shutdown.abort(new ResearchError('CLIENT_CLOSED', 'The public client is closed.'));
    this.robots.clear(); this.queues.clear(); this.lastRequest.clear();
  }
  async pace(host) {
    this.assertActive();
    const signal = this.signal();
    const prior = this.queues.get(host) || Promise.resolve();
    const next = prior.catch(() => {}).then(async () => {
      this.assertActive();
      const wait = Math.max(0, (this.lastRequest.get(host) || 0) + this.config.minIntervalMs - Date.now());
      if (wait) await delay(wait, undefined, { signal });
      this.assertActive();
      this.lastRequest.set(host, Date.now());
    });
    this.queues.set(host, next);
    const cleanup = () => { if (this.queues.get(host) === next) this.queues.delete(host); };
    next.then(cleanup, cleanup);
    try { await untilAborted(next, signal); }
    catch (error) { this.assertActive(); throw error; }
  }
  async raw(url, { maxBytes = this.config.maxBytes, allow404 = false, redirects = 0 } = {}) {
    this.assertActive();
    const parsed = validatePublicUrl(url);
    await this.pace(parsed.hostname);
    this.assertActive();
    const signal = this.signal(true);
    let response;
    try {
      const pending = Promise.resolve(this.fetchFn(parsed.href, {
        redirect: 'manual', signal,
        headers: { 'User-Agent': this.config.userAgent, Accept: 'text/html,application/json,text/plain;q=0.8', 'Accept-Language': 'en-US,en;q=0.8' }
      }));
      // Native fetch obeys its signal; also discard a late response from an
      // injected transport that does not cooperate with cancellation.
      pending.then(result => { if (signal.aborted) result.body?.cancel().catch(() => {}); }, () => {});
      response = await untilAborted(pending, signal);
      this.assertActive();
    } catch (error) { this.assertActive(); throw new ResearchError('NETWORK_ERROR', `Could not fetch ${parsed.hostname}: ${error.message}`); }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || redirects >= 3) throw new ResearchError('REDIRECT_ERROR', 'Too many redirects or missing redirect location.');
      const next = validatePublicUrl(new URL(location, parsed).href);
      if (next.hostname !== parsed.hostname) throw new ResearchError('CROSS_HOST_REDIRECT', 'Cross-host redirects are not allowed; select the destination marketplace explicitly.', { from: parsed.href, to: next.href });
      if (allow404 && next.pathname !== '/robots.txt') throw new ResearchError('ROBOTS_REDIRECT', 'Unexpected robots.txt redirect; automatic fetching stopped.');
      // A redirected path must independently satisfy that host's robots rules.
      if (next.pathname !== '/robots.txt') await this.checkRobots(next.href);
      return this.raw(next.href, { maxBytes, allow404, redirects: redirects + 1 });
    }
    if (allow404 && response.status === 404) { await response.body?.cancel(); return { body: '', status: 404, contentType: 'text/plain', fetchedAt: new Date().toISOString(), url: parsed.href }; }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ResearchError(response.status === 429 ? 'RATE_LIMITED' : response.status === 401 || response.status === 403 ? 'ACCESS_DENIED' : 'HTTP_ERROR', `Public endpoint returned HTTP ${response.status}.`, { status: response.status, url: parsed.href, nextAction: 'Use a saved public page or browser capture. Do not retry aggressively.' });
    }
    const length = Number(response.headers.get('content-length'));
    if (length > maxBytes) { await response.body?.cancel(); throw new ResearchError('RESPONSE_TOO_LARGE', 'The public response exceeded the byte limit.'); }
    const reader = response.body?.getReader(); const chunks = []; let size = 0;
    if (reader) {
      try {
        while (true) {
          this.assertActive();
          const { done, value } = await untilAborted(reader.read(), signal); if (done) break;
          size += value.byteLength;
          if (size > maxBytes) { await reader.cancel(); throw new ResearchError('RESPONSE_TOO_LARGE', 'The public response exceeded the byte limit.'); }
          chunks.push(Buffer.from(value));
        }
      } catch (error) {
        reader?.cancel(error).catch(() => {});
        this.assertActive();
        if (error instanceof ResearchError) throw error;
        throw new ResearchError('NETWORK_ERROR', `Response stream failed: ${error.message}`);
      }
    }
    return { body: Buffer.concat(chunks).toString('utf8'), contentType: response.headers.get('content-type') || '', fetchedAt: new Date().toISOString(), cached: false, url: parsed.href };
  }
  async checkRobots(value) {
    this.assertActive();
    const url = validatePublicUrl(value); const key = url.origin;
    let entry = this.robots.get(key);
    if (!entry || entry.expires < Date.now()) {
      const robotUrl = `${key}/robots.txt`;
      const cached = this.store.cacheGet(robotUrl);
      let result;
      try { result = cached || await this.raw(robotUrl, { maxBytes: 512 * 1024, allow404: true }); }
      catch (error) {
        this.assertActive();
        throw new ResearchError('ROBOTS_UNAVAILABLE', 'robots.txt could not be checked; automatic fetching stopped.', { cause: error.code, url: robotUrl });
      }
      this.assertActive();
      if (!cached) this.store.cacheSet(robotUrl, result, 6 * 60 * 60 * 1000);
      entry = { parser: robotsParser(robotUrl, result.body), expires: Date.now() + 6 * 60 * 60 * 1000 };
      this.robots.set(key, entry);
    }
    if (entry.parser.isAllowed(url.href, this.config.userAgent) === false)
      throw new ResearchError('ROBOTS_DISALLOWED', 'The site disallows automatic access to this path.', { url: url.href, nextAction: 'Import a public page you are permitted to view using browser/capture.js, or import your own CSV/JSON.' });
  }
  async get(url, { force = false } = {}) {
    this.assertActive();
    validatePublicUrl(url);
    if (this.config.offline) throw new ResearchError('OFFLINE', 'Network access is disabled. Use stored observations or import files.');
    await this.checkRobots(url);
    this.assertActive();
    if (!force) {
      const cached = this.store.cacheGet(url);
      if (cached) return { ...cached, url: cached.url || cached.finalURL || url };
    }
    const result = await this.raw(url);
    this.assertActive();
    // Access challenges are rejected by parsers and never stored as product observations.
    this.store.cacheSet(url, result, this.config.cacheTtlMs);
    return result;
  }
}
