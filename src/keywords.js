import { load } from 'cheerio';
// Extract only query strings actually present in ordinary search links. These are
// candidate phrases, not reverse-ASIN traffic terms or ranked query metrics.
export function extractSearchTerms(html,{site,url,observedAt,seed}) {
  const $=load(html);const rows=[];const seen=new Set();
  const seedTerms=seed.toLowerCase().split(/\s+/).filter(t=>t.length>2);
  $('a[href]').each((_,node)=>{
    if(rows.length>=60)return;
    const href=$(node).attr('href');if(!href || !/\/s\?/.test(href))return;
    let link;try{link=new URL(href,url);}catch{return;}
    if(link.hostname!==new URL(url).hostname)return;
    const keyword=link.searchParams.get('k')?.trim();
    if(!keyword || keyword.length>150 || !seedTerms.some(t=>keyword.toLowerCase().includes(t)))return;
    const key=keyword.toLowerCase();if(seen.has(key))return;seen.add(key);
    rows.push({keyword,site,seed,origin:'observed_search_link',searchVolume:null,cpc:null,observedAt,
      source:{kind:'public_page',url,observedAt,label:'Observed search-link phrase; may include navigation, not traffic evidence'}});
  });
  return rows;
}
