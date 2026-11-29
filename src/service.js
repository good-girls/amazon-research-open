import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from './store.js';
import { PublicClient } from './network.js';
import { settings, SITES, VERSION, DATA_LIMITS, ResearchError, normalizeSite, normalizeAsin, productUrl, boundedInteger, asError } from './config.js';
import { parseProductHtml, parseSearchHtml, parseReviewsHtml, detectBlocked } from './parsers.js';
import { readImport } from './importer.js';
import { extractSearchTerms } from './keywords.js';
import { analyzeMarket, analyzeReviews, classifyKeywords, auditListing, calculateProfit, analyzeHistory } from './analysis.js';
import { writeReport } from './report.js';
import { parseSearchPlacements, RankEvidenceStore } from './rank-evidence.js';

function guardPage(response) {
  const blocked = detectBlocked(response.body);
  if (blocked) throw new ResearchError(blocked.code,blocked.message,{nextAction:'Use a public page you can view and browser/capture.js. No bypass is attempted.'});
  if (!/html|text\/plain/i.test(response.contentType)) throw new ResearchError('UNEXPECTED_CONTENT','Expected an HTML public page.');
}
function warning(error) { return { ...asError(error), observation:'This is a collection failure, not evidence that the product or market does not exist.' }; }
function uniqueRows(rows,key) { const seen = new Set(); return rows.filter(row => { const value = key(row); if (seen.has(value)) return false; seen.add(value); return true; }); }
export class ResearchService {
  constructor(config = settings(), { store, client } = {}) {
    this.config = config; this.store = store || new Store(path.join(config.dataDir,'research.sqlite'));
    this.client = client || new PublicClient(this.store,config);
    this.rankEvidence = new RankEvidenceStore(this.store.db);
  }
  capabilities() {
    return { name:'Amazon Research Open', version:VERSION, sorftimeRequired:false, apiKeyRequired:false,
      offline:this.config.offline, sites:Object.keys(SITES), storage:this.store.stats(),
      providers:[
        {name:'amazon_public_pages',requiresKey:false,availability:'best_effort',fields:['listing','search sample','bestseller sample','visible reviews'],policy:'robots.txt + rate limit + no login or CAPTCHA bypass'},
        {name:'amazon_autocomplete',requiresKey:false,availability:'best_effort_may_be_robots_disallowed',fields:['keyword candidates'],fallback:['observed search links','listing text','user imports'],notProvided:['searchVolume','CPC']},
        {name:'user_import',requiresKey:false,formats:['JSON','CSV','HTML','browser capture'],availability:'offline'},
        {name:'local_history',requiresKey:false,availability:'from first collection onward'}
      ], limitations:DATA_LIMITS, paths:{dataDir:this.config.dataDir,reportDir:this.config.reportDir,importRoot:this.config.importRoot} };
  }
  storeImported(records) {
    return this.store.transaction(() => {
      const counts=this.store.addBatch(records);
      const rankEvidence=this.rankEvidence.recordImport(records);
      return {counts,rankEvidence};
    });
  }
  async importData(options) {
    const imported = await readImport(options,this.config);
    const saved = this.storeImported(imported.records);
    return { status:'ok', counts:saved.counts, rankEvidence:saved.rankEvidence, inputFile:imported.inputFile || null, warnings:imported.warnings };
  }
  asinDashboard({ asin, site='US', days=30, query='', keyword='' } = {}) {
    site=normalizeSite(site); asin=normalizeAsin(asin);
    const all = days === 'all';
    const windowDays = all ? 'all' : Number(days);
    if (!all && (!Number.isSafeInteger(windowDays) || windowDays < 1 || windowDays > 3650)) throw new ResearchError('INVALID_LIMIT','days must be 1–3650 or all.');
    if (typeof query !== 'string' || Array.from(query).length > 200 || typeof keyword !== 'string' || Array.from(keyword).length > 300) throw new ResearchError('INVALID_QUERY','Dashboard filters exceed their character limits.');
    const product=this.store.list('product',{site,asin,limit:1})[0] || null;
    const cutoff=all ? '' : new Date(Date.now()-windowDays*86400000).toISOString();
    const snapshots=this.store.list('product',{site,asin,latest:false,limit:5000}).filter(row=>row.observedAt>=cutoff);
    const keywords=this.rankEvidence.keywordRows({site,asin,days:windowDays,query,limit:500});
    const coverage={...this.rankEvidence.coverage({site,asin}),days:'all'};
    const reviews=this.store.list('review',{site,asin,limit:1000});
    const selected=keyword.trim();
    const rankHistory=selected ? this.rankEvidence.rankHistory({site,asin,keyword:selected,days:windowDays,limit:5000}) : [];
    const listingAudit=product ? auditListing(product,{keywords:selected?[selected]:[]}) : null;
    return { site, asin, product, history:{snapshots}, keywords,
      rankHistory, selectedKeyword:selected, coverage, reviews:{sampleCount:reviews.length,analysis:analyzeReviews(reviews)}, listingAudit,
      summary:{keywordCount:keywords.summary.keywords,organicKeywords:keywords.summary.organicKeywords,
        sponsoredKeywords:keywords.summary.sponsoredKeywords,rankSnapshots:keywords.summary.observations,
        productSnapshots:snapshots.length,firstObservedAt:keywords.summary.firstEvidenceAt,lastObservedAt:keywords.summary.lastEvidenceAt},
      generatedAt:new Date().toISOString(),limitations:[...DATA_LIMITS,...coverage.notes] };
  }
  async collectAsin({ asin, site='US', keywords=[], refresh=true } = {}) {
    asin=normalizeAsin(asin); site=normalizeSite(site);
    if (!Array.isArray(keywords) || keywords.length > 10 || keywords.some(value=>typeof value!=='string' || !value.trim() || Array.from(value.trim()).length>100 || /[\u0000-\u001f\u007f]/.test(value))) throw new ResearchError('INVALID_KEYWORDS','Provide at most 10 keywords of 1–100 characters.');
    const terms=[...new Map(keywords.map(value=>{const term=value.replace(/\s+/gu,' ').trim();return [term.normalize('NFKC').toLowerCase(),term];})).values()];
    const product=await this.productDetail({asin,site,mode:'live',refresh});
    const warnings=[]; if (product.error) warnings.push(product.error);
    let checked=0; let observations=0;
    for (const keyword of terms) {
      try {
        const url=new URL(`https://${SITES[site].domain}/s`); url.searchParams.set('k',keyword);
        const response=await this.client.get(url.href,{force:refresh}); guardPage(response);
        const sample=parseSearchPlacements(response.body,{site,keyword,url:response.url,observedAt:response.fetchedAt,page:1});
        const recorded=this.rankEvidence.recordSearch({...sample,checkedAsins:[asin]});
        checked++; observations+=recorded.observations;
      } catch(error) { warnings.push(warning(error)); }
    }
    return {status:warnings.length?'partial':'ok',asin,site,productStatus:product.status,keywordsRequested:terms.length,keywordsChecked:checked,rankObservations:observations,warnings,
      note:'Keyword ranks describe only complete parsed first-page samples. Failed or blocked pages do not record absence.'};
  }
  async productDetail({ asin,site='US',mode='auto',refresh=false } = {}) {
    site=normalizeSite(site); asin=normalizeAsin(asin);
    const saved=this.store.list('product',{site,asin,limit:1})[0];
    if (mode==='local' || (saved && mode==='auto' && !refresh) || this.config.offline) {
      return {status:saved?'ok':'unavailable',product:saved || null,from:'local',warnings:saved?['Stored observation; see observedAt for age.']:['No stored observation. Import a page or collect live.']};
    }
    try {
      const response=await this.client.get(productUrl(asin,site),{force:refresh}); guardPage(response);
      const context={asin,site,url:response.url,observedAt:response.fetchedAt};
      const product=parseProductHtml(response.body,context);
      if (!product?.title) throw new ResearchError('PARSER_EMPTY','No identifiable product listing found on the public page.');
      if (product.asin!==asin) throw new ResearchError('ASIN_MISMATCH','The public page identifies a different ASIN; observation was not stored.');
      const reviews=parseReviewsHtml(response.body,context);
      this.store.addBatch([{kind:'product',record:product},...reviews.map(record=>({kind:'review',record}))]);
      return {status:'ok',product,visibleReviewsCollected:reviews.length,from:response.cached?'http_cache':'live',warnings:['A public listing observation is not a sales estimate.']};
    } catch(error) {
      return {status:saved?'partial':'unavailable',product:saved || null,from:saved?'local_fallback':'none',error:warning(error),warnings:saved?['Live fetch failed; returning a previously stored observation.']:['No product data collected. Import a browser capture or saved HTML.']};
    }
  }
  async productSearch({query,site='US',limit=20,mode='auto'}={}) {
    site=normalizeSite(site); limit=boundedInteger(limit,20,100);
    if (typeof query!=='string' || !query.trim() || query.length>200) throw new ResearchError('INVALID_QUERY','Provide a query of 1–200 characters.');
    query=query.trim(); let products=[]; const warnings=[]; let from='local';
    if (mode!=='local' && !this.config.offline) {
      try {
        const url=new URL(`https://${SITES[site].domain}/s`); url.searchParams.set('k',query);
        const response=await this.client.get(url.href); guardPage(response);
        products=parseSearchHtml(response.body,{site,url:response.url,observedAt:response.fetchedAt}).slice(0,limit);
        if (!products.length) throw new ResearchError('PARSER_EMPTY','No products could be parsed from the public search page.');
        this.store.addBatch(products.map(record=>({kind:'product',record}))); from=response.cached?'http_cache':'live';
      } catch(error) { warnings.push(warning(error)); }
    }
    if (!products.length) products=this.store.list('product',{site,query,limit});
    return {status:products.length?(warnings.length?'partial':'ok'):'unavailable',query,site,products,from,
      sampleNote:'One observed search page or matching locally stored products; not all products or the full market.',warnings};
  }
  async categoryReport({nodeId,query,site='US',limit=30,mode='auto'}={}) {
    site=normalizeSite(site); limit=boundedInteger(limit,30,100);
    if (query) { const result=await this.productSearch({query,site,limit,mode}); return {...result,market:analyzeMarket(result.products),sampleType:'keyword_search_sample'}; }
    if (nodeId!==undefined && !/^\d{1,20}$/.test(String(nodeId))) throw new ResearchError('INVALID_NODE','nodeId must be a numeric Amazon browse node.');
    let products=[]; const warnings=[]; let from='local';
    if (mode!=='local' && !this.config.offline) {
      try {
        const url=`https://${SITES[site].domain}/gp/bestsellers${nodeId?`/${nodeId}`:''}`;
        const response=await this.client.get(url); guardPage(response);
        products=parseSearchHtml(response.body,{site,url:response.url,observedAt:response.fetchedAt}).slice(0,limit);
        if (!products.length) throw new ResearchError('PARSER_EMPTY','No bestseller products could be parsed.');
        this.store.addBatch(products.map(record=>({kind:'product',record}))); from=response.cached?'http_cache':'live';
      } catch(error){warnings.push(warning(error));}
    }
    // A node-specific request may never fall back to unrelated local products.
    if (!products.length && !nodeId) products=this.store.list('product',{site,limit});
    return {status:products.length?(warnings.length?'partial':'ok'):'unavailable',site,nodeId:nodeId || null,products,from,
      market:analyzeMarket(products),sampleType:nodeId?'bestseller_node_sample':'available_product_sample',warnings,
      sampleNote:'Sample statistics only; no category revenue, market-size or growth claim.'};
  }
  async keywordResearch({seed,site='US',mode='auto',expand=false,brands=[],negativeTerms=[]}={}) {
    site=normalizeSite(site);
    if (typeof seed!=='string' || !seed.trim() || seed.length>100) throw new ResearchError('INVALID_SEED','Provide a keyword seed of 1–100 characters.');
    seed=seed.trim(); const keywords=[]; const warnings=[];
    if (mode!=='local' && !this.config.offline) {
      const prefixes=[seed,...(expand?[' a',' for',' with'].map(s=>seed+s):[])];
      for(const prefix of prefixes) {
        try {
          const host=SITES[site].domain.replace(/^www\./,'completion.');
          const url=new URL(`https://${host}/api/2017/suggestions`);
          for(const [key,value] of Object.entries({limit:'11',prefix,'suggestion-type':'KEYWORD',mid:SITES[site].market,alias:'aps'})) url.searchParams.set(key,value);
          const response=await this.client.get(url.href);
          let body;try {body=JSON.parse(response.body);} catch {throw new ResearchError('INVALID_RESPONSE','Autocomplete did not return JSON.');}
          if(!Array.isArray(body.suggestions)) throw new ResearchError('INVALID_RESPONSE','Autocomplete suggestions were missing.');
          for(const item of body.suggestions.slice(0,30)) if(typeof item.value==='string' && item.value.length<=300) keywords.push({
            keyword:item.value,site,seed,origin:'autocomplete',searchVolume:null,cpc:null,observedAt:response.fetchedAt,
            source:{kind:'public_autocomplete',url:response.url,observedAt:response.fetchedAt,label:'Amazon suggestions; candidates, not volume or traffic evidence'}
          });
        }catch(error){warnings.push(warning(error));break;}
      }
      if(!keywords.length) {
        // The completion host can prohibit all automated access. Fall back to a
        // normally accessible search page, keeping the weaker provenance clear.
        try {
          const url=new URL(`https://${SITES[site].domain}/s`);url.searchParams.set('k',seed);
          const response=await this.client.get(url.href);guardPage(response);
          const context={site,url:response.url,observedAt:response.fetchedAt,seed};
          const products=parseSearchHtml(response.body,context).slice(0,40);
          if(products.length)this.store.addBatch(products.map(record=>({kind:'product',record})));
          keywords.push(...extractSearchTerms(response.body,context));
          if(!products.length && !keywords.length)throw new ResearchError('PARSER_EMPTY','No search-link phrases or product titles could be parsed.');
        }catch(error){warnings.push(warning(error));}
      }
      if(keywords.length) this.store.addBatch(keywords.map(record=>({kind:'keyword',record})));
    }
    keywords.push(...this.store.list('keyword',{site,query:seed,limit:1000}));
    const products=this.store.list('product',{site,query:seed,limit:50});
    for(const product of products) {
      const phrases=new Set();
      for(const segment of [product.title,...(product.bullets || [])]) {
        const words=String(segment || '').toLowerCase().match(/[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*/gu) || [];
        for(let n=2;n<=3;n++)for(let i=0;i+n<=words.length;i++){
          const phrase=words.slice(i,i+n).join(' ');
          if(phrase.includes(seed.toLowerCase()) && phrase.length<=100) phrases.add(phrase);
        }
      }
      for(const keyword of [...phrases].slice(0,20)) keywords.push({keyword,site,seed,origin:'listing_text',searchVolume:null,cpc:null,observedAt:product.observedAt,
        source:{kind:'derived',url:product.url,observedAt:product.observedAt,label:'Listing text n-gram candidate; not an observed search term'}});
    }
    // Candidate observations must not erase independently supplied metrics.
    // Select one complete source record instead of merging metrics into a public source.
    const evidencePriority=k=>k.source?.kind==='import'?(typeof k.searchVolume==='number' || typeof k.cpc==='number'?2:1):0;
    const deduped=uniqueRows(keywords.sort((a,b)=>evidencePriority(b)-evidencePriority(a)),k=>k.keyword.trim().toLowerCase());
    return {status:deduped.length?(warnings.length?'partial':'ok'):'unavailable',site,seed,
      keywords:classifyKeywords(deduped,{seed,brands,negativeTerms}),warnings,
      metricNote:'Autocomplete and listing candidates have no search volume or CPC. Imported metrics remain user supplied.'};
  }
  async reviewAnalysis({asin,site='US',fetchPublic=false,limit=1000}={}) {
    site=normalizeSite(site); if(asin) asin=normalizeAsin(asin); limit=boundedInteger(limit,1000,5000);
    const warnings=[];
    if(fetchPublic && asin && !this.config.offline) {
      try {
        const url=`https://${SITES[site].domain}/product-reviews/${asin}`;
        const response=await this.client.get(url);guardPage(response);
        const reviews=parseReviewsHtml(response.body,{site,asin,url:response.url,observedAt:response.fetchedAt});
        if(!reviews.length) throw new ResearchError('PARSER_EMPTY','No visible public reviews parsed.');
        this.store.addBatch(reviews.map(record=>({kind:'review',record})));
      }catch(error){warnings.push(warning(error));}
    }
    const reviews=this.store.list('review',{site,asin,limit});
    return {status:reviews.length?(warnings.length?'partial':'ok'):'unavailable',site,asin:asin || null,reviews,analysis:analyzeReviews(reviews),warnings};
  }
  history({asin,site='US',limit=1000}={}) {
    site=normalizeSite(site);asin=normalizeAsin(asin);limit=boundedInteger(limit,1000,5000);
    const snapshots=this.store.list('product',{site,asin,limit,latest:false});
    return {site,asin,snapshots,analysis:analyzeHistory(snapshots),note:'History begins at the first stored observation; imports keep their user-supplied observation times.'};
  }
  listingAudit({asin,site='US',keywords=[]}={}) {
    site=normalizeSite(site);asin=normalizeAsin(asin);
    const product=this.store.list('product',{site,asin,limit:1})[0];
    if(!product) throw new ResearchError('NO_DATA','Collect or import the listing first.');
    return {product,audit:auditListing(product,{keywords})};
  }
  profitability(input) {return calculateProfit(input);}
  async research({asin,query,site='US',mode='auto',limit=20,includeKeywords=true}={}) {
    site=normalizeSite(site);limit=boundedInteger(limit,20,100);
    if(!asin && !query) throw new ResearchError('MISSING_INPUT','Provide asin or query.');
    const warnings=[];let products=[];
    if(asin){const result=await this.productDetail({asin,site,mode});if(result.product)products.push(result.product);warnings.push(...(result.warnings || []));if(result.error)warnings.push(result.error);}
    if(query){const result=await this.productSearch({query,site,mode,limit});products.push(...result.products);warnings.push(...result.warnings);}
    products=uniqueRows(products,p=>`${p.site}:${p.asin}`);
    const productSet=new Set(products.map(p=>p.asin));
    const reviews=this.store.list('review',{site,asins:[...productSet],limit:5000});
    let keywords=[];
    if(includeKeywords && query){const result=await this.keywordResearch({seed:query,site,mode});keywords=result.keywords;warnings.push(...result.warnings);}
    if(!products.length && !keywords.length) throw new ResearchError('NO_DATA','No research evidence was collected. Import a browser capture or CSV before generating a report.',{warnings});
    const generatedAt=new Date().toISOString();
    const sources=uniqueRows([...products,...reviews,...keywords].map(p=>p.source).filter(Boolean),s=>JSON.stringify(s));
    const data={title:`Amazon research — ${query || asin} (${site})`,generatedAt,site,query:query || asin,
      products,reviews,keywords,market:analyzeMarket(products),reviewAnalysis:analyzeReviews(reviews),
      reviewSample:{selection:'Latest stored reviews for selected ASINs only',limit:5000,returned:reviews.length,byAsin:Object.fromEntries([...productSet].map(id=>[id,reviews.filter(r=>r.asin===id).length]))},
      listingAudits:products.map(p=>auditListing(p,{keywords:keywords.map(k=>k.keyword)})),
      history:asin?this.history({asin,site}).analysis:analyzeHistory([]),warnings:[...DATA_LIMITS,...warnings],sources,capabilities:this.capabilities()};
    const name=`${site}-${String(asin || query).normalize('NFKC').replace(/[^\p{L}\p{N}_-]+/gu,'-').slice(0,60)}-${generatedAt.replace(/[:.]/g,'-')}-${randomUUID().slice(0,6)}`;
    const output=await writeReport(data,path.join(this.config.reportDir,name));
    return {status:warnings.length?'partial':'ok',...output,summary:{products:products.length,reviews:reviews.length,keywords:keywords.length},warnings};
  }
  withSignal(signal,fn){return this.client.withSignal?this.client.withSignal(signal,fn):fn();}
  close(){this.client.close?.();this.store.close();}
}
