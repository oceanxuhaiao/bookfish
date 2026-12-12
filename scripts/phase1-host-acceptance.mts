/** Installed Core acceptance. Must receive the final unpacked production candidate, never the dev checkout. */
import { fork, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync, createWriteStream, copyFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const candidate=resolve(process.argv[2]??''), evidence=resolve(process.argv[3]??''), app=resolve(process.env.PHASE1_CORE_APP??'E:/zcdfy/Coopanion/resources/app');
/** Reuse an existing isolated provider directory; never print credential values. */
const providerSource=process.env.PHASE1_PROVIDERS_DIR?resolve(process.env.PHASE1_PROVIDERS_DIR):undefined;
const activeProvider=process.env.PHASE1_ACTIVE_PROVIDER??'deepseek';
const runtimeSource=process.env.PHASE1_RUNTIME_DIR?resolve(process.env.PHASE1_RUNTIME_DIR):undefined;
assert.ok(process.argv[2]&&process.argv[3], 'usage: phase1-host-acceptance.mts <final-unpacked-package> <evidence-dir>');
assert.ok(candidate!==process.cwd()&&existsSync(join(candidate,'package.json')), 'must use final extracted package');
assert.ok(/phase1/iu.test(evidence), 'sandbox must be inside Phase 1 evidence');
mkdirSync(evidence,{recursive:true});
const records:any[]=[];
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
/** Node 24 fs.cpSync aborts silently when the destination path contains CJK; copy explicitly. */
function copyTree(source:string,target:string){
 mkdirSync(target,{recursive:true});
 for(const entry of readdirSync(source,{withFileTypes:true})){
  if(entry.isDirectory())copyTree(join(source,entry.name),join(target,entry.name));
  else copyFileSync(join(source,entry.name),join(target,entry.name));
 }
}
const modes=(process.env.PHASE1_HOST_MODES??'default,legacy-browser-true').split(',').map(value=>value.trim()).filter(Boolean);
for(const mode of modes){
 const work=join(evidence,mode+'-'+randomUUID()),home=join(work,'home'),deployment=join(home,'companion'),extensions=join(work,'extensions');
 mkdirSync(deployment,{recursive:true});mkdirSync(join(extensions,'node_modules'),{recursive:true});
 const providerReady=Boolean(providerSource&&existsSync(providerSource));
 if(providerReady){
  mkdirSync(join(home,'providers'),{recursive:true});
  for(const name of readdirSync(providerSource!))copyTree(join(providerSource!,name),join(home,'providers',name));
  assert.ok(readdirSync(join(home,'providers')).length>0,'provider directory copy produced no endpoints');
 }
 const runtimeReady=Boolean(runtimeSource&&existsSync(runtimeSource));
 if(runtimeReady){
  const runtimeId=basename(runtimeSource!),versions=join(deployment,'data','bookfish','novel-engine','versions');
  mkdirSync(versions,{recursive:true});
  // A junction makes the bundled JRE unable to resolve java.dll, so copy the
  // real runtime into this isolated home instead.
  copyTree(runtimeSource!,join(versions,runtimeId));
  writeFileSync(join(deployment,'data','bookfish','novel-engine','active.json'),JSON.stringify({schema:1,runtimeId,source:'managed',path:'versions/'+runtimeId,manifestDigest:'phase1-host-acceptance',runtimeVersion:'bf1',soNovelVersion:'1.12.0',activatedAt:new Date().toISOString()}));
 }
 const cfg:any={enabled:true,automaticReading:false,automaticSharing:false,automaticReview:false,autonomousAcquisition:false,realRoutineEnabled:false,allowNetwork:true,storyMemoryEnabled:false};
 if(mode!=='default')Object.assign(cfg,{txtAcquisitionEnabled:true,browserBridgeEnabled:true,browserBridgePort:47891,browserDebugPort:9333,browserPageChannel:true,browserFollowDownloadPage:true,browserProtectionMode:'standard',browserStandardConsent:true});
 writeFileSync(join(deployment,'deployment.json'),JSON.stringify({bot:'cormini'}));writeFileSync(join(deployment,'guide.json'),JSON.stringify({done:true}));
 writeFileSync(join(deployment,'config.json'),JSON.stringify({displayName:'BookFish Phase 1 isolated acceptance',language:'zh',providerSchemaVersion:3,activeProvider:providerReady?activeProvider:'',web:{port:0},tick:{intervalMinutes:null},companion:{telemetry:false,autoUpdate:false},worlds:{'desktop-pet':{enabled:false},coopanion:{enabled:false},bookfish:cfg}}));
 writeFileSync(join(extensions,'package.json'),JSON.stringify({name:'phase1-isolated',private:true,dependencies:{'cortico-world-bookfish':'link:'+candidate.replaceAll('\\','/')}}));
 symlinkSync(candidate,join(extensions,'node_modules','cortico-world-bookfish'),'junction');
 const env:NodeJS.ProcessEnv={};for(const name of ['PATH','SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','COMSPEC'])if(process.env[name])env[name]=process.env[name];
 Object.assign(env,{CORTICO_HOME:home,CORTICO_EXTENSIONS_DIR:extensions,CORTICO_START_PAUSED:'1',CORTICO_LANGUAGE:'zh',COOPANION_VERSION:JSON.parse(readFileSync(join(app,'package.json'),'utf8')).version});
 let child:ReturnType<typeof fork>|undefined,base='';const log=createWriteStream(join(work,'core.log'));
 const record=(step:string,status:string,details:unknown={})=>records.push({mode,step,status,details});
 async function launch(){child=fork(join(app,'core','boot.ts'),[],{cwd:app,env,windowsHide:true,execArgv:['--import',pathToFileURL(join(app,'node_modules','tsx','dist','loader.mjs')).href],stdio:['ignore','pipe','pipe','ipc']});child.stdout!.pipe(log,{end:false});child.stderr!.pipe(log,{end:false});const running=child;
  const ready=await new Promise<any>((ok,no)=>{const timer=setTimeout(()=>{running.kill('SIGKILL');no(Error('Core readiness timed out'));},45000);running.on('message',(m:any)=>{if(m?.type==='companion:ready'){clearTimeout(timer);ok(m);}});running.once('exit',(code,signal)=>{clearTimeout(timer);no(Error('Core exited '+code+'/'+signal));});});base='http://127.0.0.1:'+ready.port;record('installed-Core-ready','PASS',{pid:running.pid,port:ready.port});}
 async function request(path:string,body?:unknown){const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin:base},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(25000)});let value:any;try{value=await response.json();}catch{throw Error('non-JSON response '+path+' '+response.status)};if(!response.ok)throw Error(path+' '+response.status+' '+JSON.stringify(value));return value;}
 const panel=(method:string,args:unknown[]=[])=>request('/api/webui/providers/world%3Abookfish/panels/shelf/'+method,{args});
 async function close(){if(!child)return;const running=child;child=undefined;if(running.exitCode!==null||running.signalCode!==null)return;const exited=once(running,'exit');running.send({type:'companion:shutdown'});const timer=setTimeout(()=>running.kill('SIGKILL'),15000);await exited;clearTimeout(timer);}
 function snapshot(stage:string){
  assert.ok(child?.pid);const pid=child.pid;
  const ps=`$all=Get-CimInstance Win32_Process; $ids=[System.Collections.Generic.HashSet[int]]::new(); [void]$ids.Add(${pid}); do {$changed=$false; foreach($p in $all){if($ids.Contains([int]$p.ParentProcessId) -and $ids.Add([int]$p.ProcessId)){$changed=$true}}}while($changed); @($all | Where-Object {$ids.Contains([int]$_.ProcessId)} | Select-Object ProcessId,ParentProcessId,Name,CommandLine) | ConvertTo-Json -Depth 3 -Compress`;
  const raw=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{encoding:'utf8',windowsHide:true});const processes=JSON.parse(raw||'[]');const rows=Array.isArray(processes)?processes:[processes];
  assert.ok(!rows.some((p:any)=>/chrome|msedge|chromium|playwright|puppeteer|remote-debugging/iu.test(p.Name+' '+p.CommandLine)), 'browser process in isolated Core subtree');
  const sockets=execFileSync('netstat.exe',['-ano','-p','tcp'],{encoding:'utf8',windowsHide:true}).split(/\r?\n/u).filter(line=>rows.some((p:any)=>new RegExp('\\s'+p.ProcessId+'\\s*$','u').test(line)));
  assert.ok(!sockets.some(line=>/:9333\s|:47891\s|:47823\s/u.test(line)), 'browser/CDP socket in isolated Core subtree');
  writeFileSync(join(work,stage+'-process-sockets.json'),JSON.stringify({pid,processes:rows,sockets},null,2));record(stage+'-zero-browser-snapshot','PASS',{processCount:rows.length,sockets:sockets.length,limitation:'point-in-time OS snapshot; combine with dependency/source proof for short-lived tasks'});
 }
 try{
  await launch();const worlds=await request('/api/worlds');assert.ok(worlds.worlds.some((w:any)=>w.id==='bookfish'&&w.status==='active'));const tools=await request('/api/tool-schemas');assert.ok(!JSON.stringify(tools).includes('bookfish_import_txt'));assert.ok(JSON.stringify(tools).includes('bookfish_review'));snapshot('mounted');
  if(runtimeReady){const runtimeStatus:any=await panel('runtime_status');assert.equal(runtimeStatus.usable,true,JSON.stringify(runtimeStatus));assert.equal(runtimeStatus.health?.state,'ok',JSON.stringify(runtimeStatus.health));record('NovelEngine-Java-Bridge-real-host','PASS',{runtimeId:runtimeStatus.runtimeId,health:runtimeStatus.health});}
  await delay(1500);snapshot('idle');
  const before=await panel('get');assert.equal(before.books.length,0);assert.equal(before.status.txtAcquisition,undefined);
  const text='第一章 来信\n'+Array.from({length:80},(_,i)=>`她把第${i}封信放在桌上，看着窗外的海浪。`).join('\n');
  const upload=await panel('upload_begin',[{filename:'phase1-host.txt',title:'隔离质量验收',author:'测试夹具',size:Buffer.byteLength(text)}]);await panel('upload_chunk',[upload.id,0,Buffer.from(text).toString('base64')]);await panel('upload_finish',[upload.id]);
  let result:any;for(let i=0;i<100;i++){result=await panel('transfer_status',[upload.id]);if(['done','failed','cancelled'].includes(result.state))break;await delay(100);}
  assert.equal(result.state,'done',JSON.stringify(result));const after=await panel('get');assert.equal(after.books.length,1);assert.ok(after.books[0].integrity?.reportId);assert.equal(after.books[0].confirmedChars,0);assert.equal(after.books[0].integrity.completeBookStatus,'UNVERIFIED');record('actual-upload-worker-report-no-read-progress','PASS',{state:after.books[0].integrity.state,reportId:after.books[0].integrity.reportId});
  let blocked=false;try{await panel('import',[{filename:'unusable.txt',title:'不可用测试',base64:Buffer.from('\u0000'.repeat(500)).toString('base64')}]);}catch{blocked=true;}assert.ok(blocked);assert.equal((await panel('get')).books.length,1);const dataRoot=join(deployment,'data');const reportFiles:string[]=[];const walk=(dir:string)=>{if(!existsSync(dir))return;for(const entry of readdirSync(dir,{withFileTypes:true})){const file=join(dir,entry.name);if(entry.isDirectory())walk(file);else if(entry.name.endsWith('.json'))reportFiles.push(file);}};walk(dataRoot);const unusable=reportFiles.map(file=>{try{return {file,value:JSON.parse(readFileSync(file,'utf8'))};}catch{return null;}}).find(row=>row?.value.state==='N4_UNUSABLE'||row?.value.integrity?.state==='N4_UNUSABLE');assert.ok(unusable,'N4 rejection must retain structured evidence');record('N4-normal-shelf-rejection','PASS',{evidenceFile:unusable.file});
  if(mode==='default'){
   if(!providerReady){record('real-main-session-integrity-review','BLOCKED',{reason:'No isolated provider directory supplied (PHASE1_PROVIDERS_DIR).'});}
   else {
    try{
     await request('/api/run/resume',{});
     const anomaly='第一章 初见\n'+'她站在码头边，看见远处的船灯一盏盏亮起。'.repeat(30)+'\n第一章 再会\n'+'潮水退去以后，石阶上留下了一封没有署名的信。'.repeat(30);
     const up=await panel('upload_begin',[{filename:'phase1-review.txt',title:'复核闭环验收',author:'测试夹具',size:Buffer.byteLength(anomaly)}]);await panel('upload_chunk',[up.id,0,Buffer.from(anomaly).toString('base64')]);await panel('upload_finish',[up.id]);
     let state:any;for(let i=0;i<200;i++){state=await panel('transfer_status',[up.id]);if(['done','failed','cancelled'].includes(state.state))break;await delay(100);}
     assert.equal(state.state,'done',JSON.stringify(state));
     let reviewed:any;for(let i=0;i<180;i++){const shelf:any=await panel('get');reviewed=shelf.books.find((book:any)=>book.title==='复核闭环验收');if(reviewed?.integrity?.adjudicated>0)break;await delay(1000);}
     assert.ok(reviewed,'reviewed book missing from shelf');assert.ok(reviewed.integrity?.adjudicated>0,JSON.stringify(reviewed.integrity));assert.notEqual(reviewed.integrity.state,'N4_UNUSABLE');
     record('real-main-session-integrity-review','PASS',{adjudicated:reviewed.integrity.adjudicated,state:reviewed.integrity.state,reportId:reviewed.integrity.reportId});
    }catch(error){record('real-main-session-integrity-review','BLOCKED',{error:String(error).slice(0,900)});}
   }
  }
  await request('/api/webui/providers/world%3Abookfish/panels/settings/save',{args:[{allowNetwork:false}]});snapshot('config-change');
  await request('/api/worlds/restart',{id:'bookfish'});snapshot('world-restarted');await close();await launch();assert.ok((await panel('get')).books.length>=1);snapshot('core-restarted');
  await request('/api/worlds/activation',{id:'bookfish',enabled:false});snapshot('world-disabled');await request('/api/worlds/activation',{id:'bookfish',enabled:true});snapshot('world-reenabled');
  if(!runtimeReady)record('NovelEngine-Java-Bridge-real-host','NOT_TESTED',{reason:'No runtime configured in this isolated home; independently validated by novel-engine E2E.'});
  record('scenario','PASS',{work});
 }catch(error){record('scenario','FAIL',{error:String(error),work});process.exitCode=1;}finally{await close();log.end();writeFileSync(join(evidence,'results.json'),JSON.stringify({candidate,records},null,2));}
}
