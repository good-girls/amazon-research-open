import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { startWebServer } from '../src/web-server.js';
import { ResearchService } from '../src/service.js';
import { settings } from '../src/config.js';

const PASSWORD='AsinIntegration-Password-2026';
const ASIN='B0WEBAS001';
const OTHER='B0WEBAS002';
const terminal=status=>['succeeded','failed','cancelled'].includes(status);
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};

async function fixture(t,{offline=true,paused=false,setup,queueOptions,monitorOptions}={}) {
  const root=await mkdtemp(path.join(os.tmpdir(),'amazon-asin-web-'));
  const env={AMAZON_RESEARCH_DATA_DIR:path.join(root,'data'),AMAZON_RESEARCH_REPORT_DIR:path.join(root,'reports'),AMAZON_RESEARCH_IMPORT_DIR:path.join(root,'incoming'),AMAZON_RESEARCH_OFFLINE:offline?'1':'0',AMAZON_RESEARCH_MONITORS_PAUSED:paused?'1':'0'};
  const timers={starts:0,stops:0,interval:null,callback:null};
  const schedulerOptions={setIntervalFn(callback,interval){timers.starts++;timers.callback=callback;timers.interval=interval;return {unref(){}};},clearIntervalFn(){timers.stops++;}};
  let running;let cookie='';let csrf='';
  async function open() {
    const service=new ResearchService(settings(env));
    setup?.(service);
    running=await startWebServer({env,service,password:PASSWORD,host:'127.0.0.1',port:0,queueOptions,monitorOptions,schedulerOptions});
  }
  await open();
  t.after(async()=>{await running.close();await rm(root,{recursive:true,force:true});});
  async function request(route,{method='GET',body,headers={}}={}) {
    const response=await fetch(running.url+route,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(csrf?{'X-CSRF-Token':csrf}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    return {response,data:await response.json()};
  }
  async function login() {
    const {response,data}=await request('/api/login',{method:'POST',body:{password:PASSWORD}});
    assert.equal(response.status,200);cookie=response.headers.get('set-cookie').split(';')[0];csrf=data.csrfToken;
  }
  async function waitJob(id) {
    for(let attempt=0;attempt<200;attempt++) {
      const job=running.app.jobs.get(id);
      if(job && terminal(job.status) && running.app.jobs.running!==id) return job;
      await delay(5);
    }
    throw new Error('Job did not finish within test deadline');
  }
  async function createMonitor(input={}) {
    const result=await request('/api/monitors',{method:'POST',body:{asin:ASIN,keywords:['synthetic coffee'],...input}});
    assert.equal(result.response.status,201,JSON.stringify(result.data));return result.data.monitor;
  }
  return {root,env,timers,request,login,waitJob,createMonitor,get running(){return running;},get app(){return running.app;},async restart(){await running.close();cookie='';csrf='';await open();}};
}

function holdCollector(service,started=deferred()) {
  let calls=0;
  service.collectAsin=async(args,signal)=>{
    calls++;started.resolve({args,signal});
    await new Promise((resolve,reject)=>{
      if(signal.aborted) return reject(signal.reason);
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    });
  };
  return {started,get calls(){return calls;}};
}

test('ASIN and monitor APIs require login and CSRF; monitor defaults and validation are explicit',async t=>{
  const app=await fixture(t);
  for(const route of [`/api/asin/${ASIN}`,'/api/monitors','/api/monitors/1/runs']) assert.equal((await app.request(route)).response.status,401);
  assert.equal((await app.request(`/api/asin/${ASIN}/collect`,{method:'POST',body:{}})).response.status,401);
  await app.login();
  for(const [route,method,body] of [['/api/monitors','POST',{asin:ASIN,keywords:['coffee']}],[`/api/asin/${ASIN}/collect`,'POST',{}],['/api/monitors/1','PATCH',{enabled:true}],['/api/monitors/1','DELETE',undefined],['/api/monitors/1/run','POST',{}]]) {
    assert.equal((await app.request(route,{method,body,headers:{'X-CSRF-Token':''}})).response.status,403);
  }
  const monitor=await app.createMonitor({asin:ASIN.toLowerCase(),site:'uk',keywords:[' coffee ','COFFEE']});
  assert.equal(monitor.asin,ASIN);assert.equal(monitor.site,'GB');assert.deepEqual(monitor.keywords,['coffee']);assert.equal(monitor.enabled,false);assert.equal(monitor.nextRunAt,null);
  assert.ok(!Object.hasOwn(monitor,'runId'));
  const listed=await app.request(`/api/monitors?asin=${ASIN.toLowerCase()}&site=uk`);
  assert.deepEqual(listed.data.monitors,[monitor]);assert.equal(listed.data.scheduler.running,false);assert.equal(listed.data.scheduler.offline,true);
  assert.equal(app.timers.starts,1);assert.equal(app.timers.interval,60000);
  for(const body of [{asin:ASIN,keywords:[]},{asin:ASIN,keywords:['x'],enabled:1},{asin:ASIN,keywords:['x'],intervalHours:0},{asin:ASIN,keywords:['x'],intervalHours:721},{asin:ASIN,keywords:['x'],extra:true},{asin:ASIN,keywords:Array(11).fill('x')}]) {
    assert.equal((await app.request('/api/monitors',{method:'POST',body})).response.status,400);
  }
  assert.equal((await app.request('/api/monitors/nope',{method:'PATCH',body:{enabled:true}})).response.status,400);
  assert.equal((await app.request('/api/monitors/999',{method:'DELETE'})).response.status,404);
  assert.equal((await app.request(`/api/monitors/${monitor.id}/run`,{method:'POST',body:{refresh:true}})).response.status,400);
  assert.equal((await app.request(`/api/monitors/${monitor.id}`,{method:'PATCH',body:{jobId:'invented'}})).response.status,400);
  const list=app.app.monitors.list;
  app.app.monitors.list=()=>{throw Object.assign(new Error('private database details'),{code:'ERR_SQLITE_ERROR'});};
  const failure=await app.request('/api/monitors');assert.equal(failure.response.status,500);assert.ok(!JSON.stringify(failure.data).includes('private database details'));
  app.app.monitors.list=list;
});

test('upload returns separate atomic rank evidence counts and persists dashboard reads across restart',async t=>{
  const app=await fixture(t);await app.login();
  const observedAt=new Date(Date.now()-86400000).toISOString();
  const input={products:[{asin:ASIN,site:'US',title:'Synthetic coffee grinder',price:19.5,currency:'USD',observedAt}],keywords:[{asin:ASIN,site:'US',keyword:'synthetic coffee',organicRank:7,searchVolume:120,cpc:0.45,cpcCurrency:'USD',searchVolumePeriod:'supplied period',observedAt},{asin:OTHER,site:'US',keyword:'other product',organicRank:2,observedAt}]};
  let stored=0;const storeImported=app.app.service.storeImported.bind(app.app.service);
  app.app.service.storeImported=records=>{stored++;assert.ok(records.every(({record})=>record.source.inputFile==='web-upload:sample.json'));return storeImported(records);};
  const upload={filename:'sample.json',content:JSON.stringify(input),sourceLabel:'Synthetic API fixture'};
  const submitted=await app.request('/api/import',{method:'POST',body:upload});assert.equal(submitted.response.status,202);
  const job=await app.waitJob(submitted.data.job.id);assert.equal(job.status,'succeeded',JSON.stringify(job.error));assert.equal(stored,1);
  assert.equal(job.result.counts.product,1);assert.equal(job.result.rankEvidence.imported,2);assert.equal(job.result.inputFile,'sample.json');
  assert.deepEqual(await readdir(app.env.AMAZON_RESEARCH_IMPORT_DIR),[]);
  const again=await app.request('/api/import',{method:'POST',body:upload});const duplicate=await app.waitJob(again.data.job.id);
  assert.equal(duplicate.result.counts.duplicates,3);assert.equal(duplicate.result.rankEvidence.duplicates,2);
  const route=`/api/asin/${ASIN.toLowerCase()}?site=us&days=all&query=synthetic&keyword=synthetic+coffee`;
  const read=(await app.request(route)).data;
  assert.equal(read.asin,ASIN);assert.equal(read.site,'US');assert.equal(read.product.title,'Synthetic coffee grinder');
  assert.equal(read.history.snapshots.length,1);assert.equal(read.keywords.rows.length,1);assert.equal(read.keywords.rows[0].organicRank,7);assert.equal(read.rankHistory.length,1);assert.equal(read.selectedKeyword,'synthetic coffee');
  assert.ok(Array.isArray(read.limitations));assert.ok(read.generatedAt);assert.ok(read.coverage);assert.ok(read.summary);
  await app.restart();await app.login();const persisted=(await app.request(route)).data;
  assert.deepEqual(persisted.keywords,read.keywords);assert.deepEqual(persisted.history,read.history);assert.deepEqual(persisted.rankHistory,read.rankHistory);
  assert.equal(app.app.jobs.list().length,0,'dashboard reads do not enqueue work');
});

test('web uploads normalize independent metric provenance before idempotent storage',async t=>{
  const app=await fixture(t);await app.login();
  const observedAt=new Date(Date.now()-86400000).toISOString();
  const upload={filename:'metrics.json',content:JSON.stringify({keywords:[{asin:ASIN,keyword:'supplied coffee',organicRank:5,searchVolume:80,metricSource:{label:'Separate supplied source',observedAt},observedAt}]})};
  const first=await app.request('/api/import',{method:'POST',body:upload});
  const saved=await app.waitJob(first.data.job.id);
  assert.equal(saved.status,'succeeded');assert.equal(saved.result.rankEvidence.imported,1);
  const again=await app.request('/api/import',{method:'POST',body:upload});
  const duplicate=await app.waitJob(again.data.job.id);
  assert.equal(duplicate.result.counts.duplicates,1);assert.equal(duplicate.result.rankEvidence.duplicates,1);
  const dashboard=(await app.request(`/api/asin/${ASIN}?days=all`)).data;
  const row=dashboard.keywords.rows[0];
  assert.equal(row.source.inputFile,'web-upload:metrics.json');assert.equal(row.metricSource.inputFile,'web-upload:metrics.json');
  assert.equal(row.metricSource.observedAt,observedAt);assert.deepEqual(await readdir(app.env.AMAZON_RESEARCH_IMPORT_DIR),[]);
});

test('failed rank import rolls back uploaded observations and removes the temporary file',async t=>{
  const app=await fixture(t);await app.login();
  app.app.service.rankEvidence.recordImport=()=>{throw new Error('synthetic rank failure');};
  const submitted=await app.request('/api/import',{method:'POST',body:{filename:'rollback.json',content:JSON.stringify({products:[{asin:ASIN,site:'US',title:'Rolled back product'}]})}});
  const job=await app.waitJob(submitted.data.job.id);assert.equal(job.status,'failed');
  assert.equal(app.app.service.store.list('product',{asin:ASIN,site:'US'}).length,0);assert.deepEqual(await readdir(app.env.AMAZON_RESEARCH_IMPORT_DIR),[]);
});

test('collection validates exact fields, Unicode keyword length and refresh; offline creates no job or run',async t=>{
  const calls=[];let scoped=0;
  const app=await fixture(t,{setup(service){service.collectAsin=async(args,signal)=>{calls.push({args,signal});return {status:'ok'};};service.withSignal=(signal,run)=>{scoped++;return run();};}});await app.login();
  for(const body of [{extra:1},{asin:OTHER},{site:3},{keywords:'coffee'},{keywords:[3]},{keywords:[' ']},{keywords:['a'.repeat(101)]},{keywords:Array(11).fill('a')},{refresh:'true'},{refresh:null}]) {
    assert.equal((await app.request(`/api/asin/${ASIN}/collect`,{method:'POST',body})).response.status,400,JSON.stringify(body));
  }
  for(const route of ['/api/asin/invalid',`/api/asin/${ASIN}?site=UNKNOWN`,`/api/asin/${ASIN}?days=31`,`/api/asin/${ASIN}?days=3650`,`/api/asin/${ASIN}?query=${'x'.repeat(201)}`]) assert.equal((await app.request(route)).response.status,400);
  assert.equal((await app.request(`/api/asin/${ASIN}/collect`,{method:'POST',body:{}})).response.status,409);
  const monitor=await app.createMonitor();assert.equal((await app.request(`/api/monitors/${monitor.id}/run`,{method:'POST',body:{}})).response.status,409);
  assert.equal(app.app.jobs.list().length,0);assert.deepEqual(app.app.monitors.runs(monitor.id),[]);assert.equal(calls.length,0);
  app.app.service.config.offline=false;
  const unicode='𠮷'.repeat(100);
  const submitted=await app.request(`/api/asin/${ASIN.toLowerCase()}/collect`,{method:'POST',body:{site:' uk ',keywords:[` ${unicode} `],refresh:false}});
  assert.equal(submitted.response.status,202);assert.equal((await app.waitJob(submitted.data.job.id)).status,'succeeded');
  assert.deepEqual(calls[0].args,{asin:ASIN,site:'GB',keywords:[unicode],refresh:false});assert.ok(calls[0].signal instanceof AbortSignal);assert.equal(scoped,1);
  const productOnly=await app.request(`/api/asin/${ASIN}/collect`,{method:'POST',body:{}});assert.equal(productOnly.response.status,202);await app.waitJob(productOnly.data.job.id);
  assert.deepEqual(calls[1].args,{asin:ASIN,site:'US',keywords:[],refresh:true});
});

test('queued monitor jobs bind synchronously, reject overlapping runs and finish when disabled or deleted',async t=>{
  const app=await fixture(t,{offline:false});await app.login();
  let collections=0;app.app.service.collectAsin=async()=>{collections++;return {status:'ok'};};
  const began=deferred();const blocker=app.app.jobs.submit({tool:'blocker',run:signal=>new Promise((resolve,reject)=>{began.resolve();signal.addEventListener('abort',()=>reject(signal.reason),{once:true});})});
  await began.promise;
  const monitor=await app.createMonitor({enabled:true});
  const submitted=await app.request(`/api/monitors/${monitor.id}/run`,{method:'POST',body:{}});assert.equal(submitted.response.status,202);
  const run=app.app.monitors.runs(monitor.id)[0];assert.equal(run.status,'queued');assert.equal(run.jobId,submitted.data.job.id);
  assert.equal((await app.request(`/api/monitors/${monitor.id}/run`,{method:'POST',body:{}})).response.status,409);
  const disabled=await app.request(`/api/monitors/${monitor.id}`,{method:'PATCH',body:{enabled:false}});
  assert.equal(disabled.response.status,200);assert.equal(disabled.data.monitor.enabled,false);assert.equal(disabled.data.monitor.nextRunAt,null);assert.equal(disabled.data.monitor.lastStatus,'cancelled');
  assert.equal(app.app.jobs.get(submitted.data.job.id).status,'cancelled');assert.equal(app.app.monitors.runs(monitor.id)[0].status,'cancelled');
  const second=await app.createMonitor({asin:OTHER,enabled:true});
  const deleting=await app.request(`/api/monitors/${second.id}/run`,{method:'POST',body:{}});
  assert.equal((await app.request(`/api/monitors/${second.id}`,{method:'DELETE'})).response.status,200);
  assert.equal(app.app.monitors.get(second.id),null);assert.equal(app.app.jobs.get(deleting.data.job.id).status,'cancelled');assert.equal(app.app.monitors.runs(second.id)[0].status,'cancelled');
  assert.equal(collections,0);await app.app.jobs.cancel(blocker.id);await app.waitJob(blocker.id);
  assert.equal((await app.request(`/api/monitors/${second.id}/runs`)).response.status,404);
});

test('running monitor cancellation finalizes history through job cleanup and deletion leaves no active run',async t=>{
  let collector;
  const app=await fixture(t,{offline:false,setup(service){collector=holdCollector(service);}});await app.login();
  const monitor=await app.createMonitor({enabled:true});
  const submitted=await app.request(`/api/monitors/${monitor.id}/run`,{method:'POST',body:{}});await collector.started.promise;
  assert.equal(app.app.monitors.get(monitor.id).lastStatus,'running');
  await app.request(`/api/jobs/${submitted.data.job.id}/cancel`,{method:'POST',body:{}});
  assert.equal((await app.waitJob(submitted.data.job.id)).status,'cancelled');assert.equal(app.app.monitors.runs(monitor.id)[0].status,'cancelled');
  collector=holdCollector(app.app.service);
  const again=await app.request(`/api/monitors/${monitor.id}/run`,{method:'POST',body:{}});await collector.started.promise;
  await app.request(`/api/monitors/${monitor.id}`,{method:'DELETE'});
  assert.equal(app.app.monitors.get(monitor.id),null);assert.ok(app.app.monitors.runs(monitor.id).every(run=>run.status==='cancelled'));
  assert.equal((await app.waitJob(again.data.job.id)).status,'cancelled');
  collector=holdCollector(app.app.service);
  const shutdownMonitor=await app.createMonitor({enabled:true});
  const shutdownRun=await app.request(`/api/monitors/${shutdownMonitor.id}/run`,{method:'POST',body:{}});await collector.started.promise;
  await app.running.close();
  assert.equal(app.app.jobs.get(shutdownRun.data.job.id).status,'cancelled');
  await app.restart();
  assert.equal(app.app.monitors.get(shutdownMonitor.id).lastStatus,'cancelled');assert.equal(app.app.monitors.runs(shutdownMonitor.id)[0].status,'cancelled');
});

test('scheduler uses the shared queue, completes fast runs, honors pause/offline and schedules from finish',async t=>{
  let now=Date.now();const calls=[];
  const app=await fixture(t,{offline:false,monitorOptions:{now:()=>now},setup(service){service.collectAsin=async(args,signal)=>{calls.push({args,signal});return {status:'ok',keywordsChecked:1};};}});await app.login();
  const monitor=await app.createMonitor({enabled:true,intervalHours:2});
  assert.equal((await app.request('/api/monitors')).data.scheduler.running,true);
  const tick=await app.app.scheduler.tick();assert.equal(tick.enqueued,1);assert.equal(tick.failed,0);
  const job=app.app.jobs.list()[0];assert.equal((await app.waitJob(job.id)).status,'succeeded');
  const completed=app.app.monitors.get(monitor.id);assert.equal(completed.lastStatus,'succeeded');assert.equal(completed.nextRunAt,new Date(now+2*3600000).toISOString());
  const history=(await app.request(`/api/monitors/${monitor.id}/runs`)).data.runs;assert.equal(history[0].jobId,job.id);assert.equal(history[0].summary.keywordsChecked,1);
  assert.deepEqual(calls[0].args,{asin:ASIN,site:'US',keywords:['synthetic coffee'],refresh:true});assert.ok(calls[0].signal instanceof AbortSignal);
  assert.equal((await app.app.scheduler.tick()).enqueued,0);
  now+=2*3600000;app.app.config.monitorsPaused=true;
  assert.equal((await app.app.scheduler.tick()).reason,'paused');assert.equal((await app.request('/api/monitors')).data.scheduler.running,false);
  app.app.config.monitorsPaused=false;app.app.service.config.offline=true;
  assert.equal((await app.app.scheduler.tick()).reason,'offline');assert.equal(calls.length,1);
  app.app.service.config.offline=false;assert.equal((await app.app.scheduler.tick()).enqueued,1);await app.waitJob(app.app.jobs.list()[0].id);assert.equal(calls.length,2);
  await app.running.close();assert.equal(app.timers.stops,1);assert.equal(app.app.scheduler.status().started,false);assert.equal((await app.app.scheduler.tick()).reason,'stopped');
});

test('enqueue failure releases the private monitor claim and permits a later manual retry',async t=>{
  const app=await fixture(t,{offline:false,queueOptions:{maxQueued:0},setup(service){service.collectAsin=async()=>({status:'ok'});}});await app.login();
  const monitor=await app.createMonitor();
  const failed=await app.request(`/api/monitors/${monitor.id}/run`,{method:'POST',body:{}});assert.equal(failed.response.status,429);
  assert.equal(app.app.monitors.get(monitor.id).lastStatus,'failed');const run=app.app.monitors.runs(monitor.id)[0];assert.equal(run.status,'failed');assert.equal(run.jobId,null);assert.equal(run.summary.stage,'enqueue');
  app.app.jobs.maxQueued=1;
  const retried=await app.request(`/api/monitors/${monitor.id}/run`,{method:'POST',body:{}});assert.equal(retried.response.status,202);assert.equal((await app.waitJob(retried.data.job.id)).status,'succeeded');
});

test('boot recovers interrupted runs once and shutdown waits for an in-flight scheduler tick before closing storage',async t=>{
  const app=await fixture(t,{offline:false,paused:true});await app.login();
  const monitor=await app.createMonitor({enabled:true});
  const claim=app.app.monitors.claim(monitor.id,{manual:true});assert.ok(claim.runId);
  await app.restart();await app.login();
  assert.equal(app.app.monitors.get(monitor.id).lastStatus,'interrupted');assert.equal(app.app.monitors.runs(monitor.id).length,1);assert.equal(app.app.monitors.runs(monitor.id)[0].status,'interrupted');
  await app.request('/api/monitors');await app.request('/api/monitors');assert.equal(app.app.monitors.runs(monitor.id).length,1);
  const gate=deferred();const began=deferred();const order=[];
  app.app.scheduler._tick=async()=>{began.resolve();await gate.promise;assert.ok(app.app.monitors.get(monitor.id));order.push('tick');};
  app.app.scheduler.tick();await began.promise;
  const clientClose=app.app.service.client.close.bind(app.app.service.client);app.app.service.client.close=()=>{order.push('client');return clientClose();};
  const serviceClose=app.app.service.close.bind(app.app.service);app.app.service.close=()=>{order.push('service');return serviceClose();};
  const closing=app.running.close();await Promise.resolve();assert.deepEqual(order,[]);assert.equal(app.app.scheduler.status().started,false);
  gate.resolve();await closing;assert.equal(order[0],'tick');assert.ok(order.indexOf('service')>order.indexOf('client'));assert.equal(app.timers.starts,2);assert.equal(app.timers.stops,2);
});
