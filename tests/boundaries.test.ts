import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeBoundaries } from '../scripts/check-boundaries.mts';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, file: string, content: string): void {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'bookfish-boundaries-'));
  tempDirs.push(root);
  write(root, 'tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', allowImportingTsExtensions: true, strict: true, noEmit: true, skipLibCheck: true, types: ['node'] },
    include: ['src/**/*.ts'],
    exclude: ['src/webui/**'],
  }));
  write(root, 'tsconfig.web.json', JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', allowImportingTsExtensions: true, strict: true, noEmit: true, skipLibCheck: true, lib: ['ES2022', 'DOM'] },
    include: ['src/webui/**/*.ts'],
  }));
  write(root, 'src/helper.ts', 'export const helper = 1;\n');
  write(root, 'src/library.ts', "import { worldValue } from './world.ts';\nexport const libraryValue = worldValue;\n");
  write(root, 'src/world.ts', "import { libraryValue } from './library.ts';\nimport { helper } from './helper.ts';\nimport { join } from 'node:path';\nexport const worldValue = libraryValue + helper;\nexport const pathValue = join;\n");
  write(root, 'src/features/journal/queries.ts', "import { libraryValue } from '../../library.ts';\nexport const query = libraryValue;\n");
  write(root, 'src/webui/client.ts', "import { readFileSync } from 'node:fs';\nexport const client = readFileSync;\n");
  write(root, 'src/webui/safe.ts', "import type { Stats } from 'node:fs';\nexport type Safe = Stats;\n");
  write(root, 'baseline.json', JSON.stringify({
    version: 1,
    files: ['src/helper.ts', 'src/library.ts', 'src/world.ts'],
    edges: [
      ['src/world.ts', 'src/library.ts'],
      ['src/world.ts', 'src/helper.ts'],
      ['src/helper.ts', 'src/world.ts'],
    ],
    cycles: [],
    runtimeCycles: [],
  }, null, 2));
  return root;
}

describe('A3 dependency boundaries', () => {
  it('passes the current package against the committed baseline', () => {
    const root = process.cwd();
    const result = analyzeBoundaries({ root, baselinePath: join(root, 'scripts', 'boundaries-baseline.json') });
    expect(result.violations).toEqual([]);
    expect(result.files.length).toBeGreaterThan(100);
    expect(result.edges.length).toBeGreaterThan(200);
    expect(result.runtimeCycles).toEqual([]);
  });

  it('flags a new legacy reverse edge, an expanded cycle and forbidden layers', () => {
    const root = fixture();
    const result = analyzeBoundaries({
      root,
      baselinePath: join(root, 'baseline.json'),
      configs: ['tsconfig.json', 'tsconfig.web.json'],
    });
    const codes = new Set(result.violations.map(item => item.code));
    expect(codes.has('new_legacy_edge')).toBe(true);
    expect(codes.has('expanded_cycle')).toBe(true);
    expect(codes.has('feature_layer_dependency')).toBe(true);
    expect(codes.has('browser_node_dependency')).toBe(true);
    expect(result.violations.some(item => item.code === 'new_legacy_edge' && item.from === 'src/library.ts' && item.to === 'src/world.ts')).toBe(true);
    expect(result.violations.some(item => item.code === 'feature_layer_dependency' && item.from === 'src/features/journal/queries.ts')).toBe(true);
  });

  it('allows a removed baseline edge but still rejects browser value imports of Node builtins', () => {
    const root = fixture();
    const result = analyzeBoundaries({
      root,
      baselinePath: join(root, 'baseline.json'),
      configs: ['tsconfig.json', 'tsconfig.web.json'],
    });
    expect(result.violations.some(item => item.from === 'src/helper.ts' && item.to === 'src/world.ts')).toBe(false);
    expect(result.violations.some(item => item.code === 'browser_node_dependency' && item.from === 'src/world.ts')).toBe(false);
    expect(result.violations.some(item => item.code === 'browser_node_dependency' && item.from === 'src/webui/client.ts')).toBe(true);
    expect(result.violations.some(item => item.code === 'browser_node_dependency' && item.from === 'src/webui/safe.ts')).toBe(false);
  });

  it('fails when the baseline is missing', () => {
    const root = fixture();
    const result = analyzeBoundaries({ root, baselinePath: join(root, 'missing.json'), configs: ['tsconfig.json'] });
    expect(result.violations.some(item => item.code === 'missing_baseline')).toBe(true);
  });
});
