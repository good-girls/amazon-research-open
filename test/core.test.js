import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { PublicClient, validatePublicUrl } from '../src/network.js';
import { normalizeRecords, readImport } from '../src/importer.js';
import { settings } from '../src/config.js';
import { extractSearchTerms } from '../src/keywords.js';
const time='2026-01-01T00:00:00.000Z';
const product=(extra={})=>({asin:'B000TEST01',site:'US',title:'SYNTHETIC wireless mouse',price:20,observedAt:time,source:{kind:'synthetic',observedAt:time},...extra});

test('observations deduplicate exact reimports, preserve chronological history and latest title',()=>{
  const s=new Store();
  try{
    assert.equal(s.addBatch([{kind:'product',record:product()},{kind:'product',record:product()}]).duplicates,1);
    s.addBatch([{kind:'product',record:product({title:'SYNTHETIC keyboard',price:18,observedAt:'2026-01-03T00:00:00Z'})},
      {kind:'product',record:product({price:19,observedAt:'2026-01-02T00:00:00Z'})}]);
    assert.equal(s.list('product',{limit:10})[0].price,18);
    assert.equal(s.list('product',{query:'wireless mouse',limit:10}).length,0);
    assert.deepEqual(s.list('product',{latest:false,limit:2}).map(p=>p.price),[19,18]);
    assert.equal(s.list('product',{query:"' OR 1=1 --",limit:10}).length,0);
  }finally{s.close();}
});
test('transaction rolls back all records on a malformed row',()=>{
  const s=new Store();try{assert.throws(()=>s.addBatch([{kind:'product',record:product()},{kind:'bad',record:{}}]));assert.deepEqual(s.stats().observations,{});}finally{s.close();}
});
test('cache expires without touching durable observations',()=>{
  const s=new Store();try{s.cacheSet('https://www.amazon.com/dp/B000TEST01',{body:'sample',fetchedAt:time},1000);assert.equal(s.cacheGet('https://www.amazon.com/dp/B000TEST01').body,'sample');assert.equal(s.cacheGet('https://www.amazon.com/dp/B000TEST01',Date.now()+2000),null);}finally{s.close();}
});
test('import whitelist, Chinese CSV aliases, zero metrics and ISO provenance',()=>{
  const rows=normalizeRecords({site:'UK',observedAt:time,sourceLabel:'SYNTHETIC',products:[{ASIN:'b000test01',标题:'测试鼠标',价格:'0',评论数:'0',评分:'4.5',cookie:'DO_NOT_KEEP',currency:'GBP'}]});
  assert.equal(rows[0].record.site,'GB');assert.equal(rows[0].record.price,0);assert.equal(rows[0].record.reviewCount,0);
  assert.equal(rows[0].record.source.kind,'import');assert.equal(rows[0].record.observedAt,time);assert.ok(!JSON.stringify(rows).includes('DO_NOT_KEEP'));
  assert.throws(()=>normalizeRecords({products:[{asin:'invalid'}]}),/ASIN/);
  assert.throws(()=>normalizeRecords({products:[{asin:'B000TEST01',price:'1,299.00'}]}),/dot decimal/);
  assert.throws(()=>normalizeRecords({products:[{asin:'B000TEST01',rating:6}]}),/rating/);
  assert.throws(()=>normalizeRecords({observedAt:'yesterday',products:[{asin:'B000TEST01'}]}),/timestamp/);
});
test('all import validation completes before any storage mutation',()=>{
  assert.throws(()=>normalizeRecords({products:[{asin:'B000TEST01'},{asin:'B000TEST02',reviewCount:'many'}]}),/numeric/);
});
test('CSV auto-detects keyword data; file path and symlink escapes fail closed',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'aro-import-'));const root=path.join(dir,'allowed');await mkdir(root);
  try{
    await writeFile(path.join(root,'keywords.csv'),'关键词,搜索量,CPC\nwireless mouse,0,0.5\n');
    const result=await readImport({filePath:'keywords.csv'}, {...settings(),importRoot:root});
    assert.equal(result.records[0].kind,'keyword');assert.equal(result.records[0].record.searchVolume,0);
    await writeFile(path.join(dir,'outside.json'),'{}');await symlink(path.join(dir,'outside.json'),path.join(root,'linked.json'));
    await assert.rejects(()=>readImport({filePath:'../outside.json'},{...settings(),importRoot:root}),e=>e.code==='PATH_NOT_ALLOWED');
    await assert.rejects(()=>readImport({filePath:'linked.json'},{...settings(),importRoot:root}),e=>e.code==='PATH_NOT_ALLOWED');
    await assert.rejects(()=>readImport({filePath:'keywords.csv',jsonText:'{}'},{...settings(),importRoot:root}),e=>e.code==='INVALID_IMPORT');
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('network URL allowlist rejects credentials, ports, non-HTTPS, spoofed suffixes and loopback',()=>{
  for(const url of ['http://www.amazon.com/s','https://www.amazon.com.evil.test/s','https://www.amazon.com@127.0.0.1/s','https://www.amazon.com:444/s','https://127.0.0.1/s','file:///etc/passwd'])assert.throws(()=>validatePublicUrl(url));
  assert.equal(validatePublicUrl('https://www.amazon.com/s?k=test').hostname,'www.amazon.com');
});
function mockClient(handler,extra={}){const store=new Store();const calls=[];const client=new PublicClient(store,{...settings(),minIntervalMs:0,...extra},async(url,options)=>{calls.push({url,options});return handler(url,options);});return{store,client,calls};}
test('robots disallow prevents endpoint request and a cache hit avoids refetch',async()=>{
  const ctx=mockClient(url=>new Response(url.endsWith('/robots.txt')?'User-agent: *\nDisallow: /private\n':'<html>public</html>',{headers:{'content-type':'text/html'}}));
  try{
    await assert.rejects(()=>ctx.client.get('https://www.amazon.com/private'),e=>e.code==='ROBOTS_DISALLOWED');
    assert.equal(ctx.calls.length,1);
    const first=await ctx.client.get('https://www.amazon.com/dp/B000TEST01');const second=await ctx.client.get('https://www.amazon.com/dp/B000TEST01');
    assert.equal(first.cached,false);assert.equal(second.cached,true);assert.equal(ctx.calls.length,2);
    assert.ok(!Object.keys(ctx.calls[1].options.headers).some(k=>/cookie|authorization/i.test(k)));
  }finally{ctx.store.close();}
});
test('offline does not issue even a robots request',async()=>{
  const ctx=mockClient(()=>{throw new Error('must not run');},{offline:true});try{await assert.rejects(()=>ctx.client.get('https://www.amazon.com/s'),e=>e.code==='OFFLINE');assert.equal(ctx.calls.length,0);}finally{ctx.store.close();}
});
test('redirects cannot leave the public host allowlist',async()=>{
  const ctx=mockClient(url=>url.endsWith('/robots.txt')?new Response('User-agent: *\nAllow: /'):new Response(null,{status:302,headers:{location:'http://127.0.0.1/private'}}));
  try{await assert.rejects(()=>ctx.client.get('https://www.amazon.com/s'),e=>e.code==='URL_NOT_ALLOWED');assert.equal(ctx.calls.length,2);}finally{ctx.store.close();}
});
test('429 stops without retry and robots failures stop collection',async()=>{
  const ctx=mockClient(url=>url.endsWith('/robots.txt')?new Response('User-agent: *\nAllow: /'):new Response('slow down',{status:429}));
  try{await assert.rejects(()=>ctx.client.get('https://www.amazon.com/s'),e=>e.code==='RATE_LIMITED');assert.equal(ctx.calls.length,2);}finally{ctx.store.close();}
  const failed=mockClient(()=>new Response('unavailable',{status:503}));
  try{await assert.rejects(()=>failed.client.get('https://www.amazon.com/s'),e=>e.code==='ROBOTS_UNAVAILABLE');assert.equal(failed.calls.length,1);}finally{failed.store.close();}
});
test('search-link candidates are observed phrases with no invented volume',()=>{
  const rows=extractSearchTerms('<a href="/s?k=wireless+mouse+silent">silent</a><a href="https://evil.test/s?k=wireless+mouse+trap">bad</a><a href="/s?k=shoes">unrelated</a>',{site:'US',seed:'wireless mouse',url:'https://www.amazon.com/s?k=wireless+mouse',observedAt:time});
  assert.equal(rows.length,1);assert.equal(rows[0].keyword,'wireless mouse silent');assert.equal(rows[0].searchVolume,null);assert.equal(rows[0].cpc,null);
});
