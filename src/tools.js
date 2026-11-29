import { z } from 'zod';
import { asError } from './config.js';
const site=z.string().default('US').describe('Amazon marketplace, e.g. US, GB, DE, JP; UK is accepted as GB.');
const asin=z.string().regex(/^[a-zA-Z0-9]{10}$/).describe('Ten-character Amazon ASIN.');
const mode=z.enum(['auto','local','live']).default('auto').describe('auto uses local product detail if present and attempts other public sources; local never fetches; live attempts public fetch with explicit fallback warnings.');
const shortText=z.string().trim().min(1).max(200);
const keywords=z.array(z.string().max(300)).max(300).default([]);
const readAnnotations={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true};
export function toolCatalog(service) {
  return [
    {name:'research_capabilities',description:'Show data sources, stored record counts and limitations. No Sorftime or other API key required.',schema:z.object({}),annotations:{...readAnnotations,openWorldHint:false},run:()=>service.capabilities()},
    {name:'product_detail',description:'Observe a public Amazon listing or retrieve a stored observation. Includes source and observedAt; no sales estimation. Public access failures return fallback instructions.',schema:z.object({asin,site,mode,refresh:z.boolean().default(false)}),run:args=>service.productDetail(args)},
    {name:'product_search',description:'Collect a single public search-result sample or filter stored listings. Not a complete market search; live access may be unavailable.',schema:z.object({query:shortText,site,mode,limit:z.number().int().min(1).max(100).default(20)}),run:args=>service.productSearch(args)},
    {name:'category_report',description:'Analyze an observed bestseller/search sample, with price/rating distributions and sample product-count brand concentration. Never treats sample counts as sales market share.',schema:z.object({nodeId:z.string().regex(/^\d{1,20}$/).optional(),query:shortText.optional(),site,mode,limit:z.number().int().min(1).max(100).default(30)}),run:args=>service.categoryReport(args)},
    {name:'keyword_research',description:'Generate and classify candidate keywords using key-free Amazon autocomplete, listing text and imported terms. Autocomplete has no search volume/CPC; expand performs at most four requests.',schema:z.object({seed:z.string().trim().min(1).max(100),site,mode,expand:z.boolean().default(false),brands:keywords,negativeTerms:keywords}),run:args=>service.keywordResearch(args)},
    {name:'review_analysis',description:'Analyze stored/imported or publicly visible review samples using transparent rule-based themes and cited excerpts. Results apply only to the sample. No full-review database.',schema:z.object({asin:asin.optional(),site,fetchPublic:z.boolean().default(false),limit:z.number().int().min(1).max(5000).default(1000)}),run:args=>service.reviewAnalysis(args)},
    {name:'product_history',description:'Show locally accumulated product snapshots and observed changes. Does not invent history before the first observation or forecast sales.',schema:z.object({asin,site,limit:z.number().int().min(1).max(5000).default(1000)}),run:args=>service.history(args)},
    {name:'listing_audit',description:'Check an existing stored listing for structural completeness and keyword coverage. Findings are heuristics; product claims still require evidence.',schema:z.object({asin,site,keywords}),run:args=>service.listingAudit(args)},
    {name:'profitability',description:'Calculate unit contribution profit and break-even ACoS from explicitly supplied costs. All money inputs must use the same currency. Missing costs remain missing.',schema:z.object({salePrice:z.number().positive().optional(),unitCost:z.number().nonnegative().optional(),shippingCost:z.number().nonnegative().optional(),fulfillmentFee:z.number().nonnegative().optional(),referralRate:z.number().min(0).max(1).optional(),adCost:z.number().nonnegative().optional(),returnReserve:z.number().nonnegative().optional(),currency:z.string().regex(/^[A-Z]{3}$/).default('USD')}),annotations:{...readAnnotations,openWorldHint:false},run:args=>service.profitability(args)},
    {name:'import_data',description:'Import a user-supplied JSON/CSV/HTML file inside the configured import directory, or JSON text. Stores whitelisted research fields only; atomic validation; no API key.',schema:z.object({filePath:z.string().min(1).max(2000).optional(),jsonText:z.string().min(1).max(10*1024*1024).optional(),kind:z.enum(['products','reviews','keywords']).optional(),site:z.string().optional(),asin:asin.optional(),sourceLabel:z.string().min(1).max(300).optional()}),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},run:args=>service.importData(args)},
    {name:'research_report',description:'Run listing/market/keyword/VOC research and write Markdown, self-contained HTML, JSON and CSV reports to the configured report directory. Requires observed/imported evidence, lists gaps and sources.',schema:z.object({asin:asin.optional(),query:shortText.optional(),site,mode,limit:z.number().int().min(1).max(100).default(20),includeKeywords:z.boolean().default(true)}),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true},run:args=>service.research(args)}
  ].map(tool=>({...tool,annotations:tool.annotations || {...readAnnotations,readOnlyHint:false,idempotentHint:false}}));
}
export async function callTool(tool,args) {
  const parsed=tool.schema.parse(args);
  return tool.run(parsed);
}
export function mcpResult(result) {
  return {content:[{type:'text',text:JSON.stringify(result,null,2)}],structuredContent:result};
}
export function mcpError(error) {
  const result={status:'error',error:asError(error)};
  return {...mcpResult(result),isError:true};
}
