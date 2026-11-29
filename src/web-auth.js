import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { ResearchError } from './config.js';

const scrypt = promisify(scryptCallback);
const COOKIE = 'aro_session';
const digest = value => createHash('sha256').update(value).digest('hex');
const equal = (a,b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));

function validCredential(value) {
  return value?.version === 1 && value.algorithm === 'scrypt' && /^[a-f0-9]{32}$/.test(value.salt) && /^[a-f0-9]{128}$/.test(value.hash);
}

export class WebAuth {
  constructor(credential, { sessionMs = 12 * 60 * 60 * 1000, maxAttempts = 5, attemptWindowMs = 10 * 60 * 1000, secureCookies = false } = {}) {
    this.credential = credential;
    this.sessions = new Map();
    this.attempts = new Map();
    this.sessionMs = sessionMs;
    this.maxAttempts = maxAttempts;
    this.attemptWindowMs = attemptWindowMs;
    this.secureCookies = secureCookies;
    this.activeVerifications = 0;
  }
  static async open(dataDir, { password, ...options } = {}) {
    await mkdir(dataDir,{ recursive:true });
    const filename = path.join(dataDir,'web-auth.json');
    let credential;
    try { credential = JSON.parse(await readFile(filename,'utf8')); }
    catch (error) { if (error.code !== 'ENOENT' && !password) throw new ResearchError('AUTH_CONFIG_INVALID','登录配置无法读取。可显式设置 AMAZON_RESEARCH_WEB_PASSWORD 重置。'); }
    let initialPassword = null;
    if (password !== undefined && (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password) > 1024)) {
      throw new ResearchError('WEAK_PASSWORD','AMAZON_RESEARCH_WEB_PASSWORD 必须至少 12 个字符，且不超过 1024 字节。');
    }
    if (password !== undefined || !credential) {
      const clear = password ?? randomBytes(18).toString('base64url');
      const salt = randomBytes(16).toString('hex');
      credential = { version:1,algorithm:'scrypt',salt,hash:(await scrypt(clear,salt,64)).toString('hex') };
      if (password !== undefined) {
        const temporary = `${filename}.${randomBytes(8).toString('hex')}.tmp`;
        await writeFile(temporary,JSON.stringify(credential)+'\n',{ mode:0o600,flag:'wx' });
        await rename(temporary,filename);
      } else {
        try { await writeFile(filename,JSON.stringify(credential)+'\n',{ mode:0o600,flag:'wx' });initialPassword = clear; }
        catch (error) { if (error.code !== 'EEXIST') throw error;credential = JSON.parse(await readFile(filename,'utf8')); }
      }
    }
    if (!validCredential(credential)) throw new ResearchError('AUTH_CONFIG_INVALID','登录配置无效；请显式设置 AMAZON_RESEARCH_WEB_PASSWORD 重置。');
    return { auth:new WebAuth(credential,options), initialPassword, filename };
  }
  prune(now = Date.now()) {
    for (const [key,session] of this.sessions) if (session.expiresAt <= now) this.sessions.delete(key);
    for (const [key,state] of this.attempts) if (state.resetAt <= now) this.attempts.delete(key);
  }
  session(req) {
    const token = String(req.headers.cookie ?? '').split(';').map(part=>part.trim()).find(part=>part.startsWith(COOKIE+'='))?.slice(COOKIE.length+1);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const key = digest(token);const session = this.sessions.get(key);
    if (!session || session.expiresAt <= Date.now()) { this.sessions.delete(key);return null; }
    return { ...session,key };
  }
  require(req) {
    const session = this.session(req);
    if (!session) throw Object.assign(new ResearchError('AUTH_REQUIRED','请先登录。'),{statusCode:401});
    return session;
  }
  requireCsrf(req, session) {
    if (!equal(req.headers['x-csrf-token'],session.csrfToken)) throw Object.assign(new ResearchError('CSRF_REJECTED','请求校验失败，请刷新页面后重试。'),{statusCode:403});
  }
  async login(password, address = 'unknown') {
    this.prune();
    const state = this.attempts.get(address) ?? { count:0,resetAt:Date.now()+this.attemptWindowMs };
    if (state.count >= this.maxAttempts || this.activeVerifications >= 4) throw Object.assign(new ResearchError('LOGIN_RATE_LIMITED','登录尝试过多，请稍后重试。'),{statusCode:429});
    if (this.attempts.size >= 1000 && !this.attempts.has(address)) throw Object.assign(new ResearchError('LOGIN_RATE_LIMITED','登录请求过多，请稍后重试。'),{statusCode:429});
    state.count++;this.attempts.set(address,state);
    if (typeof password !== 'string' || !password.length || Buffer.byteLength(password) > 1024) throw Object.assign(new ResearchError('INVALID_PASSWORD','口令不正确。'),{statusCode:401});
    let candidate;
    this.activeVerifications++;
    try { candidate = (await scrypt(password,this.credential.salt,64)).toString('hex'); }
    finally { this.activeVerifications--; }
    if (!equal(candidate,this.credential.hash)) throw Object.assign(new ResearchError('INVALID_PASSWORD','口令不正确。'),{statusCode:401});
    this.attempts.delete(address);
    const token = randomBytes(32).toString('base64url');
    const session = { csrfToken:randomBytes(24).toString('base64url'),expiresAt:Date.now()+this.sessionMs };
    if (this.sessions.size >= 100) this.sessions.delete(this.sessions.keys().next().value);
    this.sessions.set(digest(token),session);
    return { session,cookie:`${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(this.sessionMs/1000)}${this.secureCookies?'; Secure':''}` };
  }
  logout(session) {
    if (session) this.sessions.delete(session.key);
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${this.secureCookies?'; Secure':''}`;
  }
  close() { this.sessions.clear();this.attempts.clear(); }
}
