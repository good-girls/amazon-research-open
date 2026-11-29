import { randomUUID } from 'node:crypto';
import { ResearchError, asError } from './config.js';

const terminal = status => ['succeeded','failed','cancelled'].includes(status);
const now = () => new Date().toISOString();

/** One worker avoids concurrent page collection and makes cancellation explicit. */
export class JobQueue {
  constructor({ maxQueued=16, maxHistory=50, maxResultBytes=4*1024*1024 }={}) {
    this.entries = new Map();
    this.pending = [];
    this.running = null;
    this.maxQueued = maxQueued;
    this.maxHistory = maxHistory;
    this.maxResultBytes = maxResultBytes;
    this.closed = false;
    this.idleWaiters = [];
  }
  submit({ tool, label, run, cleanup }) {
    if (this.closed) throw Object.assign(new ResearchError('SHUTTING_DOWN','服务正在停止。'),{statusCode:503});
    if (this.pending.length >= this.maxQueued) throw Object.assign(new ResearchError('QUEUE_FULL','任务队列已满，请等待现有任务完成。'),{statusCode:429});
    for (const [id,entry] of this.entries) {
      if (this.entries.size < this.maxHistory) break;
      if (terminal(entry.job.status)) this.entries.delete(id);
    }
    const job = { id:randomUUID(), tool, label:label ?? tool, status:'queued', createdAt:now() };
    this.entries.set(job.id,{job,run,cleanup,controller:new AbortController()});
    this.pending.push(job.id);
    queueMicrotask(()=>this.drain());
    return this.get(job.id);
  }
  get(id) { const value=this.entries.get(id)?.job;return value ? structuredClone(value) : null; }
  list() { return [...this.entries.values()].map(({job})=>{ const {result,...metadata}=job;return structuredClone({...metadata,hasResult:result!==undefined}); }).reverse(); }
  async clean(entry) {
    if (!entry.cleanup) return;
    const fn=entry.cleanup;entry.cleanup=null;
    try { await fn(); } catch { /* Cleanup cannot turn a successful research operation into failure. */ }
  }
  async drain() {
    if (this.running) return;
    while (this.pending.length && !this.closed) {
      const id=this.pending.shift();const entry=this.entries.get(id);
      if (!entry || entry.job.status !== 'queued') continue;
      this.running=id;entry.job.status='running';entry.job.startedAt=now();
      try {
        const result=await entry.run(entry.controller.signal);
        if (entry.controller.signal.aborted) throw new ResearchError('CANCELLED','任务已取消；已经保存的观察数据不会回滚。');
        const encoded=JSON.stringify(result ?? null);
        entry.job.result=Buffer.byteLength(encoded) <= this.maxResultBytes ? result : {
          status:result?.status ?? 'ok', truncated:true,
          message:'结果超过网页保留上限。请生成研究报告后下载完整数据，或使用 CLI/MCP。',
          ...(result?.summary ? {summary:result.summary}:{}),
          ...(result?.files ? {files:result.files}:{}),
          ...(result?.directory ? {directory:result.directory}:{})
        };
        entry.job.status='succeeded';
      } catch (error) {
        entry.job.status=entry.controller.signal.aborted ? 'cancelled' : 'failed';
        entry.job.error=entry.job.status === 'cancelled' ? {code:'CANCELLED',message:'任务已取消；已经保存的观察数据不会回滚。'} : asError(error);
      } finally {
        entry.job.finishedAt=now();entry.run=null;
        await this.clean(entry);this.running=null;
      }
    }
    if (!this.running && (!this.pending.length || this.closed)) {
      for (const resolve of this.idleWaiters.splice(0)) resolve();
    }
  }
  async cancel(id) {
    const entry=this.entries.get(id);
    if (!entry) throw Object.assign(new ResearchError('JOB_NOT_FOUND','任务不存在或已过期。'),{statusCode:404});
    if (terminal(entry.job.status)) return this.get(id);
    entry.controller.abort(new ResearchError('CANCELLED','任务已取消。'));
    entry.job.cancelRequested=true;
    if (entry.job.status === 'queued') {
      entry.job.status='cancelled';entry.job.finishedAt=now();
      entry.job.error={code:'CANCELLED',message:'排队任务已取消。'};
      this.pending=this.pending.filter(value=>value!==id);
      await this.clean(entry);
    }
    return this.get(id);
  }
  async close() {
    this.closed=true;
    for (const entry of this.entries.values()) if (!terminal(entry.job.status)) await this.cancel(entry.job.id);
    this.pending=[];
    if (this.running) await new Promise(resolve=>this.idleWaiters.push(resolve));
  }
}
