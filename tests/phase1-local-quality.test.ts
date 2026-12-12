import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,readdirSync,existsSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {ZipFile} from 'yazl';
import {Library} from '../src/library.ts';import {BookTransfers} from '../src/transfers.ts';import {createHash} from 'node:crypto';import {digest} from '../src/books.ts';
let dir:string,lib:Library,tx:BookTransfers;
const novel='第一章 来信\n'+('海风吹过码头，她在邮筒旁看见一封没有署名的来信。'.repeat(35))+'\n第三章 归来\n'+('多年以后，她终于回到了故乡。'.repeat(40));
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'bookfish-phase1-local-'));lib=new Library({dataDir:dir});lib.open();tx=new BookTransfers(lib);});
afterEach(async()=>{await tx.shutdown();lib.close();rmSync(dir,{recursive:true,force:true});});
function upload(bytes:Buffer,filename='book.txt',title='来信'){const transfer=tx.begin({filename,title,size:bytes.length});for(let at=0;at<bytes.length;at+=transfer.chunkBytes)tx.chunk(transfer.id,at,bytes.subarray(at,at+transfer.chunkBytes).toString('base64'));return transfer;}
async function wait(id:string){for(let n=0;n<1000;n++){const s=tx.status(id)!;if(!['processing','committing'].includes(s.state))return s;await new Promise(r=>setTimeout(r,10));}throw Error('Worker timeout');}
async function zip(files:Array<[string,string]>){return new Promise<Buffer>((resolve,reject)=>{const z=new ZipFile(),chunks:Buffer[]=[];for(const [name,text] of files)z.addBuffer(Buffer.from(text),name);z.outputStream.on('data',(x:Buffer)=>chunks.push(x));z.outputStream.on('end',()=>resolve(Buffer.concat(chunks)));z.outputStream.on('error',reject);z.end();});}
function expectReviewed(book:ReturnType<Library['list']>[number]){expect(book.integrity?.state).toMatch(/^N[0-3]_/);expect(book.qualityReport?.document.sha256).toMatch(/^[a-f0-9]{64}$/);expect(book.qualityReport?.reviewScope).toBeTruthy();expect(book.completeness?.completeBookStatus).toBe('UNVERIFIED');expect(book.completeness?.completeBook).toBe(false);expect(book.confirmedChars).toBe(0);}
describe('Phase 1 actual local entry routing',()=>{
 it('I03 legacy finish, I04 import and I05 bytes all persist unified reports',()=>{
  const one=upload(Buffer.from(novel));tx.finish(one.id);lib.import({filename:'compat.md',title:'兼容',base64:Buffer.from(novel).toString('base64')});lib.importBytes({filename:'bytes.txt',title:'字节'},Buffer.from(novel));
  expect(lib.list()).toHaveLength(3);for(const b of lib.list())expectReviewed(b);expect(lib.status().current).toBeNull();expect(lib.selection().queue).toEqual([]);
 });
 it('I02 worker upload scans once at final Library commit and preserves original SHA',async()=>{
  const scan=vi.spyOn(lib.processor,'processDirect');const bytes=Buffer.from(novel);const transfer=upload(bytes);tx.start(transfer.id);expect((await wait(transfer.id)).state).toBe('done');expect(scan).toHaveBeenCalledTimes(1);const b=lib.list()[0];expectReviewed(b);expect(b.qualityReport?.document.sha256).toBe(digest(novel));
 });
 it('binds preflight reports to original bytes, rules and persisted report hash',()=>{
  const file=join(dir,'original.txt');writeFileSync(file,novel);const options={source:{kind:'novel_engine' as const,id:'test_source'}};const report=lib.processFile({filename:'book.txt',title:'来信'},file,options);const scan=vi.spyOn(lib.processor,'processDirect');lib.importFile({filename:'book.txt',title:'来信'},file,{...options,integrity:report});expect(scan).not.toHaveBeenCalled();
  writeFileSync(file,novel+'\n新增的尾声。');lib.importFile({filename:'book.txt',title:'来信'},file,{...options,integrity:report});expect(scan).toHaveBeenCalledTimes(1);expect(lib.list()).toHaveLength(2);
 });
 it('admits confirmed N3 as partial and keeps tri-state after reopen without reading it',()=>{
  const file=join(dir,'partial.txt');writeFileSync(file,novel);const imported=lib.importFile({filename:'partial.txt',title:'残本'},file,{observations:[{type:'catalog_partial',detail:'Source directly confirms this acquired body is a partial snapshot',confirmed:true}]});
  expect(imported.book.integrity?.state).toBe('N3_CONFIRMED_PARTIAL');expect(imported.book.completeness?.completeBookStatus).toBe('CONFIRMED_INCOMPLETE');expect(imported.book.completeness?.partial).toBe(true);lib.close();lib.open();expect(lib.list()[0].completeness?.partial).toBe(true);expect(lib.list()[0].confirmedChars).toBe(0);expect(lib.status().current).toBeNull();
 });
 it('rejects reuse when persisted report bytes have changed',()=>{
  const file=join(dir,'source.txt');writeFileSync(file,novel);const attachment=lib.processFile({filename:'book.txt',title:'来信'},file);writeFileSync(join(lib.processor.service.options.dir,attachment.summary.reportPath),'tampered');const scan=vi.spyOn(lib.processor,'processDirect');lib.importFile({filename:'book.txt',title:'来信'},file,{integrity:attachment});expect(scan).toHaveBeenCalledTimes(1);expectReviewed(lib.list()[0]);
 });
 it('keeps N4 original and report after synchronous rejection',()=>{
  const t=upload(Buffer.from([0xff]));expect(()=>tx.finish(t.id)).toThrow();expect(lib.list()).toEqual([]);const originals=join(lib.dir,'import-originals');const names=readdirSync(originals);const record=JSON.parse(readFileSync(join(originals,names.find(n=>n.endsWith('.rejection.json'))!),'utf8'));expect(record.integrity.state).toBe('N4_UNUSABLE');expect(existsSync(record.originalFile)).toBe(true);
 });
 it('keeps N4 original and report after worker rejection',async()=>{
  const t=upload(Buffer.from([0xff]));tx.start(t.id);expect((await wait(t.id)).state).toBe('failed');expect(lib.list()).toEqual([]);const originals=join(lib.dir,'import-originals');const names=readdirSync(originals);expect(names.some(n=>n.endsWith('.rejection.json'))).toBe(true);expect(names.some(n=>n.endsWith('.original'))).toBe(true);
 });
 it('records report-write failure as unavailable and never fabricates N0',()=>{
  vi.spyOn(lib.processor,'processDirect').mockImplementation(()=>{throw Error('simulated report persistence unavailable');});lib.importBytes({filename:'book.txt',title:'可读'},Buffer.from(novel));const b=lib.list()[0];expect(b.integrity).toBeUndefined();expect(b.integrityUnavailable?.available).toBe(false);expect(b.completeness?.state).toBe('UNKNOWN');expect(b.completeness?.completeBookStatus).toBe('UNVERIFIED');
 });
 it('preserves unknown state/entry fields and quality metadata through reopen and JSON/archive backup',()=>{
  const book=lib.importBytes({filename:'book.txt',title:'来信'},Buffer.from(novel)).book;lib.close();const raw=JSON.parse(readFileSync(lib.file,'utf8'));raw.futureEnvelope={flag:true};raw.books[0].futureEntry={flag:'kept'};writeFileSync(lib.file,JSON.stringify(raw));lib.open();lib.setPaused(true);let current=JSON.parse(readFileSync(lib.file,'utf8'));expect(current.futureEnvelope).toEqual({flag:true});expect(current.books[0].futureEntry).toEqual({flag:'kept'});const backup=lib.export();const archive=join(dir,'backup.bfbak');lib.writeArchive(archive);lib.clear();lib.restore(backup);expectReviewed(lib.list()[0]);expect(lib.list()[0].key).toBe(book.key);current=JSON.parse(readFileSync(lib.file,'utf8'));expect(current.futureEnvelope).toEqual({flag:true});expect(current.books[0].futureEntry).toEqual({flag:'kept'});lib.clear();lib.restoreArchive(archive);expectReviewed(lib.list()[0]);current=JSON.parse(readFileSync(lib.file,'utf8'));expect(current.books[0].futureEntry).toEqual({flag:'kept'});
 });
 it('applies hash-bound review updates without changing reading progress or accepting stale reports',()=>{
  const file=join(dir,'source.txt');writeFileSync(file,novel);const book=lib.importFile({filename:'book.txt',title:'来信'},file).book;lib.select(book.key);const task=lib.readNext();if(task.complete)throw Error('Expected unread text');lib.finish({...task,understanding:'她在码头看到来信。'});const before=lib.list()[0].confirmedChars;const next=lib.processFile({filename:'book.txt',title:'来信'},file,{observations:[{type:'catalog_partial',detail:'Direct source confirms partial snapshot',confirmed:true}]});expect(lib.updateIntegrityByReport(book.integrity!.reportId,next.summary).updated).toBe(1);expect(lib.list()[0].confirmedChars).toBe(before);expect(lib.list()[0].completeness?.partial).toBe(true);expect(lib.updateIntegrityByReport(book.integrity!.reportId,next.summary).updated).toBe(0);expect(lib.updateIntegrityByReport(next.summary.reportId,{...next.summary,reportSha256:'0'.repeat(64)}).updated).toBe(0);
 });
 it('keeps a long scanned book metadata bounded and restores evidence into an independent directory',()=>{
  const text=Array.from({length:6010},(_,i)=>`第${i+1}章 来信${i+1}\n她把信封放在码头上，望着远处的帆船。${i+1}\n`).join('');const added=lib.importBytes({filename:'long.txt',title:'长篇边界'},Buffer.from(text));expect(added.book.integrity?.unitsScanned).toBe(6010);expect(added.book.qualityReport!.units.length).toBeLessThanOrEqual(6000);expect(statSync(lib.file).size).toBeLessThan(12*1024*1024);const archive=join(dir,'independent.bfbak');lib.writeArchive(archive);const target=new Library({dataDir:join(dir,'independent')});target.open();try{target.restoreArchive(archive);const restored=target.list()[0];expect(restored.key).toBe(added.book.key);expect(restored.integrity?.reportId).toBe(added.book.integrity?.reportId);expect(restored.qualityReport!.units.length).toBeLessThanOrEqual(6000);expect(existsSync(join(target.processor.service.options.dir,restored.integrity!.reportPath))).toBe(false);expect(restored.confirmedChars).toBe(0);}finally{target.close();}
 });
 it('I09 EPUB and text PDF worker paths inspect extracted body and bind original container hash',async()=>{
  const epub=await zip([['mimetype','application/epub+zip'],['META-INF/container.xml','<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'],['book.opf','<package><metadata><title>来信</title></metadata><manifest><item id="a" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>'],['chapter.xhtml','<html><body><h1>第一章 来信</h1><p>'+novel+'</p></body></html>']]);
  const pdf=readFileSync(join(import.meta.dirname,'fixtures','sample.pdf'));
  for(const [bytes,filename,title] of [[epub,'book.epub','EPUB'],[pdf,'book.pdf','PDF']] as const){const t=upload(bytes,filename,title);tx.start(t.id);const result=await wait(t.id);expect(result.error).toBeUndefined();expect(result.state).toBe('done');const b=lib.list().find(b=>b.title===title)!;expectReviewed(b);expect(b.qualityReport?.document.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));}
 });
});
