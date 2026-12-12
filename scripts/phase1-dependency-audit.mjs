import { build } from 'esbuild';
import ts from 'typescript';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';

const destination = resolve(process.argv[2] ?? '../phase1-quality-release-20261212/evidence/core/dependency-closures.json');
const forbiddenPath = /(?:^|\/)(?:txt-acquisition|extension)(?:\/|$)|(?:browser-client|browser-bridge|isolated-browser|dynamic-page-channel|page-channel|provider-registry|direct-txt-jobs|direct-txt-search|search-aggregation)\.[cm]?[jt]s$/iu;
const forbiddenRuntime = /\b(?:BrowserBridge|BrowserClient|DynamicPageChannel|PageChannel|DirectTxtJobs|ProviderRegistry)\b/u;
const entries = [
  { name: 'main', file: 'src/index.ts', platform: 'node', externalPackages: true },
  { name: 'webui', file: 'src/webui/client.ts', platform: 'browser', externalPackages: false },
  { name: 'import-worker', file: 'src/import-worker.ts', platform: 'node', externalPackages: true },
  { name: 'zip-worker', file: 'src/novel-runtime/zip-worker.ts', platform: 'node', externalPackages: false },
];
const closures = [];
for (const entry of entries) {
  const result = await build({ entryPoints: [entry.file], bundle: true, write: false, metafile: true, format: 'esm', platform: entry.platform, target: entry.platform === 'node' ? 'node22' : 'es2022', outfile: '.phase1-audit-output.mjs', ...(entry.externalPackages ? { packages: 'external' } : {}) });
  const runtimeFiles = Object.keys(result.metafile.inputs).sort();
  const typeOnlyReferences = [], violations = [];
  const runtimeInputs = [];
  for (const file of runtimeFiles) {
    const source = await readFile(file, 'utf8');
    const syntax = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    for (const statement of syntax.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
      const clause = statement.importClause;
      const typeOnly = clause.isTypeOnly || (!clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.every(element => element.isTypeOnly));
      if (typeOnly) typeOnlyReferences.push({ from: file, to: statement.moduleSpecifier.text });
    }
    const normalized = file.replaceAll('\\', '/');
    if (forbiddenPath.test(normalized)) violations.push({ file, reason: 'forbidden_runtime_module' });
    runtimeInputs.push({ file, bytes: Buffer.byteLength(source), sha256: createHash('sha256').update(source).digest('hex') });
  }
  for (const output of result.outputFiles) if (forbiddenRuntime.test(output.text)) violations.push({ file: entry.file, reason: 'forbidden_runtime_symbol_in_emitted_bundle' });
  const externalImports = [...new Set(Object.values(result.metafile.outputs).flatMap(output => output.imports.filter(item => item.external).map(item => item.path)))].sort();
  closures.push({ name: entry.name, entry: entry.file, verdict: violations.length ? 'FAIL' : 'PASS', runtimeInputs, typeOnlyReferences, externalImports, violations, metafile: result.metafile });
}
const report = { generatedAt: new Date().toISOString(), methodology: 'Actual esbuild bundle metafiles, matching production package externalization; AST type-only references listed separately. Ordinary WebUI/DOM use is permitted. External npm/node dependencies are enumerated, not falsely claimed to be bundled.', verdict: closures.every(item => item.verdict === 'PASS') ? 'PASS' : 'FAIL', closures };
await mkdir(dirname(destination), { recursive: true }); await writeFile(destination, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ verdict: report.verdict, evidence: destination, closures: closures.map(({ name, verdict, runtimeInputs, typeOnlyReferences, externalImports, violations }) => ({ name, verdict, runtimeInputCount: runtimeInputs.length, typeOnlyReferenceCount: typeOnlyReferences.length, externalImports, violations })) }, null, 2));
if (report.verdict !== 'PASS') process.exitCode = 1;
