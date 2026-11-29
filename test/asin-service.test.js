import test from 'node:test';
import assert from 'node:assert/strict';
import { ResearchService } from '../src/service.js';
import { Store } from '../src/store.js';
import { settings } from '../src/config.js';
import { normalizeRecords } from '../src/importer.js';

const ASIN='B0SERV0001';
const ago=days=>new Date(Date.now()-days*86400000).toISOString();
function service(t,client={close(){}}) {
  const instance=new ResearchService(settings({}),{store:new Store(),client});
  t.after(()=>instance.close());
  return instance;
}

test('ASIN dashboard summaries follow the selected window and query beyond the row limit',t=>{
  const app=service(t);
  const recent=ago(1);const old=ago(100);
  app.storeImported(normalizeRecords({products:[
    {asin:ASIN,title:'Old synthetic listing',observedAt:old},
    {asin:ASIN,title:'Recent synthetic listing',observedAt:recent}
  ],keywords:[
    {asin:ASIN,keyword:'old-only evidence',organicRank:1,observedAt:old},
    ...Array.from({length:502},(_,index)=>({asin:ASIN,keyword:`batch ${String(index).padStart(3,'0')}`,organicRank:index+1,sponsoredRank:2,observedAt:recent}))
  ]}));
  const page=app.asinDashboard({asin:ASIN,days:30});
  assert.equal(page.history.snapshots.length,1);
  assert.equal(page.history.snapshots[0].title,'Recent synthetic listing');
  assert.equal(page.keywords.rows.length,500);
  assert.equal(page.keywords.total,502);
  assert.equal(page.summary.keywordCount,502);
  assert.equal(page.summary.organicKeywords,502);
  assert.equal(page.summary.sponsoredKeywords,502);
  assert.equal(page.summary.rankSnapshots,502,'imported rank observations count as observations');
  assert.equal(page.summary.productSnapshots,1);
  assert.equal(page.summary.firstObservedAt,recent);
  assert.equal(page.summary.lastObservedAt,recent);
  assert.equal(page.coverage.counts.keywords,503,'all-time coverage is separately labelled');
  assert.equal(page.coverage.days,'all');
  const filtered=app.asinDashboard({asin:ASIN,days:30,query:'batch 501'});
  assert.equal(filtered.summary.keywordCount,1);
  assert.equal(filtered.summary.organicKeywords,1);
  assert.equal(filtered.summary.rankSnapshots,1);
  const empty=app.asinDashboard({asin:ASIN,days:30,query:'no match'});
  assert.equal(empty.summary.keywordCount,0);
  assert.equal(empty.summary.firstObservedAt,null);
  const all=app.asinDashboard({asin:ASIN,days:'all'});
  assert.equal(all.history.snapshots.length,2);
  assert.equal(all.summary.keywordCount,503);
  assert.equal(all.summary.firstObservedAt,old);
});

test('ASIN query, selected keyword and collection lengths use Unicode code points throughout',async t=>{
  const calls=[];
  const app=service(t,{close(){},async get(url){calls.push(url);return {
    body:`<div data-component-type="s-search-result" data-asin="${ASIN}"><h2>Synthetic listing</h2></div>`,
    contentType:'text/html',url,fetchedAt:ago(1)
  };}});
  const keyword='𠮷'.repeat(100);
  const longKeyword='𠮷'.repeat(300);
  app.storeImported(normalizeRecords({keywords:[{asin:ASIN,keyword:longKeyword,organicRank:3,observedAt:ago(1)}]}));
  const dashboard=app.asinDashboard({asin:ASIN,days:'all',query:'𠮷'.repeat(200),keyword:longKeyword});
  assert.equal(dashboard.keywords.total,1);
  assert.equal(dashboard.rankHistory.length,1);
  assert.throws(()=>app.asinDashboard({asin:ASIN,query:'𠮷'.repeat(201)}),{code:'INVALID_QUERY'});
  assert.throws(()=>app.asinDashboard({asin:ASIN,keyword:'𠮷'.repeat(301)}),{code:'INVALID_QUERY'});
  app.productDetail=async()=>({status:'ok'});
  const result=await app.collectAsin({asin:ASIN,keywords:[keyword,' Coffee ','coffee']});
  assert.equal(result.keywordsRequested,2,'trimmed, case-insensitive keywords deduplicate');
  assert.equal(result.keywordsChecked,2);
  assert.equal(calls.length,2);
  await assert.rejects(()=>app.collectAsin({asin:ASIN,keywords:['𠮷'.repeat(101)]}),{code:'INVALID_KEYWORDS'});
});

test('reimporting undated independent metrics is idempotent without changing their first observation time',t=>{
  const app=service(t);
  const input={keywords:[{asin:ASIN,keyword:'synthetic coffee',organicRank:4,searchVolume:10,metricSource:{label:'Supplied metrics'}}]};
  const first=app.storeImported(normalizeRecords(input,{importedAt:ago(2),inputFile:'sample.json'}));
  const second=app.storeImported(normalizeRecords(input,{importedAt:ago(1),inputFile:'sample.json'}));
  assert.equal(first.counts.keyword,1);
  assert.equal(second.counts.keyword,0);
  assert.equal(second.counts.duplicates,1);
  assert.equal(second.rankEvidence.duplicates,1);
  const [stored]=app.store.list('keyword',{asin:ASIN});
  assert.equal(stored.source.observedAt,stored.metricSource.observedAt);
  assert.equal(stored.observedAt,app.rankEvidence.rankHistory({asin:ASIN,keyword:'synthetic coffee',days:'all'})[0].observedAt);
});

test('imports reject impossible calendar dates instead of silently moving evidence to another day',()=>{
  const documents=[
    observedAt=>({observedAt,keywords:[{asin:ASIN,keyword:'calendar evidence',organicRank:2}]}),
    observedAt=>({products:[{asin:ASIN,title:'Calendar evidence',observedAt}]}),
    observedAt=>({keywords:[{asin:ASIN,keyword:'calendar evidence',organicRank:2,observedAt}]}),
    observedAt=>({keywords:[{asin:ASIN,keyword:'calendar evidence',searchVolume:10,metricSource:{label:'Supplied calendar evidence',observedAt}}]})
  ];
  for(const observedAt of ['2026-02-30T12:00:00Z','2025-02-29T12:00:00Z','1900-02-29T12:00:00+02:00','2026-04-31T12:00:00-04:00','2026-01-01T24:00:00Z']) {
    for(const document of documents) assert.throws(()=>normalizeRecords(document(observedAt)),{code:'INVALID_IMPORT'},observedAt);
  }
  for(const [observedAt,expected] of [['2024-02-29T12:00:00+02:00','2024-02-29T10:00:00.000Z'],['2000-02-29T12:00:00Z','2000-02-29T12:00:00.000Z']]) {
    const [row]=normalizeRecords(documents[2](observedAt));
    assert.equal(row.record.observedAt,expected);
  }
});
