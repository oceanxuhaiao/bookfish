/**
 * A3 dependency boundary check.
 *
 * Builds the module graph from the TypeScript compiler API for both tsconfigs
 * (server and browser), resolving aliases and extensions to real files. The
 * baseline stores the legacy file set, internal edges and strongly connected
 * components. New edges between legacy files, expanded cycles, browser Node
 * dependencies and forbidden layer directions fail the check. Removed edges
 * are allowed; the baseline is never extended automatically.
 *
 * Usage:
 *   node --import tsx scripts/check-boundaries.mts
 *   node --import tsx scripts/check-boundaries.mts --write-baseline   (first run only)
 *   node --import tsx scripts/check-boundaries.mts --json
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(HERE, '..');

export interface BoundaryViolation {
  code: 'new_legacy_edge' | 'expanded_cycle' | 'new_runtime_cycle' | 'browser_node_dependency'
    | 'webui_runtime_dependency' | 'feature_layer_dependency' | 'storage_layer_dependency'
    | 'host_layer_dependency' | 'diagnostics_layer_dependency' | 'cross_feature_private_import'
    | 'import_policy_violation' | 'baseline_would_grow' | 'unresolved_relative' | 'missing_baseline';
  detail: string;
  from?: string;
  to?: string;
}

export interface BoundaryResult {
  files: string[];
  edges: Array<[string, string]>;
  runtimeEdges: Array<[string, string]>;
  cycles: string[][];
  runtimeCycles: string[][];
  violations: BoundaryViolation[];
  dynamicImports: Array<{ file: string; line: number; kind: string }>;
  warnings: string[];
}

interface ImportRecord {
  from: string;
  to?: string;
  builtin?: string;
  spec: string;
  line: number;
  typeOnly: boolean;
  program: 'node' | 'web';
  dynamic?: string;
  unresolved?: boolean;
}

interface Baseline {
  version: 1;
  files: string[];
  edges: Array<[string, string]>;
  cycles: string[][];
  runtimeCycles: string[][];
}

const RUNTIME_SERVER = [
  'src/library.ts', 'src/world.ts', 'src/scheduler.ts', 'src/sharing.ts', 'src/review-flow.ts',
  'src/selection.ts', 'src/novel-fetch.ts', 'src/novel-engine.ts', 'src/serial-sync.ts',
  'src/serial-scheduler.ts', 'src/import-batches.ts', 'src/transfers.ts', 'src/sources.ts',
  'src/source-http.ts', 'src/history.ts', 'src/book-storage.ts', 'src/writer-lock.ts',
  'src/import-worker.ts', 'src/import-job.ts', 'src/stream-import.ts', 'src/help-center.ts',
  'src/help-store.ts',
];
const RUNTIME_SERVER_PREFIX = [
  'src/content-processing/', 'src/content-integrity/', 'src/story/', 'src/voice/', 'src/novel-runtime/',
];
const FEATURE_FORBIDDEN = ['src/world.ts', 'src/library.ts', 'src/webui/', 'src/host/', 'src/storage/'];
const STORAGE_FORBIDDEN = [
  'src/features/', 'src/webui/', 'src/world.ts', 'src/host/',
  'src/scheduler.ts', 'src/selection.ts', 'src/sharing.ts', 'src/review-flow.ts',
  'src/novel-fetch.ts', 'src/sources.ts', 'src/voice/', 'src/story/',
  'src/import-batches.ts', 'src/import-batch.ts', 'src/content-integrity/',
];
const HOST_FORBIDDEN = ['src/webui/'];
const DIAGNOSTICS_FORBIDDEN = ['src/features/', 'src/storage/', 'src/host/', 'src/webui/', 'src/world.ts', 'src/library.ts'];

function posix(path: string): string {
  return path.split(sep).join('/');
}

function relativeFile(root: string, file: string): string {
  return posix(relative(root, file));
}

function under(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep));
}

function isBuiltin(spec: string): boolean {
  if (spec.startsWith('node:')) return true;
  const base = spec.split('/')[0] ?? spec;
  return builtinModules.includes(spec) || builtinModules.includes(base);
}

function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  const bindings = clause.namedBindings;
  if (!bindings) return false;
  if (ts.isNamespaceImport(bindings)) return false;
  return bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly);
}

function collectImports(source: ts.SourceFile): Array<{ spec?: string; dynamic?: string; line: number; typeOnly: boolean }> {
  const records: Array<{ spec?: string; dynamic?: string; line: number; typeOnly: boolean }> = [];
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      records.push({ spec: node.moduleSpecifier.text, line: lineOf(node), typeOnly: isTypeOnlyImport(node) });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      records.push({ spec: node.moduleSpecifier.text, line: lineOf(node), typeOnly: node.isTypeOnly });
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression)) {
      records.push({ spec: node.moduleReference.expression.text, line: lineOf(node), typeOnly: false });
    } else if (ts.isCallExpression(node)) {
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (isImport || isRequire) {
        const argument = node.arguments[0];
        if (argument && ts.isStringLiteralLike(argument)) {
          records.push({ spec: argument.text, line: lineOf(node), typeOnly: false });
        } else {
          records.push({ dynamic: isImport ? 'import()' : 'require()', line: lineOf(node), typeOnly: false });
        }
      }
    } else if (ts.isImportTypeNode(node)) {
      if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        records.push({ spec: node.argument.literal.text, line: lineOf(node), typeOnly: true });
      } else {
        records.push({ dynamic: 'import type', line: lineOf(node), typeOnly: true });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return records;
}

function loadProgram(root: string, configName: string): { program: ts.Program; options: ts.CompilerOptions; rootNames: Set<string> } {
  const configPath = join(root, configName);
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) {
    throw new Error(`Cannot read ${configName}: ${ts.flattenDiagnosticMessageText(read.error.messageText, '\n')}`);
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, root, undefined, configPath);
  const options: ts.CompilerOptions = { ...parsed.options, noEmit: true, skipLibCheck: true };
  return {
    program: ts.createProgram({ rootNames: parsed.fileNames, options }),
    options,
    rootNames: new Set(parsed.fileNames.map(file => resolve(file))),
  };
}

function collectProgram(root: string, label: 'node' | 'web', configName: string, records: ImportRecord[], browsers: Set<string>, allFiles: Set<string>): void {
  const { program, options, rootNames } = loadProgram(root, configName);
  const srcRoot = join(root, 'src');
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || !under(srcRoot, source.fileName)) continue;
    const from = relativeFile(root, source.fileName);
    allFiles.add(from);
    // Only files listed by this tsconfig are browser entry points. Dependencies
    // pulled in by tests are not part of the browser value graph.
    if (label === 'web' && rootNames.has(resolve(source.fileName))) browsers.add(from);
    for (const item of collectImports(source)) {
      if (item.dynamic) {
        records.push({ from, spec: item.dynamic, line: item.line, typeOnly: item.typeOnly, program: label, dynamic: item.dynamic });
        continue;
      }
      const spec = item.spec!;
      if (isBuiltin(spec)) {
        records.push({ from, builtin: spec, spec, line: item.line, typeOnly: item.typeOnly, program: label });
        continue;
      }
      const resolved = ts.resolveModuleName(spec, source.fileName, options, ts.sys).resolvedModule?.resolvedFileName;
      if (!resolved) {
        if (spec.startsWith('.')) records.push({ from, spec, line: item.line, typeOnly: item.typeOnly, program: label, unresolved: true });
        continue;
      }
      if (!under(srcRoot, resolved) || resolved.endsWith('.d.ts')) continue;
      records.push({ from, to: relativeFile(root, resolved), spec, line: item.line, typeOnly: item.typeOnly, program: label });
    }
  }
}

function strongComponents(nodes: string[], edges: Array<[string, string]>): string[][] {
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node, []);
  for (const [from, to] of edges) {
    if (adjacency.has(from) && adjacency.has(to)) adjacency.get(from)!.push(to);
  }
  let index = 0;
  const stack: string[] = [];
  const onStack = new Set<string>();
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const result: string[][] = [];
  const connect = (node: string): void => {
    indices.set(node, index);
    low.set(node, index);
    index++;
    stack.push(node);
    onStack.add(node);
    for (const next of adjacency.get(node) ?? []) {
      if (!indices.has(next)) {
        connect(next);
        low.set(node, Math.min(low.get(node)!, low.get(next)!));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node)!, indices.get(next)!));
      }
    }
    if (low.get(node) === indices.get(node)) {
      const component: string[] = [];
      for (;;) {
        const item = stack.pop()!;
        onStack.delete(item);
        component.push(item);
        if (item === node) break;
      }
      if (component.length > 1) result.push(component.sort());
    }
  };
  for (const node of nodes) if (!indices.has(node)) connect(node);
  return result.sort((a, b) => a.join('\u0000').localeCompare(b.join('\u0000')));
}

function uniqueEdges(records: ImportRecord[], valueOnly: boolean): Array<[string, string]> {
  const seen = new Map<string, [string, string]>();
  for (const record of records) {
    if (!record.to) continue;
    if (valueOnly && record.typeOnly) continue;
    seen.set(`${record.from}\u0000${record.to}`, [record.from, record.to]);
  }
  return [...seen.values()].sort((a, b) => `${a[0]}\u0000${a[1]}`.localeCompare(`${b[0]}\u0000${b[1]}`));
}

function startsWithAny(file: string, prefixes: string[]): string | undefined {
  return prefixes.find(prefix => file === prefix || file.startsWith(prefix));
}

function isRuntimeServer(file: string): boolean {
  return RUNTIME_SERVER.includes(file) || startsWithAny(file, RUNTIME_SERVER_PREFIX) !== undefined;
}

function featureDomain(file: string): string | undefined {
  return /^src\/features\/([^/]+)\//u.exec(file)?.[1];
}

function browserNodeViolations(records: ImportRecord[], browsers: Set<string>): BoundaryViolation[] {
  const valueEdges = records.filter(record => !record.typeOnly && record.to);
  const adjacency = new Map<string, string[]>();
  for (const record of valueEdges) {
    const list = adjacency.get(record.from) ?? [];
    list.push(record.to!);
    adjacency.set(record.from, list);
  }
  const reachable = new Set<string>();
  const queue = [...browsers];
  while (queue.length) {
    const file = queue.shift()!;
    if (reachable.has(file)) continue;
    reachable.add(file);
    for (const next of adjacency.get(file) ?? []) if (!reachable.has(next)) queue.push(next);
  }
  const violations: BoundaryViolation[] = [];
  for (const record of records) {
    if (!record.builtin || record.typeOnly) continue;
    if (!reachable.has(record.from)) continue;
    violations.push({ code: 'browser_node_dependency', from: record.from, detail: `${record.from}:${record.line} imports Node builtin "${record.builtin}" through the browser value graph` });
  }
  return violations;
}

function layerViolations(records: ImportRecord[]): BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];
  for (const record of records) {
    if ((record.from === 'src/import-batch.ts' || record.from.startsWith('src/features/imports/'))
      && record.builtin && ['node:fs', 'node:child_process', 'node:worker_threads'].includes(record.builtin)) {
      violations.push({ code: 'import_policy_violation', from: record.from, detail: `${record.from}:${record.line} must stay pure scheduling and must not own files/workers` });
    }
  }
  for (const record of records) {
    if (!record.to) continue;
    const from = record.from;
    const to = record.to;
    if (from.startsWith('src/webui/')) {
      if (!record.typeOnly && isRuntimeServer(to)) {
        violations.push({ code: 'webui_runtime_dependency', from, to, detail: `${from}:${record.line} imports runtime module ${to} as a value; WebUI may use browser-safe types only` });
      }
      if (!record.typeOnly && (to.startsWith('src/features/') && /(commands|ports)\.ts$/.test(to))) {
        violations.push({ code: 'webui_runtime_dependency', from, to, detail: `${from}:${record.line} imports a feature command/port as a value` });
      }
    }
    if (from.startsWith('src/features/')) {
      const hit = startsWithAny(to, FEATURE_FORBIDDEN);
      if (hit) violations.push({ code: 'feature_layer_dependency', from, to, detail: `${from}:${record.line} imports ${hit} from a feature module` });
      const fromDomain = featureDomain(from), toDomain = featureDomain(to);
      if (fromDomain && toDomain && fromDomain !== toDomain && !to.endsWith('/index.ts')) {
        violations.push({ code: 'cross_feature_private_import', from, to, detail: `${from}:${record.line} deep-imports ${toDomain} private path; use src/features/${toDomain}/index.ts` });
      }
    }
    if (from === 'src/import-batch.ts' || from.startsWith('src/features/imports/')) {
      const forbiddenFile = /(?:^|\/)(?:import-job|import-worker|import-batches)\.ts$/u.test(to);
      if (forbiddenFile) {
        violations.push({ code: 'import_policy_violation', from, to, detail: `${from}:${record.line} must stay pure scheduling and must not own files/workers` });
      }
    }
    if (from.startsWith('src/storage/')) {
      const hit = startsWithAny(to, STORAGE_FORBIDDEN);
      if (hit) violations.push({ code: 'storage_layer_dependency', from, to, detail: `${from}:${record.line} imports ${hit} from storage` });
    }
    if (from.startsWith('src/host/')) {
      const hit = startsWithAny(to, HOST_FORBIDDEN);
      if (hit) violations.push({ code: 'host_layer_dependency', from, to, detail: `${from}:${record.line} imports ${hit} from host` });
    }
    if (from.startsWith('src/diagnostics/')) {
      const hit = startsWithAny(to, DIAGNOSTICS_FORBIDDEN);
      if (hit) violations.push({ code: 'diagnostics_layer_dependency', from, to, detail: `${from}:${record.line} imports ${hit} from diagnostics` });
    }
  }
  return violations;
}

function cycleViolations(current: string[][], baseline: Baseline, kind: 'all' | 'runtime'): BoundaryViolation[] {
  const stored = kind === 'all' ? baseline.cycles : baseline.runtimeCycles;
  const cycleOf = new Map<string, number>();
  stored.forEach((cycle, index) => { for (const file of cycle) cycleOf.set(file, index); });
  const violations: BoundaryViolation[] = [];
  for (const cycle of current) {
    const ids = new Set(cycle.map(file => cycleOf.get(file) ?? -1));
    if (ids.size === 1 && !ids.has(-1)) {
      const id = [...ids][0]!;
      if (cycle.length <= stored[id]!.length) continue;
    }
    violations.push({
      code: kind === 'all' ? 'expanded_cycle' : 'new_runtime_cycle',
      detail: `strongly connected component changed or grew: ${cycle.join(', ')}`,
      from: cycle[0],
      to: cycle[cycle.length - 1],
    });
  }
  return violations;
}

export function analyzeBoundaries(options: { root?: string; baselinePath?: string; configs?: string[]; writeBaseline?: boolean; pruneBaseline?: boolean } = {}): BoundaryResult {
  const root = options.root ?? PACKAGE_ROOT;
  const configs = options.configs ?? ['tsconfig.json', 'tsconfig.web.json'];
  const records: ImportRecord[] = [];
  const browsers = new Set<string>();
  const allFiles = new Set<string>();
  for (const config of configs) {
    const label: 'node' | 'web' = config.includes('web') ? 'web' : 'node';
    collectProgram(root, label, config, records, browsers, allFiles);
  }

  const files = [...allFiles].sort();
  const edges = uniqueEdges(records, false);
  const runtimeEdges = uniqueEdges(records, true);
  const cycles = strongComponents(files, edges);
  const runtimeCycles = strongComponents(files, runtimeEdges);
  const dynamicImports = records.filter(record => record.dynamic).map(record => ({ file: record.from, line: record.line, kind: record.dynamic! }));
  const warnings = records.filter(record => record.unresolved).map(record => `${record.from}:${record.line} cannot resolve relative import "${record.spec}"`);

  const baselinePath = options.baselinePath ?? join(root, 'scripts', 'boundaries-baseline.json');
  const violations: BoundaryViolation[] = [];

  if (options.writeBaseline) {
    if (existsSync(baselinePath)) {
      violations.push({ code: 'missing_baseline', detail: `baseline already exists at ${relativeFile(root, baselinePath)}; it may only shrink, so edit it manually` });
      return { files, edges, runtimeEdges, cycles, runtimeCycles, violations, dynamicImports, warnings };
    }
    const payload: Baseline = { version: 1, files, edges, cycles, runtimeCycles };
    writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return { files, edges, runtimeEdges, cycles, runtimeCycles, violations, dynamicImports, warnings };
  }

  if (!existsSync(baselinePath)) {
    violations.push({ code: 'missing_baseline', detail: `missing ${relativeFile(root, baselinePath)}; run with --write-baseline once` });
  } else if (options.pruneBaseline) {
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;
    const baselineFiles = new Set(baseline.files);
    const baselineEdges = new Set(baseline.edges.map(([from, to]) => `${from}\u0000${to}`));
    const currentLegacy = edges.filter(([from, to]) => baselineFiles.has(from) && baselineFiles.has(to));
    const currentKeys = new Set(currentLegacy.map(([from, to]) => `${from}\u0000${to}`));
    const added = currentLegacy.filter(([from, to]) => !baselineEdges.has(`${from}\u0000${to}`));
    if (added.length) {
      violations.push({ code: 'baseline_would_grow', detail: `refusing to add legacy edges: ${added.map(([from, to]) => `${from} -> ${to}`).join(', ')}` });
    }
    const currentLegacyCycles = cycles.filter(cycle => cycle.every(file => baselineFiles.has(file)));
    const expanded = currentLegacyCycles.filter(cycle => !baseline.cycles.some(base => cycle.every(file => base.includes(file))));
    if (expanded.length) {
      violations.push({ code: 'baseline_would_grow', detail: `refusing to add or expand cycles: ${expanded.map(cycle => cycle.join(', ')).join(' | ')}` });
    }
    const currentLegacyRuntime = runtimeCycles.filter(cycle => cycle.every(file => baselineFiles.has(file)));
    const expandedRuntime = currentLegacyRuntime.filter(cycle => !baseline.runtimeCycles.some(base => cycle.every(file => base.includes(file))));
    if (expandedRuntime.length) {
      violations.push({ code: 'baseline_would_grow', detail: `refusing to add runtime cycles: ${expandedRuntime.map(cycle => cycle.join(', ')).join(' | ')}` });
    }
    if (!added.length && !expanded.length && !expandedRuntime.length) {
      const keptEdges = baseline.edges.filter(([from, to]) => currentKeys.has(`${from}\u0000${to}`));
      const payload: Baseline = { version: 1, files: baseline.files, edges: keptEdges, cycles: currentLegacyCycles, runtimeCycles: currentLegacyRuntime };
      writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    }
  } else {
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;
    const baselineFiles = new Set(baseline.files);
    const baselineEdges = new Set(baseline.edges.map(([from, to]) => `${from}\u0000${to}`));
    for (const [from, to] of edges) {
      if (!baselineFiles.has(from) || !baselineFiles.has(to)) continue;
      if (!baselineEdges.has(`${from}\u0000${to}`)) {
        violations.push({ code: 'new_legacy_edge', from, to, detail: `${from} -> ${to} is a new edge between legacy files` });
      }
    }
    violations.push(...cycleViolations(cycles, baseline, 'all'));
    violations.push(...cycleViolations(runtimeCycles, baseline, 'runtime'));
  }

  violations.push(...browserNodeViolations(records, browsers));
  violations.push(...layerViolations(records));
  return { files, edges, runtimeEdges, cycles, runtimeCycles, violations, dynamicImports, warnings };
}

function isMain(): boolean {
  const entry = process.argv[1] ? resolve(process.argv[1]) : '';
  return entry === resolve(fileURLToPath(import.meta.url));
}

if (isMain()) {
  const args = process.argv.slice(2);
  const rootIndex = args.indexOf('--root');
  const root = rootIndex >= 0 ? resolve(args[rootIndex + 1] ?? PACKAGE_ROOT) : PACKAGE_ROOT;
  const baselineIndex = args.indexOf('--baseline');
  const baselinePath = baselineIndex >= 0 ? resolve(args[baselineIndex + 1] ?? '') : undefined;
  const writeBaseline = args.includes('--write-baseline');
  const pruneBaseline = args.includes('--prune-baseline');
  const result = analyzeBoundaries({ root, baselinePath, writeBaseline, pruneBaseline });
  if (args.includes('--json')) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    console.log(`boundaries: files=${result.files.length} edges=${result.edges.length} runtimeEdges=${result.runtimeEdges.length} cycles=${result.cycles.length} runtimeCycles=${result.runtimeCycles.length}`);
    if (result.dynamicImports.length) {
      console.log(`dynamic imports (verify manually, ${result.dynamicImports.length}):`);
      for (const item of result.dynamicImports) console.log(`  ${item.file}:${item.line} ${item.kind}`);
    }
    for (const warning of result.warnings) console.log(`warning: ${warning}`);
    for (const violation of result.violations) console.log(`VIOLATION ${violation.code}: ${violation.detail}`);
    console.log(result.violations.length ? `FAILED: ${result.violations.length} boundary violation(s)` : 'boundaries ok');
  }
  process.exit(result.violations.length ? 1 : 0);
}
