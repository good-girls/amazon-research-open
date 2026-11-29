import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, readFile, readdir, writeFile, mkdir, symlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { WebAuth } from '../src/web-auth.js';
import { JobQueue } from '../src/web-jobs.js';
import { startWebServer, webSettings } from '../src/web-server.js';

const PASSWORD='LocalResearch-Password-2026';
async function fixture(t,options={}) {
  const root=await mkdtemp(path.join(os.tmpdir(),'amazon-web-'));
  const env={AMAZON_RESEARCH_DATA_DIR:path.join(root,'data'),AMAZON_RESEARCH_REPORT_DIR:path.join(root,'reports'),AMAZON_RESEARCH_IMPORT_DIR:path.join(root,'incoming'),AMAZON_RESEARCH_OFFLINE:'1'};
  const running=await startWebServer({env,password:PASSWORD,host:'127.0.0.1',port:0,...options});
  t.after(async()=>{await running.close();await rm(root,{recursive:true,force:true});});
  let cookie='';let csrf='';
  async function request(route,{method='GET',body,headers={},raw=false}={}) {
    const response=await fetch(running.url+route,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(csrf?{'X-CSRF-Token':csrf}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    if(raw) return response;
    const data=await response.json();return {response,data};
  }
  async function login() {
    const {response,data}=await request('/api/login',{method:'POST',body:{password:PASSWORD}});
    assert.equal(response.status,200);cookie=response.headers.get('set-cookie').split(';')[0];csrf=data.csrfToken;return data;
  }
  async function waitJob(id) {
    for(let count=0;count<200;count++) {
      const {data}=await request(`/api/jobs/${id}`);const job=data.job;
      if(['succeeded','failed','cancelled'].includes(job.status)) return job;
      await delay(10);
    }
    throw new Error('Job did not finish in test deadline');
  }
  return {root,env,running,request,login,waitJob,get cookie(){return cookie;},get csrf(){return csrf;}};
}

test('web auth generates one password, stores only salted hash, persists and explicitly resets',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'amazon-auth-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const first=await WebAuth.open(directory);
  assert.ok(first.initialPassword.length>=20);
  const saved=await readFile(first.filename,'utf8');
  assert.ok(!saved.includes(first.initialPassword));assert.match(saved,/scrypt/);
  const second=await WebAuth.open(directory);
  assert.equal(second.initialPassword,null);
  await second.auth.login(first.initialPassword,'one');
  const reset=await WebAuth.open(directory,{password:PASSWORD});
  assert.equal(reset.initialPassword,null);
  await assert.rejects(reset.auth.login(first.initialPassword,'two'),{code:'INVALID_PASSWORD'});
  await reset.auth.login(PASSWORD,'three');
  await assert.rejects(WebAuth.open(directory,{password:'short'}),{code:'WEAK_PASSWORD'});
  const reread=await WebAuth.open(directory);await reread.auth.login(PASSWORD,'four');
});

test('unauthenticated API is protected; login cookies, origin, CSRF, expiry and logout work',async t=>{
  const app=await fixture(t);
  assert.equal((await app.request('/api/health')).data.status,'ok');
  assert.equal((await app.request('/api/session')).data.authenticated,false);
  assert.equal((await app.request('/api/capabilities')).response.status,401);
  assert.equal((await app.request('/api/login',{method:'POST',body:{password:PASSWORD},headers:{Origin:'https://other.example'}})).response.status,403);
  const logged=await app.login();assert.ok(logged.csrfToken);
  const {data}=await app.request('/api/session');assert.equal(data.authenticated,true);
  const rejected=await app.request('/api/jobs',{method:'POST',body:{tool:'research_capabilities',args:{}},headers:{'X-CSRF-Token':'é'.repeat(32)}});
  assert.equal(rejected.response.status,403);
  const noCsrf=await app.request('/api/logout',{method:'POST',body:{},headers:{'X-CSRF-Token':''}});assert.equal(noCsrf.response.status,403);
  assert.equal((await app.request('/api/logout',{method:'POST',body:{}})).response.status,200);
  assert.equal((await app.request('/api/capabilities')).response.status,401);
  assert.equal((await app.request('/api/session')).data.authenticated,false);
});

test('login attempts are rate limited and body validation fails without leaking data',async t=>{
  const app=await fixture(t,{authOptions:{maxAttempts:2}});
  for(let i=0;i<2;i++) assert.equal((await app.request('/api/login',{method:'POST',body:{password:'wrong'}})).response.status,401);
  assert.equal((await app.request('/api/login',{method:'POST',body:{password:PASSWORD}})).response.status,429);
  const response=await fetch(app.running.url+'/api/login',{method:'POST',headers:{'Content-Type':'text/plain'},body:'not-json'});
  assert.equal(response.status,415);
});

test('authenticated upload, research job, report preview and downloads form a complete offline workflow',async t=>{
  const app=await fixture(t);await app.login();
  const input={products:[{asin:'B000WEB001',site:'US',title:'Wireless mouse <script>untrusted()</script>',brand:'Sample',price:22.5,currency:'USD',rating:4.2,reviewCount:10,bullets:['USB C wireless mouse','Quiet mouse for office']}],reviews:[{id:'web-review',asin:'B000WEB001',site:'US',rating:2,text:'Battery stopped working in a week.'}],keywords:[{keyword:'wireless mouse',site:'US',searchVolume:100,cpc:0.5,cpcCurrency:'USD',searchVolumePeriod:'user supplied sample period'}]};
  const upload=await app.request('/api/import',{method:'POST',body:{filename:'user-data.json',content:JSON.stringify(input),sourceLabel:'API test sample'}});
  assert.equal(upload.response.status,202);
  const imported=await app.waitJob(upload.data.job.id);assert.equal(imported.status,'succeeded');assert.equal(imported.result.counts.product,1);
  assert.deepEqual(await readdir(app.env.AMAZON_RESEARCH_IMPORT_DIR),[],'temporary uploaded files are deleted');
  const repeated=await app.request('/api/import',{method:'POST',body:{filename:'user-data.json',content:JSON.stringify(input),sourceLabel:'API test sample'}});
  const duplicate=await app.waitJob(repeated.data.job.id);assert.equal(duplicate.status,'succeeded');assert.equal(duplicate.result.counts.duplicates,3);
  const capabilities=(await app.request('/api/capabilities')).data;
  assert.equal(capabilities.storage.observations.product,1);assert.equal(capabilities.storage.observations.review,1);
  const research=await app.request('/api/jobs',{method:'POST',body:{tool:'research_report',args:{query:'wireless mouse',site:'US',mode:'local',limit:20}}});
  assert.equal(research.response.status,202);
  const finished=await app.waitJob(research.data.job.id);assert.equal(finished.status,'succeeded',JSON.stringify(finished.error));
  assert.equal(finished.result.summary.products,1);
  const listing=(await app.request('/api/jobs')).data.jobs;
  assert.ok(listing.find(job=>job.id===finished.id).hasResult);assert.ok(!Object.hasOwn(listing[0],'result'));
  const reports=(await app.request('/api/reports')).data.reports;assert.equal(reports.length,1);assert.equal(reports[0].summary.reviews,1);
  const htmlLink=reports[0].files.find(file=>file.name==='dashboard.html').url;
  const htmlResponse=await app.request(htmlLink,{raw:true});assert.equal(htmlResponse.status,200);
  assert.match(htmlResponse.headers.get('content-security-policy'),/sandbox allow-scripts/);
  assert.ok(!htmlResponse.headers.get('x-frame-options'));
  const html=await htmlResponse.text();assert.ok(!html.includes('<script>untrusted()</script>'));assert.match(html,/Wireless mouse/);
  const csvLink=reports[0].files.find(file=>file.name==='products.csv').url;
  const csvResponse=await app.request(csvLink,{raw:true});assert.match(csvResponse.headers.get('content-disposition'),/attachment/);assert.match(await csvResponse.text(),/B000WEB001/);
  const head=await app.request(csvLink,{method:'HEAD',raw:true});assert.equal(head.status,200);assert.equal(await head.text(),'');
});

test('web endpoints reject server path imports, traversal, unsupported files, and symlink report escape',async t=>{
  const app=await fixture(t);await app.login();
  const imported=await app.request('/api/jobs',{method:'POST',body:{tool:'import_data',args:{filePath:'/etc/passwd'}}});assert.equal(imported.response.status,403);
  assert.equal((await app.request('/api/import',{method:'POST',body:{filename:'script.exe',content:'MZ'}})).response.status,400);
  assert.equal((await app.request('/api/jobs',{method:'POST',body:{tool:'no_such_tool',args:{}}})).response.status,400);
  assert.equal((await app.request('/api/jobs',{method:'POST',body:{tool:'product_detail',args:{asin:'invalid'}}})).response.status,400);
  const traversal=Buffer.from('../data').toString('base64url');
  assert.equal((await app.request(`/api/reports/${traversal}/data.json`)).response.status,404);
  const outside=path.join(app.root,'private.json');await writeFile(outside,'{"private":true}');
  const directory=path.join(app.env.AMAZON_RESEARCH_REPORT_DIR,'linked');await mkdir(directory);
  await symlink(outside,path.join(directory,'data.json'));
  const id=Buffer.from('linked').toString('base64url');
  assert.equal((await app.request(`/api/reports/${id}/data.json`)).response.status,404);
  assert.equal((await app.request('/assets/%2e%2e%2fpackage.json',{raw:true})).status,404);
});

test('demo report is labeled synthetic and does not contaminate the main database',async t=>{
  const app=await fixture(t);await app.login();
  const submitted=await app.request('/api/demo',{method:'POST',body:{}});assert.equal(submitted.response.status,202);
  const job=await app.waitJob(submitted.data.job.id);assert.equal(job.status,'succeeded',JSON.stringify(job.error));assert.equal(job.result.demo,true);
  assert.equal((await app.request('/api/capabilities')).data.storage.observations.product??0,0);
  const reports=(await app.request('/api/reports')).data.reports;assert.equal(reports.length,1);assert.equal(reports[0].demo,true);assert.match(reports[0].title,/合成演示/);
  const response=await app.request(reports[0].files.find(file=>file.name==='data.json').url,{raw:true});assert.equal((await response.json()).demo,true);
});

test('job queue serializes work, cancels queued/running operations and cleans exactly once',async()=>{
  const queue=new JobQueue();let running=0,maxRunning=0,cleaned=0;
  let signalStarted;const started=new Promise(resolve=>signalStarted=resolve);
  const first=queue.submit({tool:'slow',run:signal=>new Promise((resolve,reject)=>{running++;maxRunning=Math.max(maxRunning,running);signalStarted();signal.addEventListener('abort',()=>{running--;reject(signal.reason);},{once:true});}),cleanup:()=>{cleaned++;}});
  await started;
  const second=queue.submit({tool:'pending',run:()=>{throw new Error('must not run');},cleanup:()=>{cleaned++;}});
  assert.equal((await queue.cancel(second.id)).status,'cancelled');
  await queue.cancel(first.id);await queue.close();
  assert.equal(queue.get(first.id).status,'cancelled');assert.equal(cleaned,2);assert.equal(maxRunning,1);
  assert.throws(()=>queue.submit({tool:'late',run:()=>null}),{code:'SHUTTING_DOWN'});
});

test('web defaults and options validate network port and use a dedicated upload directory',()=>{
  const settings=webSettings({AMAZON_RESEARCH_DATA_DIR:'/tmp/example-data'});
  assert.equal(settings.host,'0.0.0.0');assert.equal(settings.port,8787);assert.equal(settings.importRoot,path.resolve('/tmp/example-data/incoming'));
  assert.throws(()=>webSettings({PORT:'not-a-port'}),{code:'INVALID_PORT'});
  assert.throws(()=>webSettings({PORT:'70000'}),{code:'INVALID_PORT'});
});
