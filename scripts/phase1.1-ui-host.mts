/** Isolated Core with real WebUI for manual/browser Phase 1.1 shelf inspection. */
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const candidate = resolve(process.argv[2] ?? '');
const evidence = resolve(process.argv[3] ?? '');
const app = resolve(process.env.PHASE1_CORE_APP ?? 'E:/zcdfy/Coopanion/resources/app');
assert.ok(candidate && existsSync(join(candidate, 'package.json')), 'usage: phase1.1-ui-host.mts <unpacked-candidate> <evidence-dir>');
mkdirSync(evidence, { recursive: true });
const work = join(evidence, 'ui-' + randomUUID()), home = join(work, 'home'), deployment = join(home, 'companion'), extensions = join(work, 'extensions');
mkdirSync(deployment, { recursive: true }); mkdirSync(join(extensions, 'node_modules'), { recursive: true });
writeFileSync(join(deployment, 'deployment.json'), JSON.stringify({ bot: 'cormini' }));
writeFileSync(join(deployment, 'guide.json'), JSON.stringify({ done: true }));
writeFileSync(join(deployment, 'config.json'), JSON.stringify({
  displayName: 'BookFish Phase 1.1 UI acceptance', language: 'zh', providerSchemaVersion: 3, activeProvider: '',
  web: { port: 0 }, tick: { intervalMinutes: null }, companion: { telemetry: false, autoUpdate: false },
  worlds: { 'desktop-pet': { enabled: false }, coopanion: { enabled: false }, bookfish: { enabled: true, automaticReading: false, automaticSharing: false, automaticReview: false, autonomousAcquisition: false, realRoutineEnabled: false, allowNetwork: false, storyMemoryEnabled: false } },
}));
writeFileSync(join(extensions, 'package.json'), JSON.stringify({ name: 'phase1.1-ui-isolated', private: true, dependencies: { 'cortico-world-bookfish': 'link:' + candidate.replaceAll('\\', '/') } }));
symlinkSync(candidate, join(extensions, 'node_modules', 'cortico-world-bookfish'), 'junction');
const env: NodeJS.ProcessEnv = {};
for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'COMSPEC']) if (process.env[name]) env[name] = process.env[name];
Object.assign(env, { CORTICO_HOME: home, CORTICO_EXTENSIONS_DIR: extensions, CORTICO_START_PAUSED: '1', CORTICO_LANGUAGE: 'zh', COOPANION_VERSION: JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version });
const log = createWriteStream(join(work, 'core.log'));
const child = fork(join(app, 'core', 'boot.ts'), [], { cwd: app, env, windowsHide: true, execArgv: ['--import', pathToFileURL(join(app, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
child.stdout!.pipe(log, { end: false }); child.stderr!.pipe(log, { end: false });
const ready = await new Promise<any>((ok, no) => {
  const timer = setTimeout(() => { child.kill('SIGKILL'); no(new Error('Core readiness timeout')); }, 45_000);
  child.on('message', (message: any) => { if (message?.type === 'companion:ready') { clearTimeout(timer); ok(message); } });
  child.once('exit', (code, signal) => { clearTimeout(timer); no(new Error('Core exited ' + code + '/' + signal)); });
});
const base = 'http://127.0.0.1:' + ready.port;
const delay = (ms: number) => new Promise(resolveDelay => setTimeout(resolveDelay, ms));
for (let i = 0; i < 200; i++) {
  try { const worlds: any = await request('/api/worlds'); if (worlds.worlds?.some((world: any) => world.id === 'bookfish' && world.status === 'active')) break; } catch {}
  await delay(100);
}
async function request(path: string, body?: unknown) {
  const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', origin: base }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
  const value: any = await response.json();
  if (!response.ok) throw new Error(path + ' ' + response.status + ' ' + JSON.stringify(value));
  return value;
}
const panel = (method: string, args: unknown[] = []) => request('/api/webui/providers/world%3Abookfish/panels/shelf/' + method, { args });
const long = (label: string) => `${label}。`.repeat(120);
const books: Array<[string, string]> = [
  ['ui-N0.txt', `第一章 初见\n${long('海风吹过码头')}\n第二章 来信\n${long('她把信放进抽屉')}\n第三章 归途\n${long('船灯在远处亮起')}`],
  ['ui-N2.txt', `第一章 初见\n${long('海风吹过码头')}\n第一章 另一版\n${long('潮水退去以后石阶上留下了信')}\n第三章 归途\n${long('船灯在远处亮起')}`],
  ['ui-N3.txt', `第一章 初见\n${long('海风吹过码头')}\n第二章 重影\n${long('海风吹过码头')}\n第三章 归途\n${long('船灯在远处亮起')}`],
];
for (const [filename, text] of books) {
  const upload = await panel('upload_begin', [{ filename, title: filename, author: '测试夹具', size: Buffer.byteLength(text) }]);
  await panel('upload_chunk', [upload.id, 0, Buffer.from(text).toString('base64')]);
  await panel('upload_finish', [upload.id]);
  for (let i = 0; i < 100; i++) { const state: any = await panel('transfer_status', [upload.id]); if (['done', 'failed', 'cancelled'].includes(state.state)) { if (state.state !== 'done') throw new Error(filename + ': ' + JSON.stringify(state)); break; } await new Promise(r => setTimeout(r, 100)); }
}
const shelf: any = await panel('get');
writeFileSync(join(evidence, 'ui-books.json'), JSON.stringify(shelf.books.map((book: any) => ({ title: book.title, integrity: book.integrity, completeness: book.completeness, unavailable: book.integrityUnavailable })), null, 2));
writeFileSync(join(evidence, 'ui-url.txt'), `${base}/#/provider/world%3Abookfish/shelf\n`);
console.log(JSON.stringify({ url: `${base}/#/provider/world%3Abookfish/shelf`, work, books: shelf.books.length }));
const hold = Number(process.env.PHASE1_UI_HOLD_MS ?? 600_000);
await new Promise(r => setTimeout(r, hold));
if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.send({ type: 'companion:shutdown' }); await exited; }
log.end();
