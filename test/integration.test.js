import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT, settings } from '../src/config.js';
import { ResearchService } from '../src/service.js';
import { Store } from '../src/store.js';
import { parseArguments } from '../src/cli.js';
const time='2026-01-01T00:00:00Z';
const evidence={site:'US',sourceLabel:'SYNTHETIC INTEGRATION TEST',observedAt:time,
  products:[{asin:'B000TEST01',title:'SYNTHETIC wireless mouse test',brand:'Demo',price:20,currency:'USD',rating:4,reviewCount:10,bullets:['Wireless mouse for tests only']}],
  reviews:[{asin:'B000TEST01',id:'synthetic-review-1',rating:2,text:'SYNTHETIC: the battery stopped working.'}],
  keywords:[{keyword:'wireless mouse',searchVolume:null,cpc:null}]};

test('CLI maps friendly flags and does not coerce identifiers into numbers',()=>{
  const r=parseArguments(['detail','0000000001','--site','US','--refresh','--limit','10']);
  assert.equal(r.options.asin,'0000000001');assert.equal(r.options.refresh,true);assert.equal(r.options.limit,10);
  assert.equal(parseArguments(['research','wireless mouse','--no-keywords']).options.includeKeywords,false);
  assert.throws(()=>parseArguments(['search','wireless','mouse']),/Quote/);
});
test('service import, local research, history and report files form a coherent offline flow',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'aro-service-'));
  const service=new ResearchService({...settings(),offline:true,dataDir:path.join(dir,'db'),reportDir:path.join(dir,'reports'),importRoot:dir});
  try{
    const imported=await service.importData({jsonText:JSON.stringify(evidence)});assert.equal(imported.counts.product,1);
    await service.importData({jsonText:JSON.stringify({...evidence,observedAt:'2026-01-02T00:00:00Z',products:[{...evidence.products[0],price:18}],reviews:[],keywords:[]})});
    assert.equal(service.history({asin:'B000TEST01'}).snapshots.length,2);
    const detail=await service.productDetail({asin:'B000TEST01',mode:'local'});assert.equal(detail.product.price,18);
    const result=await service.research({asin:'B000TEST01',query:'wireless mouse',mode:'local'});
    assert.equal(result.summary.products,1);assert.equal(result.summary.reviews,1);assert.ok(result.summary.keywords>=1);
    assert.equal(result.files.length,5);
    for(const file of result.files){assert.ok(path.isAbsolute(file));assert.ok(file.startsWith(dir));assert.ok((await readFile(file)).length>20);}
    const json=JSON.parse(await readFile(path.join(result.directory,'data.json'),'utf8'));
    assert.equal(json.products[0].source.kind,'import');assert.ok(JSON.stringify(json).includes('SYNTHETIC'));
    assert.equal(json.listingAudits[0].completeness.checkedFieldCount,6);assert.equal(json.history.products[0].changes.price,-2);
    const markdown=await readFile(path.join(result.directory,'report.md'),'utf8');assert.match(markdown,/6\/6 checked fields complete/);assert.match(markdown,/price change -2 USD/);assert.ok(!markdown.includes('0/0 checked fields'));
    const noNodeFallback=await service.categoryReport({nodeId:'12345',mode:'local'});assert.equal(noNodeFallback.products.length,0);
  }finally{service.close();await rm(dir,{recursive:true,force:true});}
});
test('failed public requests return explicit stale fallback and unavailable never creates a fake product',async()=>{
  const store=new Store();
  const client={get:async()=>{const e=new Error('Synthetic denial');e.code='ACCESS_DENIED';throw e;}};
  const service=new ResearchService({...settings(),offline:false},{store,client});
  try{
    const empty=await service.productDetail({asin:'B000TEST01',mode:'live'});assert.equal(empty.status,'unavailable');assert.equal(empty.product,null);
    await service.importData({jsonText:JSON.stringify(evidence)});
    const fallback=await service.productDetail({asin:'B000TEST01',mode:'live'});assert.equal(fallback.status,'partial');assert.equal(fallback.from,'local_fallback');assert.equal(fallback.error.code,'ACCESS_DENIED');
  }finally{service.close();}
});
test('research selects target and competitor review evidence before applying the site-wide cap',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'aro-review-scope-'));
  const service=new ResearchService({...settings(),offline:true,dataDir:path.join(dir,'db'),reportDir:path.join(dir,'reports'),importRoot:dir});
  try{
    await service.importData({jsonText:JSON.stringify({...evidence,products:[...evidence.products,{...evidence.products[0],asin:'B000TEST02'}],reviews:[...evidence.reviews,{...evidence.reviews[0],asin:'B000TEST02'}]})});
    const unrelated=Array.from({length:1001},(_,i)=>({asin:'B000OTHER1',id:`synthetic-unrelated-${i}`,rating:4,text:'SYNTHETIC unrelated review.'}));
    await service.importData({jsonText:JSON.stringify({site:'US',observedAt:'2026-01-02T00:00:00Z',reviews:unrelated})});
    const result=await service.research({asin:'B000TEST01',query:'wireless mouse',mode:'local',includeKeywords:false});
    assert.equal(result.summary.reviews,2);
    const data=JSON.parse(await readFile(path.join(result.directory,'data.json'),'utf8'));
    assert.deepEqual(data.reviewSample.byAsin,{B000TEST01:1,B000TEST02:1});
    assert.equal(data.reviewSample.limit,5000);
  }finally{service.close();await rm(dir,{recursive:true,force:true});}
});
test('official MCP client initializes, lists tools, imports, researches, validates errors and closes',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'aro-mcp-'));
  const transport=new StdioClientTransport({command:process.execPath,args:[path.join(ROOT,'src/server.js')],
    env:{...process.env,AMAZON_RESEARCH_OFFLINE:'1',AMAZON_RESEARCH_DATA_DIR:path.join(dir,'db'),AMAZON_RESEARCH_REPORT_DIR:path.join(dir,'reports'),AMAZON_RESEARCH_IMPORT_DIR:dir},stderr:'pipe'});
  const client=new Client({name:'aro-integration-test',version:'1.0.0'});
  let stderr='';transport.stderr?.on('data',chunk=>{stderr+=chunk.toString();});
  try{
    await client.connect(transport);
    const list=await client.listTools();assert.equal(list.tools.length,11);assert.ok(list.tools.some(t=>t.name==='research_report'));
    const capabilities=await client.callTool({name:'research_capabilities',arguments:{}});assert.equal(capabilities.structuredContent.apiKeyRequired,false);
    const imported=await client.callTool({name:'import_data',arguments:{jsonText:JSON.stringify(evidence)}});assert.equal(imported.isError,undefined);assert.equal(imported.structuredContent.counts.product,1);
    const report=await client.callTool({name:'research_report',arguments:{query:'wireless mouse',mode:'local'}});
    assert.ok(!report.isError,JSON.stringify(report));assert.equal(report.structuredContent.summary.products,1);assert.equal(report.structuredContent.files.length,5);
    const bad=await client.callTool({name:'product_detail',arguments:{asin:'B000TEST99',mode:'local'}});assert.equal(bad.structuredContent.product,null);
    const profit=await client.callTool({name:'profitability',arguments:{salePrice:30,unitCost:6,shippingCost:2,fulfillmentFee:5,referralRate:0.15,adCost:3,returnReserve:1,currency:'USD'}});assert.ok(!profit.isError,JSON.stringify(profit));
    assert.ok(!stderr.includes('SyntaxError'));
  }finally{await client.close();await rm(dir,{recursive:true,force:true});}
});

test('stdio server exits cleanly on stdin EOF without a client kill',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'aro-eof-'));
  const child=spawn(process.execPath,[path.join(ROOT,'src/server.js')],{env:{...process.env,AMAZON_RESEARCH_OFFLINE:'1',AMAZON_RESEARCH_DATA_DIR:path.join(dir,'db')},stdio:['pipe','ignore','pipe']});
  child.stderr.resume();
  try{
    const exited=once(child,'exit',{signal:AbortSignal.timeout(4000)});child.stdin.end();
    const [code,signal]=await exited;assert.equal(code,0);assert.equal(signal,null);
  }finally{
    if(child.exitCode===null && child.signalCode===null){const stopped=once(child,'exit');child.kill();await stopped;}
    await rm(dir,{recursive:true,force:true});
  }
});
