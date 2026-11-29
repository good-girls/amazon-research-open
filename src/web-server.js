#!/usr/bin/env node
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile, readdir, stat, realpath, unlink } from 'node:fs/promises';
import { once } from 'node:events';
import { ROOT, VERSION, settings, ResearchError, asError } from './config.js';
import { ResearchService } from './service.js';
import { toolCatalog, callTool } from './tools.js';
import { WebAuth } from './web-auth.js';
import { JobQueue } from './web-jobs.js';
import { writeReport } from './report.js';
import { readImport } from './importer.js';
import { MonitorStore, MonitorScheduler } from './monitors.js';
import { normalizeAsin, normalizeSite } from './config.js';

const MAX_IMPORT_BYTES=10*1024*1024;
const REPORT_FILES=new Map([['report.md','text/markdown; charset=utf-8'],['dashboard.html','text/html; charset=utf-8'],['data.json','application/json; charset=utf-8'],['products.csv','text/csv; charset=utf-8'],['keywords.csv','text/csv; charset=utf-8']]);
const STATIC_TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};
const bad=(code,message,statusCode=400)=>Object.assign(new ResearchError(code,message),{statusCode});
const terminalJob=status=>['succeeded','failed','cancelled'].includes(status);
function exactFields(value,fields) {
  for(const key of Object.keys(value)) if(!fields.includes(key)) throw bad('INVALID_FIELD',`未知字段：${key}`);
  return value;
}
function asinValue(value) {
  try {return normalizeAsin(decodeURIComponent(value));} catch(error) {
    if(error instanceof URIError) throw bad('INVALID_ASIN','ASIN 路径编码无效。');
    throw error;
  }
}
function collectionInput(body,asin) {
  exactFields(body,['site','keywords','refresh']);
  if(body.site!==undefined && typeof body.site!=='string') throw bad('INVALID_SITE','site 必须是字符串。');
  const keywords=body.keywords===undefined?[]:body.keywords;
  if(!Array.isArray(keywords) || keywords.length>10 || keywords.some(value=>typeof value!=='string' || !value.trim() || Array.from(value.trim()).length>100 || /[\u0000-\u001f\u007f]/.test(value))) throw bad('INVALID_KEYWORDS','keywords 最多包含 10 个 1–100 字符的字符串。');
  if(body.refresh!==undefined && typeof body.refresh!=='boolean') throw bad('INVALID_REFRESH','refresh 必须是布尔值。');
  return {asin,site:normalizeSite(body.site?.trim()??'US'),keywords:keywords.map(value=>value.trim()),refresh:body.refresh??true};
}
const inside=(root,target)=>{const relative=path.relative(root,target);return relative==='' || (!relative.startsWith('..'+path.sep) && relative!=='..' && !path.isAbsolute(relative));};

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
}
function json(res,status,value) {
  const body=JSON.stringify(value);res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)});res.end(body);
}
function checkOrigin(req) {
  if (req.headers['sec-fetch-site']==='cross-site') throw bad('ORIGIN_REJECTED','不接受跨站请求。',403);
  if (req.headers.origin) {
    let origin;try {origin=new URL(req.headers.origin);} catch {throw bad('ORIGIN_REJECTED','请求来源无效。',403);}
    if (!['http:','https:'].includes(origin.protocol) || origin.host.toLowerCase()!==String(req.headers.host).toLowerCase() || origin.username || origin.password) throw bad('ORIGIN_REJECTED','不接受跨站请求。',403);
  }
}
async function bodyJson(req,maxBytes=2*1024*1024) {
  if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type']??''))) throw bad('CONTENT_TYPE_REQUIRED','请使用 application/json 请求。',415);
  const declared=Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared>maxBytes) {req.resume();throw bad('PAYLOAD_TOO_LARGE','请求超过大小限制。',413);}
  const chunks=[];let bytes=0;
  for await (const chunk of req) {bytes+=chunk.length;if(bytes>maxBytes) {req.resume();throw bad('PAYLOAD_TOO_LARGE','请求超过大小限制。',413);}chunks.push(chunk);}
  let parsed;
  try {parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));} catch {throw bad('INVALID_JSON','请求必须是有效的 UTF-8 JSON。');}
  if (!parsed || Array.isArray(parsed) || typeof parsed!=='object') throw bad('INVALID_JSON','请求必须是 JSON 对象。');
  return parsed;
}
async function safePath(root,relative) {
  const target=path.resolve(root,relative);
  if (!inside(root,target)) throw bad('PATH_REJECTED','路径无效。',404);
  let resolved;
  try {resolved=await realpath(target);} catch(error) {if(error.code==='ENOENT'||error.code==='ENOTDIR') throw bad('NOT_FOUND','文件不存在。',404);throw error;}
  if (!inside(root,resolved)) throw bad('PATH_REJECTED','不允许访问目录外的文件。',404);
  return resolved;
}
function reportId(relative) {return Buffer.from(relative.split(path.sep).join('/')).toString('base64url');}
function decodeReportId(id) {
  if (!/^[A-Za-z0-9_-]{1,800}$/.test(id)) throw bad('REPORT_NOT_FOUND','报告不存在。',404);
  const relative=Buffer.from(id,'base64url').toString('utf8');
  if (reportId(relative)!==id || relative.includes('\\') || relative.includes('\0') || relative.split('/').some(part=>!part || part==='.' || part==='..' || part.startsWith('.')) || path.isAbsolute(relative) || /^[A-Za-z]:/.test(relative)) throw bad('REPORT_NOT_FOUND','报告不存在。',404);
  return relative;
}

export function webSettings(env=process.env) {
  const base=settings(env);
  const port=Number(env.AMAZON_RESEARCH_WEB_PORT || env.PORT || 8787);
  if (!Number.isInteger(port) || port<1 || port>65535) throw bad('INVALID_PORT','端口必须是 1–65535 的整数。');
  return {...base,importRoot:path.resolve(env.AMAZON_RESEARCH_IMPORT_DIR || path.join(base.dataDir,'incoming')),host:env.AMAZON_RESEARCH_WEB_HOST || env.HOST || '0.0.0.0',port,webRoot:path.join(ROOT,'web'),password:env.AMAZON_RESEARCH_WEB_PASSWORD || undefined,secureCookies:env.AMAZON_RESEARCH_WEB_SECURE_COOKIES==='1',monitorsPaused:env.AMAZON_RESEARCH_MONITORS_PAUSED==='1'};
}

export async function createWebApp(options={}) {
  const config={...webSettings(options.env || process.env),...options.config};
  if (options.password!==undefined) config.password=options.password;
  await Promise.all([config.dataDir,config.reportDir,config.importRoot].map(dir=>mkdir(dir,{recursive:true})));
  config.dataDir=await realpath(config.dataDir);config.reportDir=await realpath(config.reportDir);config.importRoot=await realpath(config.importRoot);
  const opened=await WebAuth.open(config.dataDir,{password:config.password,secureCookies:config.secureCookies,...options.authOptions});
  const auth=opened.auth;
  const service=options.service ?? new ResearchService(config);
  const catalog=new Map(toolCatalog(service).map(tool=>[tool.name,tool]));
  const jobs=new JobQueue(options.queueOptions);
  const reportCache=new Map();
  let closed=false;let closing;
  const monitors=new MonitorStore(service.store.db,options.monitorOptions);
  monitors.recoverInterrupted();
  const scheduler=new MonitorScheduler({intervalMs:60000,...options.schedulerOptions,store:monitors,enqueue:enqueueMonitor,
    paused:()=>Boolean(config.monitorsPaused),offline:()=>Boolean(service.config.offline)});

  function requireOnline() {
    if(service.config.offline) throw bad('OFFLINE_MODE','离线模式下不能提交在线采集任务。',409);
  }
  function enqueueMonitor(monitor) {
    let job;
    const runId=monitor.runId;
    try {
      if(closed) throw bad('SHUTTING_DOWN','服务正在停止。',503);
      requireOnline();
      job=jobs.submit({tool:'asin_collect',label:`监测 ${monitor.site} ${monitor.asin}`,run:signal=>{
        if(!monitors.markRunning(monitor.id,job.id,{runId})) throw bad('MONITOR_RUN_LOST','监测任务已取消或配置已删除。',409);
        return service.withSignal(signal,()=>service.collectAsin({asin:monitor.asin,site:monitor.site,keywords:monitor.keywords,refresh:true},signal));
      },cleanup:()=>{
        const finished=jobs.get(job.id);
        if(finished && terminalJob(finished.status)) monitors.finish(monitor.id,{jobId:job.id,runId,status:finished.status,error:finished.error,summary:finished.result??null});
      }});
      // submit() schedules a drain microtask; bind the private claim before it runs.
      if(!monitors.markQueued(monitor.id,job.id,{runId})) throw bad('MONITOR_RUN_LOST','无法绑定监测任务。',409);
      return job;
    } catch(error) {
      if(job) void jobs.cancel(job.id);
      monitors.finish(monitor.id,{runId,status:'failed',error,summary:{stage:'enqueue'}});
      throw error;
    }
  }
  async function cancelMonitor(monitor,{deleting=false}={}) {
    if(!['queued','running'].includes(monitor.lastStatus)) return;
    const active=monitors.runs(monitor.id).find(run=>['queued','running'].includes(run.status));
    if(!active) return;
    const queued=active.jobId?jobs.get(active.jobId):null;
    if(queued && !terminalJob(queued.status)) await jobs.cancel(active.jobId);
    // Deletion removes the config needed by finish(); finalize its history first.
    // Disabled monitors finish through queue cleanup so no future run is scheduled.
    if(deleting || !queued || terminalJob(queued.status)) {
      const finished=active.jobId?jobs.get(active.jobId):null;
      monitors.finish(monitor.id,{runId:active.id,...(active.jobId?{jobId:active.jobId}:{}),
        status:finished && terminalJob(finished.status)?finished.status:'cancelled',error:finished?.error,summary:finished?.result??null});
    }
  }

  async function describeReport(relative) {
    const directory=await safePath(config.reportDir,relative);
    const directoryStat=await stat(directory);if(!directoryStat.isDirectory()) return null;
    const metadataPath=await safePath(config.reportDir,path.join(relative,'data.json'));
    const metadataStat=await stat(metadataPath);if(!metadataStat.isFile()) return null;
    const id=reportId(relative);const stamp=`${metadataStat.mtimeMs}:${metadataStat.size}`;
    const cached=reportCache.get(id);if(cached?.stamp===stamp) return cached.value;
    let data={};
    if(metadataStat.size<=30*1024*1024) {try {data=JSON.parse(await readFile(metadataPath,'utf8'));} catch { /* Damaged metadata does not grant file access or execute anything. */ }}
    const files=[];
    for(const name of REPORT_FILES.keys()) {
      try {const file=await safePath(config.reportDir,path.join(relative,name));const info=await stat(file);if(info.isFile()) files.push({name,url:`/api/reports/${id}/${name}`,bytes:info.size});} catch(error) {if(error.statusCode!==404) throw error;}
    }
    const value={id,title:typeof data.title==='string'?data.title:path.basename(relative),site:data.site??null,query:data.query??null,generatedAt:data.generatedAt??metadataStat.mtime.toISOString(),demo:Boolean(data.demo),summary:{products:Array.isArray(data.products)?data.products.length:null,reviews:Array.isArray(data.reviews)?data.reviews.length:null,keywords:Array.isArray(data.keywords)?data.keywords.length:null},files};
    if(reportCache.size>=200) reportCache.delete(reportCache.keys().next().value);
    reportCache.set(id,{stamp,value});return value;
  }
  async function reports() {
    const result=[];const queue=[{relative:'',depth:0}];let visited=0;
    while(queue.length && visited<300) {
      const item=queue.shift();const directory=path.join(config.reportDir,item.relative);
      const children=await readdir(directory,{withFileTypes:true});
      for(const child of children) {
        if(!child.isDirectory() || child.isSymbolicLink() || child.name.startsWith('.')) continue;
        if(++visited>300) break;
        const relative=path.join(item.relative,child.name);
        try {const entry=await describeReport(relative);if(entry) {result.push(entry);continue;}} catch(error) {if(error.statusCode!==404) throw error;}
        if(item.depth<1) queue.push({relative,depth:item.depth+1});
      }
    }
    return result.sort((a,b)=>String(b.generatedAt).localeCompare(String(a.generatedAt)));
  }
  function toolJob(tool,args,extra={}) {
    if(!tool) throw bad('UNKNOWN_TOOL','未知研究工具。');
    let parsed;
    try {parsed=tool.schema.parse(args);} catch(error) {throw bad('INVALID_ARGUMENTS',error.issues?.map(item=>`${item.path.join('.')}: ${item.message}`).join('; ') || error.message);}
    return jobs.submit({tool:tool.name,label:extra.label??tool.name,run:signal=>service.withSignal(signal,()=>extra.run ? extra.run(parsed,signal) : callTool(tool,parsed)),cleanup:extra.cleanup});
  }
  async function demoJob() {
    return jobs.submit({tool:'demo',label:'合成演示（不会写入真实数据库）',run:async signal=>{
      const demoConfig={...config,offline:true,dataDir:path.join(config.dataDir,'demo'),importRoot:ROOT};
      await mkdir(demoConfig.dataDir,{recursive:true});
      const demo=new ResearchService(demoConfig);
      try {
        await demo.importData({filePath:path.join(ROOT,'examples','demo.json'),sourceLabel:'SYNTHETIC DEMO — NOT REAL MARKET DATA'});
        if(signal.aborted) throw bad('CANCELLED','演示已取消。');
        const result=await demo.withSignal(signal,()=>demo.research({query:'wireless mouse',site:'US',mode:'local',limit:20,includeKeywords:true}));
        if(result.directory) {
          const dataFile=path.join(result.directory,'data.json');
          const data=JSON.parse(await readFile(dataFile,'utf8'));
          data.demo=true;data.title='【合成演示】Amazon Research Open — 非真实市场数据';
          data.warnings=['SYNTHETIC DEMO — 所有商品、评论、关键词均为合成示例，不能用于真实商业判断。',...(data.warnings??[])];
          await writeReport(data,result.directory);
        }
        return {...result,demo:true,notice:'合成演示；数据库与真实研究数据隔离。'};
      } finally {demo.close();}
    }});
  }

  async function handle(req,res) {
    securityHeaders(res);
    try {
      if(closed) throw bad('SHUTTING_DOWN','服务正在停止。',503);
      const url=new URL(req.url,'http://localhost');
      const pathname=url.pathname;
      const method=req.method || 'GET';
      if(method==='GET' && pathname==='/api/health') return json(res,200,{status:'ok',version:VERSION});
      if(method==='GET' && pathname==='/api/session') {
        const session=auth.session(req);return json(res,200,{authenticated:Boolean(session),version:VERSION,...(session?{csrfToken:session.csrfToken}:{})});
      }
      if(!['GET','HEAD'].includes(method)) checkOrigin(req);
      if(method==='POST' && pathname==='/api/login') {
        const body=await bodyJson(req,4096);const loggedIn=await auth.login(body.password,req.socket.remoteAddress);
        res.setHeader('Set-Cookie',loggedIn.cookie);return json(res,200,{authenticated:true,csrfToken:loggedIn.session.csrfToken,version:VERSION});
      }
      if(pathname.startsWith('/api/')) {
        const session=auth.require(req);
        if(!['GET','HEAD'].includes(method)) auth.requireCsrf(req,session);
        if(method==='POST' && pathname==='/api/logout') {res.setHeader('Set-Cookie',auth.logout(session));return json(res,200,{authenticated:false});}
        if(method==='GET' && pathname==='/api/capabilities') return json(res,200,service.capabilities());
        const asinMatch=/^\/api\/asin\/([^/]+)(\/collect)?$/.exec(pathname);
        if(asinMatch && method==='GET' && !asinMatch[2]) {
          const asin=asinValue(asinMatch[1]);const site=normalizeSite((url.searchParams.get('site')??'US').trim());
          const days=url.searchParams.get('days')??'30';
          if(!['30','90','all'].includes(days)) throw bad('INVALID_DAYS','days 只能是 30、90 或 all。');
          return json(res,200,service.asinDashboard({asin,site,days:days==='all'?'all':Number(days),query:url.searchParams.get('query')??'',keyword:url.searchParams.get('keyword')??''}));
        }
        if(asinMatch && method==='POST' && asinMatch[2]) {
          const args=collectionInput(await bodyJson(req,16384),asinValue(asinMatch[1]));requireOnline();
          return json(res,202,{job:jobs.submit({tool:'asin_collect',label:`采集 ${args.site} ${args.asin}`,run:signal=>service.withSignal(signal,()=>service.collectAsin(args,signal))})});
        }
        if(method==='GET' && pathname==='/api/monitors') {
          const filters={};for(const key of ['asin','site']) if(url.searchParams.has(key)) filters[key]=url.searchParams.get(key);
          const status=scheduler.status();
          return json(res,200,{monitors:monitors.list(filters),scheduler:{...status,running:status.started&&!status.paused&&!status.offline}});
        }
        if(method==='POST' && pathname==='/api/monitors') return json(res,201,{monitor:monitors.create(await bodyJson(req,16384))});
        const monitorMatch=/^\/api\/monitors\/([^/]+)(?:\/(run|runs))?$/.exec(pathname);
        if(monitorMatch && ['GET','PATCH','DELETE','POST'].includes(method)) {
          const id=monitorMatch[1];const action=monitorMatch[2];
          if((!action && ['PATCH','DELETE'].includes(method)) || (action==='run' && method==='POST') || (action==='runs' && method==='GET')) {
            const existing=monitors.get(id);if(!existing) throw bad('MONITOR_NOT_FOUND','监测配置不存在。',404);
            if(method==='PATCH') {
              const patch=await bodyJson(req,16384);const monitor=monitors.update(id,patch);
              if(!monitor) throw bad('MONITOR_NOT_FOUND','监测配置不存在。',404);
              if(patch.enabled===false) await cancelMonitor(monitor);
              return json(res,200,{monitor:monitors.get(id)});
            }
            if(method==='DELETE') {await cancelMonitor(existing,{deleting:true});monitors.remove(id);return json(res,200,{deleted:true});}
            if(action==='runs') return json(res,200,{runs:monitors.runs(id)});
            exactFields(await bodyJson(req,4096),[]);requireOnline();
            const claimed=monitors.claim(id,{manual:true});
            if(!claimed) {
              if(!monitors.get(id)) throw bad('MONITOR_NOT_FOUND','监测配置不存在。',404);
              throw bad('MONITOR_BUSY','监测任务已在排队或运行中。',409);
            }
            return json(res,202,{job:enqueueMonitor(claimed)});
          }
        }
        if(method==='GET' && pathname==='/api/jobs') return json(res,200,{jobs:jobs.list(),persistent:false,note:'任务队列在内存中；服务重启会清空队列，数据与报告会保留。'});
        if(method==='POST' && pathname==='/api/jobs') {
          const body=await bodyJson(req);
          if(typeof body.tool!=='string' || !body.args || Array.isArray(body.args) || typeof body.args!=='object') throw bad('INVALID_ARGUMENTS','需要 tool 和 args 对象。');
          if(body.tool==='import_data' && Object.hasOwn(body.args,'filePath')) throw bad('PATH_IMPORT_DISABLED','网页仅允许上传文件或传入 JSON 内容，不能读取服务器路径。',403);
          return json(res,202,{job:toolJob(catalog.get(body.tool),body.args)});
        }
        const jobMatch=/^\/api\/jobs\/([a-f0-9-]{36})(\/cancel)?$/.exec(pathname);
        if(jobMatch && method==='GET' && !jobMatch[2]) {const job=jobs.get(jobMatch[1]);if(!job) throw bad('JOB_NOT_FOUND','任务不存在或已过期。',404);return json(res,200,{job});}
        if(jobMatch && method==='POST' && jobMatch[2]) return json(res,200,{job:await jobs.cancel(jobMatch[1])});
        if(method==='POST' && pathname==='/api/import') {
          const body=await bodyJson(req,MAX_IMPORT_BYTES*6+8192);
          if(typeof body.filename!=='string' || body.filename.length>300 || typeof body.content!=='string' || Buffer.byteLength(body.content)>MAX_IMPORT_BYTES || !body.content.length) throw bad('INVALID_IMPORT','请上传不超过 10 MiB 的 UTF-8 JSON、CSV 或 HTML 文件。');
          const extension=path.extname(body.filename).toLowerCase();
          if(!['.json','.csv','.html','.htm'].includes(extension)) throw bad('UNSUPPORTED_IMPORT','支持 .json、.csv、.html、.htm 文件。');
          const inputPath=path.join(config.importRoot,`web-${randomUUID()}${extension}`);
          await writeFile(inputPath,body.content,{encoding:'utf8',mode:0o600,flag:'wx'});
          const cleanup=()=>unlink(inputPath).catch(error=>{if(error.code!=='ENOENT') throw error;});
          try {
            const args={filePath:inputPath,sourceLabel:body.sourceLabel || `网页上传：${path.basename(body.filename).slice(0,180)}`};
            for(const key of ['kind','site','asin']) if(body[key]!==undefined && body[key]!=='') args[key]=body[key];
            return json(res,202,{job:toolJob(catalog.get('import_data'),args,{
              label:`导入 ${path.basename(body.filename).slice(0,100)}`,cleanup,
              run:async (parsed,signal)=>{
                const imported=await readImport(parsed,config);
                if(signal.aborted) throw signal.reason;
                // Temporary UUID paths are not observation identities. Re-uploading
                // the same undated file must retain its original import timestamp.
                const filename=path.basename(body.filename);
                for(const {record} of imported.records) {
                  record.source.inputFile=`web-upload:${filename}`;
                  if(record.metricSource) record.metricSource.inputFile=record.source.inputFile;
                }
                const {counts,rankEvidence}=service.storeImported(imported.records);
                return {status:'ok',counts,rankEvidence,inputFile:filename,warnings:imported.warnings};
              }
            })});
          } catch(error) {await cleanup();throw error;}
        }
        if(method==='POST' && pathname==='/api/demo') {await bodyJson(req,4096);return json(res,202,{job:await demoJob()});}
        if(method==='GET' && pathname==='/api/reports') return json(res,200,{reports:await reports()});
        const reportMatch=/^\/api\/reports\/([A-Za-z0-9_-]+)\/([a-z.]+)$/.exec(pathname);
        if(reportMatch && ['GET','HEAD'].includes(method)) {
          const relative=decodeReportId(reportMatch[1]);const name=reportMatch[2];
          if(!REPORT_FILES.has(name)) throw bad('REPORT_NOT_FOUND','报告文件不存在。',404);
          const target=await safePath(config.reportDir,path.join(relative,name));const info=await stat(target);
          if(!info.isFile()) throw bad('REPORT_NOT_FOUND','报告文件不存在。',404);
          res.setHeader('Content-Type',REPORT_FILES.get(name));res.setHeader('Content-Length',info.size);
          if(name==='dashboard.html') {
            res.removeHeader('X-Frame-Options');
            res.setHeader('Content-Security-Policy',"sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
          }
          if(url.searchParams.get('download')==='1' || name!=='dashboard.html') res.setHeader('Content-Disposition',`attachment; filename="${name}"`);
          if(method==='HEAD') return res.end();
          const stream=createReadStream(target);stream.on('error',error=>res.destroy(error));return stream.pipe(res);
        }
        throw bad('API_NOT_FOUND','接口不存在。',404);
      }
      if(!['GET','HEAD'].includes(method)) throw bad('METHOD_NOT_ALLOWED','不支持此请求方法。',405);
      let relative;
      if(pathname==='/' || pathname==='/index.html') relative='index.html';
      else if(pathname.startsWith('/assets/')) {try {relative=decodeURIComponent(pathname.slice(8));} catch {throw bad('NOT_FOUND','资源不存在。',404);}}
      else throw bad('NOT_FOUND','页面不存在。',404);
      if(!relative || relative.includes('\0') || relative.includes('\\') || relative.split('/').some(part=>part==='..' || part.startsWith('.')) || !Object.hasOwn(STATIC_TYPES,path.extname(relative))) throw bad('NOT_FOUND','资源不存在。',404);
      const root=await realpath(config.webRoot);const target=await safePath(root,relative);const info=await stat(target);
      if(!info.isFile()) throw bad('NOT_FOUND','资源不存在。',404);
      res.setHeader('Content-Type',STATIC_TYPES[path.extname(target)]);res.setHeader('Content-Length',info.size);
      if(method==='HEAD') return res.end();const stream=createReadStream(target);stream.on('error',error=>res.destroy(error));return stream.pipe(res);
    } catch(error) {
      if(res.headersSent) {res.destroy();return;}
      const status=error.statusCode || (error.code==='ENOENT'?404:error instanceof ResearchError?400:500);
      if(status>=500) options.logger?.error?.(`Web request failed: ${error.code || error.name}`);
      return json(res,status,{error:status>=500?{code:error.code||'INTERNAL_ERROR',message:'服务处理请求失败，请查看本机日志。'}:asError(error)});
    }
  }
  function close() {
    return closing??=(async()=>{
      closed=true;scheduler.stop();
      try {await scheduler.ticking;} catch(error) {options.logger?.error?.(`Monitor scheduler failed: ${error.code || error.name}`);}
      await service.client?.close?.();
      await jobs.close();service.close();auth.close();
    })();
  }
  scheduler.start();
  return {handle,close,config,service,jobs,monitors,scheduler,auth,initialPassword:opened.initialPassword,authFile:opened.filename,reports};
}

export async function startWebServer(options={}) {
  const app=await createWebApp(options);
  const server=http.createServer((req,res)=>{void app.handle(req,res);});
  server.requestTimeout=45_000;server.headersTimeout=15_000;server.keepAliveTimeout=5_000;server.maxHeadersCount=100;
  const host=options.host ?? app.config.host;const port=options.port ?? app.config.port;
  try {server.listen(port,host);await once(server,'listening');}
  catch(error) {await app.close();throw error;}
  const address=server.address();const actualPort=typeof address==='object'?address.port:port;
  const browserHost=['0.0.0.0','::'].includes(host)?'127.0.0.1':host;
  const url=`http://${browserHost.includes(':')?'['+browserHost+']':browserHost}:${actualPort}`;
  let stopping;
  const close=()=>stopping??=(async()=>{
    const stopped=new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    server.closeIdleConnections();
    await app.close();await stopped;
  })();
  return {server,app,url,host,port:actualPort,close};
}

export async function main(argv=process.argv.slice(2),env=process.env) {
  const input={...env};let init=false;
  const flags=new Map([['--host','AMAZON_RESEARCH_WEB_HOST'],['--port','AMAZON_RESEARCH_WEB_PORT'],['--data-dir','AMAZON_RESEARCH_DATA_DIR'],['--report-dir','AMAZON_RESEARCH_REPORT_DIR'],['--import-dir','AMAZON_RESEARCH_IMPORT_DIR']]);
  for(let index=0;index<argv.length;index++) {
    const arg=argv[index];
    if(arg==='--init') {init=true;continue;}
    if(arg==='--no-browser') continue;
    if(arg==='--help' || arg==='-h') {console.log('Amazon Research Open WebUI\n用法: node src/web-server.js [--host 0.0.0.0] [--port 8787] [--data-dir PATH] [--report-dir PATH] [--import-dir PATH] [--init]\n口令: AMAZON_RESEARCH_WEB_PASSWORD（至少12字符）；未设置时首次启动随机生成。');return {help:true};}
    const key=flags.get(arg);if(!key || !argv[index+1] || argv[index+1].startsWith('--')) throw bad('INVALID_OPTION',`未知参数或缺少参数值：${arg}`);
    input[key]=argv[++index];
  }
  const config=webSettings(input);
  const announce=initialPassword=>{
    if(initialPassword) console.log(`\n首次登录口令（仅显示一次，请保存）：${initialPassword}\n`);
    else console.log(input.AMAZON_RESEARCH_WEB_PASSWORD?'使用环境变量设置的登录口令。':'使用已保存的登录口令。忘记口令时设置 AMAZON_RESEARCH_WEB_PASSWORD 后重新启动。');
  };
  if(init) {
    const opened=await WebAuth.open(config.dataDir,{password:config.password,secureCookies:config.secureCookies});
    announce(opened.initialPassword);opened.auth.close();console.log(`登录配置已初始化：${opened.filename}`);return {initialized:true};
  }
  const running=await startWebServer({config,logger:console});
  console.log(`Amazon Research Open ${VERSION} WebUI\n本机访问：${running.url}\n网络访问：http://服务器IP:${running.port}\n监听地址：${running.host}:${running.port}`);
  announce(running.app.initialPassword);
  if(running.host==='0.0.0.0' || running.host==='::') console.log('已启用登录保护。公网部署请在 HTTPS 反向代理后使用。');
  let stopping=false;
  const stop=async()=>{if(stopping) return;stopping=true;console.log('\n正在停止 WebUI…');try {await running.close();} catch(error) {console.error(error.message);process.exitCode=1;}finally {process.off('SIGINT',stop);process.off('SIGTERM',stop);}};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  return running;
}

// Installed Linux releases launch through a managed `current` symlink.
// Compare canonical paths so this entry point still runs through that link,
// while imports from MCP tests or the Windows SEA loader remain side-effect free.
const invokedFile=process.argv[1] ? await realpath(path.resolve(process.argv[1])).catch(()=>null) : null;
if(invokedFile && pathToFileURL(invokedFile).href===import.meta.url) {
  main().catch(error=>{console.error(`${error.code || 'START_FAILED'}: ${error.message}`);process.exitCode=1;});
}
