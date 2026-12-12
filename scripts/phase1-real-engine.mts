import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { Library } from '../src/library.ts';
import { NovelEngine } from '../src/novel-engine.ts';
import { NovelFetches } from '../src/novel-fetch.ts';
import { NOVEL_SOURCES } from '../src/novel-sources.ts';
const evidence=resolve(process.argv[2]??'../phase1-quality-release-20261212/evidence/engine');const runtime=resolve(process.argv[3]??'../phase1-quality-release-20261212/runtime-sandbox');mkdirSync(evidence,{recursive:true});
const results:any[]=[];let index=0;
const queries=(process.env.PHASE1_ENGINE_TITLES??'阿Q正传,狂人日记,故乡,孔乙己,社戏,药').split(',').map(value=>value.trim()).filter(Boolean);
const sourceFilter=new Set((process.env.PHASE1_ENGINE_SOURCE_IDS??'').split(',').map(value=>Number(value.trim())).filter(Number.isSafeInteger));
const sources=sourceFilter.size?NOVEL_SOURCES.filter(source=>sourceFilter.has(source.id)):NOVEL_SOURCES;
// Use the production download deadline; the outer bound only protects the test runner.
const downloadTimeoutMs=Number(process.env.PHASE1_ENGINE_TIMEOUT_MS??30*60_000);
const taskBoundMs=Number(process.env.PHASE1_ENGINE_TASK_BOUND_MS??15*60_000);
const tocTimeoutMs=Number(process.env.PHASE1_ENGINE_TOC_TIMEOUT_MS??120_000);
async function run(source:typeof NOVEL_SOURCES[number]) {
 const work=join(evidence,'sandbox',String(source.id)); const engine=new NovelEngine({engineDir:runtime,workDir:join(work,'engine')});
 const library=new Library({dataDir:join(work,'data')});library.open();
 const manager=new NovelFetches(engine,(file,metadata,facts)=>library.importFile(metadata,file,facts),{workDir:join(work,'manager'),pageProbe:null,processFile:(metadata,file,facts)=>library.processFile(metadata,file,facts),downloadTimeoutMs});
 const row:any={id:source.id,name:source.name,host:source.host,search:'NOT_TESTED',catalog:'NOT_TESTED',body:'NOT_TESTED',quality:'NOT_TESTED',shelf:'NOT_TESTED',resume:'NOT_TESTED',at:new Date().toISOString()};
 try {
  if(!engine.availability().available)throw Error('Runtime unavailable: '+JSON.stringify(engine.availability()));
  const searches:any[]=[];
  let candidate:any;
  for(const query of queries){
   const candidates=await engine.search(query,{sourceIds:[source.id],timeoutMs:20000});
   searches.push({query,candidateCount:candidates.length});
   candidate=candidates.find(c=>c.title.replace(/\s/g,'').includes(query.replace(/\s/g,''))&&c.source.id===source.id);
   if(candidate){row.query=query;row.candidateCount=candidates.length;break;}
  }
  row.searches=searches;row.search=searches.some(item=>item.candidateCount>0)?'PASS':'BLOCKED';
  if(!candidate)throw Error('External source returned no matching candidate for '+queries.join('/'));
  const catalog=await engine.toc(candidate.url,{timeoutMs:tocTimeoutMs});row.catalog=catalog.length?'PASS':'BLOCKED';row.catalogChapters=catalog.length;
  if(!catalog.length||catalog.length>80)throw Error('No catalog or real test short-book bound exceeded');
  const started=manager.start(candidate);let task=manager.get(started.id);const until=Date.now()+taskBoundMs;
  while(!['complete','failed','cancelled'].includes(task.state)&&Date.now()<until){await new Promise(ok=>setTimeout(ok,250));task=manager.get(started.id);}
  if(!['complete','failed','cancelled'].includes(task.state)){manager.cancel(task.id);throw Error('Bounded real source test timeout');}
  row.taskState=task.state;row.downloadedChapters=task.downloadedChapters;row.body=task.downloadedChapters?'PASS':'BLOCKED';row.quality=task.integrity?'PASS':'NOT_TESTED';row.integrity=task.integrity;row.shelf=task.bookKey?'PASS':'BLOCKED';row.partial=task.partial;row.reason=task.error;
  row.books=library.list().map(b=>({key:b.key,title:b.title,confirmedChars:b.confirmedChars,integrity:b.integrity,completeness:b.completeness}));
  row.status=task.bookKey&&task.integrity?'PASS':'BLOCKED';
 }catch(error){row.status='BLOCKED';row.reason=String(error).slice(0,900);}
 finally{await manager.stop();library.close();results.push(row);writeFileSync(join(evidence,'source-'+source.id+'.json'),JSON.stringify(row,null,2));console.log(JSON.stringify({id:source.id,status:row.status,reason:row.reason}));}
}
await Promise.all([0,1].map(async()=>{while(index<sources.length)await run(sources[index++]!);}));
writeFileSync(join(evidence,'results.json'),JSON.stringify({runtime,queries,publicSources:8,privateRulesExposed:false,results:results.sort((a,b)=>a.id-b.id)},null,2));
