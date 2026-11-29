import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { normalizeRecords } from '../src/importer.js';
import { PublicClient } from '../src/network.js';
import { settings } from '../src/config.js';
import { ResearchService } from '../src/service.js';
import { analyzeHistory } from '../src/analysis.js';

test('one observation and missing monetary units do not establish comparable price changes',()=>{
  const snapshot={asin:'B000TEST01',site:'US',price:5,currency:'USD',rating:4,observedAt:'2026-01-01T00:00:00Z'};
  const single=analyzeHistory([snapshot]).products[0];
  assert.equal(single.changes.price,null);assert.equal(single.changes.rating,null);
  const unknown=analyzeHistory([{...snapshot,currency:null},{...snapshot,currency:null,price:6,observedAt:'2026-01-02T00:00:00Z'}]).products[0];
  assert.equal(unknown.changes.priceComparable,false);assert.equal(unknown.changes.price,null);
});

test('public keyword observations do not erase user-supplied volume, units or provenance',async()=>{
  const store=new Store();const service=new ResearchService({...settings(),offline:true},{store});
  try{
    store.addBatch(normalizeRecords({site:'US',observedAt:'2026-01-01T00:00:00Z',keywords:[{keyword:'synthetic mouse',searchVolume:100,cpc:0.5,cpcCurrency:'EUR',searchVolumePeriod:'2026-01'}]}));
    store.add('keyword',{site:'US',keyword:'synthetic mouse',origin:'observed_search_link',searchVolume:null,cpc:null,observedAt:'2026-01-02T00:00:00Z',source:{kind:'public_page',url:'https://www.amazon.com/s?k=synthetic+mouse',observedAt:'2026-01-02T00:00:00Z'}});
    const result=await service.keywordResearch({seed:'synthetic mouse',mode:'local'});
    assert.equal(result.keywords.length,1);assert.equal(result.keywords[0].searchVolume,100);assert.equal(result.keywords[0].cpcCurrency,'EUR');
    assert.equal(result.keywords[0].searchVolumePeriod,'2026-01');assert.equal(result.keywords[0].source.kind,'import');
    assert.equal(normalizeRecords({products:[{asin:'B000TEST01',price:5}]})[0].record.currency,null);
  }finally{service.close();}
});

test('future observation dates cannot silently dominate the latest evidence',()=>{
  assert.throws(()=>normalizeRecords({observedAt:'2099-01-01T00:00:00Z',products:[{asin:'B000TEST01'}]}),e=>e.code==='FUTURE_OBSERVATION');
});
test('CPC currency and search-volume window survive imports and unknown units stay unknown',()=>{
  const base={keyword:'SYNTHETIC mouse',cpc:1.5,searchVolume:100};
  const eur=normalizeRecords({site:'US',keywords:[{...base,currency:'EUR',searchVolumePeriod:'2026-01'}]})[0].record;
  const usd=normalizeRecords({site:'US',keywords:[{...base,cpcCurrency:'USD'}]})[0].record;
  assert.equal(eur.cpcCurrency,'EUR');assert.equal(usd.cpcCurrency,'USD');assert.equal(eur.searchVolumePeriod,'2026-01');
  assert.equal(normalizeRecords({keywords:[base]})[0].record.cpcCurrency,null);
  assert.throws(()=>normalizeRecords({keywords:[{...base,cpcCurrency:'money'}]}),/currency/);
});
test('identical undated reimports are not new history; first import time is retained',()=>{
  const store=new Store();const doc={products:[{asin:'B000TEST01',title:'SYNTHETIC undated',price:20}]};
  try{
    const first=normalizeRecords(doc,{importedAt:'2026-01-01T00:00:00.000Z'});
    const second=normalizeRecords(doc,{importedAt:'2026-01-02T00:00:00.000Z'});
    assert.equal(first[0].record.source.timeBasis,'import_time');
    assert.equal(store.addBatch(first).product,1);assert.equal(store.addBatch(second).product,0);
    assert.equal(store.list('product',{latest:false,limit:10}).length,1);
    assert.equal(store.list('product',{limit:10})[0].observedAt,'2026-01-01T00:00:00.000Z');
  }finally{store.close();}
});
test('oversized responses and unexpected robots redirects fail without unbounded reads or recursion',async()=>{
  const store=new Store();let calls=0;
  const client=new PublicClient(store,{...settings(),maxBytes:10,minIntervalMs:0},async url=>{
    calls++;return url.endsWith('/robots.txt')?new Response('User-agent: *\nAllow: /'):new Response('12345678901',{headers:{'content-length':'11'}});
  });
  try{await assert.rejects(()=>client.get('https://www.amazon.com/s'),e=>e.code==='RESPONSE_TOO_LARGE');assert.equal(calls,2);}finally{store.close();}
  const s=new Store();let redirects=0;
  const redirected=new PublicClient(s,{...settings(),minIntervalMs:0},async()=>{redirects++;return new Response(null,{status:302,headers:{location:'/sign-in'}});});
  try{await assert.rejects(()=>redirected.get('https://www.amazon.com/s'),e=>e.code==='ROBOTS_UNAVAILABLE');assert.equal(redirects,1);}finally{s.close();}
});
