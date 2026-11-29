#!/usr/bin/env node
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ResearchService } from './service.js';
import { ROOT, settings, asError, ResearchError } from './config.js';
import { toolCatalog, callTool } from './tools.js';

const HELP=`Amazon Research Open — 不需要 Sorftime 或其他数据商 API Key

Usage: node src/cli.js COMMAND [POSITIONAL] [--flag value]

  capabilities                  数据来源与能力边界
  detail ASIN                   Listing详情（--site US --mode auto|live|local）
  search "wireless mouse"       公开搜索样本/本地商品搜索
  category                      榜单/类目样本（--node-id ID 或 --query TEXT）
  keywords "wireless mouse"     无Key扩词与8类分类（--expand 可选）
  reviews [ASIN]                已存评论分析（--fetch-public 可选）
  history ASIN                  本地历史与变化
  audit ASIN                    Listing完整性（--keywords term1,term2）
  profit                        单件经济模型（见 README 的费用参数）
  import FILE                   导入JSON/CSV/HTML（--kind reviews --asin ASIN）
  research "wireless mouse"     生成Markdown/HTML/JSON/CSV研究报告
  demo                          完全离线的合成数据演示，独立数据库
  tools                         查看MCP工具与JSON参数schema
  <MCP_TOOL_NAME> --args '{...}'  直接调用同名MCP工具

Common flags: --site US --mode local --data-dir PATH --report-dir PATH
  --import-dir PATH --offline
Environment: AMAZON_RESEARCH_DATA_DIR, AMAZON_RESEARCH_REPORT_DIR,
  AMAZON_RESEARCH_IMPORT_DIR, AMAZON_RESEARCH_OFFLINE=1
所有导入文件必须位于 import-dir 内；默认是项目根目录。
自动访问被拒绝时，请用 browser/capture.js 导入可见页面，不会绕过验证码。
`;
const COMMANDS={capabilities:'research_capabilities',detail:'product_detail',search:'product_search',category:'category_report',keywords:'keyword_research',reviews:'review_analysis',history:'product_history',audit:'listing_audit',profit:'profitability',import:'import_data',research:'research_report'};
const POSITIONAL={detail:'asin',search:'query',keywords:'seed',reviews:'asin',history:'asin',audit:'asin',import:'filePath',research:'query'};
const BOOLS=new Set(['refresh','expand','fetchPublic','includeKeywords','offline']);
const NUMBERS=new Set(['limit','salePrice','unitCost','shippingCost','fulfillmentFee','referralRate','adCost','returnReserve']);
const ARRAYS=new Set(['brands','negativeTerms','keywords']);
function camel(s){return s.replace(/-([a-z])/g,(_,c)=>c.toUpperCase());}
export function parseArguments(argv){
  const command=argv[0] || 'help';const options={};const positional=[];
  for(let i=1;i<argv.length;i++){
    const arg=argv[i];
    if(!arg.startsWith('--')){positional.push(arg);continue;}
    const index=arg.indexOf('=');const rawKey=arg.slice(2,index<0?undefined:index);const key=camel(rawKey);
    let value=index<0?undefined:arg.slice(index+1);
    if(rawKey==='no-keywords'){options.includeKeywords=false;continue;}
    if(value===undefined && BOOLS.has(key))value='true';
    if(value===undefined){if(i+1>=argv.length || argv[i+1].startsWith('--'))throw new ResearchError('CLI_ARGUMENT',`Missing value for --${rawKey}`);value=argv[++i];}
    if(BOOLS.has(key)){
      if(!['true','false'].includes(value))throw new ResearchError('CLI_ARGUMENT',`--${rawKey} must be true or false.`);
      options[key]=value==='true';
    }else if(NUMBERS.has(key))options[key]=Number(value);
    else if(ARRAYS.has(key))options[key]=value.split(',').map(s=>s.trim()).filter(Boolean);
    else options[key]=value;
  }
  if(positional.length>1)throw new ResearchError('CLI_ARGUMENT','Quote multi-word positional values as one argument.');
  if(positional.length){const key=POSITIONAL[command];if(!key)throw new ResearchError('CLI_ARGUMENT',`Command ${command} does not accept a positional argument.`);options[key]=positional[0];}
  if(options.args!==undefined){
    const json=JSON.parse(options.args);delete options.args;
    if(!json || typeof json!=='object' || Array.isArray(json))throw new ResearchError('CLI_ARGUMENT','--args must be a JSON object.');
    Object.assign(options,json);
  }
  return {command,options};
}
export async function main(argv=process.argv.slice(2)){
  const {command,options}=parseArguments(argv);
  if(['help','--help','-h'].includes(command)){console.log(HELP);return;}
  const config=settings();
  if(command==='mcp-config'){
    console.log(JSON.stringify({mcpServers:{'amazon-research-open':{command:process.execPath,args:[path.join(ROOT,'src/server.js')],env:{AMAZON_RESEARCH_DATA_DIR:config.dataDir,AMAZON_RESEARCH_REPORT_DIR:config.reportDir,AMAZON_RESEARCH_IMPORT_DIR:config.importRoot}}}},null,2));return;
  }
  for(const key of ['dataDir','reportDir','importDir'])if(options[key]){config[key==='importDir'?'importRoot':key]=path.resolve(options[key]);delete options[key];}
  if(options.offline){config.offline=true;delete options.offline;}
  if(command==='demo'){
    const service=new ResearchService({...config,offline:true,dataDir:path.join(config.dataDir,'demo',randomUUID()),importRoot:ROOT});
    try{
      const imported=await service.importData({filePath:'examples/demo.json',sourceLabel:'SYNTHETIC DEMO — 非真实市场数据'});
      const report=await service.research({query:'wireless mouse',site:'US',mode:'local'});
      console.log(JSON.stringify({notice:'SYNTHETIC DEMO — 非真实市场数据；演示使用独立数据库。',imported,report},null,2));
    }finally{service.close();}
    return;
  }
  const service=new ResearchService(config);
  try{
    const tools=toolCatalog(service);
    if(command==='tools'){console.log(JSON.stringify(tools.map(t=>({name:t.name,description:t.description,parameters:Object.keys(t.schema.shape)})),null,2));return;}
    const tool=tools.find(t=>t.name===(COMMANDS[command] || command));
    if(!tool)throw new ResearchError('CLI_COMMAND',`Unknown command: ${command}. Run with --help.`);
    const result=await callTool({...tool,schema:tool.schema.strict()},options);
    console.log(JSON.stringify(result,null,2));
    if(result.status==='unavailable')process.exitCode=2;
  }finally{service.close();}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){main().catch(error=>{console.error(JSON.stringify({status:'error',error:asError(error)},null,2));process.exitCode=1;});}
