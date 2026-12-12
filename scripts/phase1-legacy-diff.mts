/**
 * Differential evidence for WP4: the retired legacy gate vs the unified N0–N4
 * state. Legacy code lives only in tests/fixtures and never runs in production.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assessAdmission } from '../src/content-processing/admission.ts';
import { verifyDirectText, verifyUnusableSource } from '../src/content-integrity/adapters.ts';
import { composeValidatedText } from '../src/novel-text.ts';
import { assessNovelDownload, type CatalogChapter, type DownloadChapterFile } from '../tests/fixtures/legacy-novel-integrity.ts';

const destination = resolve(process.argv[2] ?? 'docs/phase1/evidence');
mkdirSync(destination, { recursive: true });
const identity = { title: '海边的信', author: '小鱼', sourceId: 5, sourceName: '笔尖中文', bookUrl: 'https://www.biquge365.net/book/1/' };
const catalog = (count: number, title: (n: number) => string = n => `第${n}章 海边来信`): CatalogChapter[] =>
  Array.from({ length: count }, (_, index) => ({ order: index + 1, title: title(index + 1), url: `https://www.biquge365.net/chapter/1/${index + 1}.html` }));
const body = (order: number, text = `第${order}天，海风吹过码头，她把一封没有署名的信放进抽屉。`) => text.repeat(40);
const files = (count: number, text: (order: number) => string = order => body(order)): DownloadChapterFile[] =>
  catalog(count).map(chapter => ({ order: chapter.order, title: chapter.title, text: `${chapter.title}\n\n${text(chapter.order)}` }));
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const source = { kind: 'novel_engine' as const, id: '5', declaredTitle: identity.title, declaredAuthor: identity.author, declaredChapters: 3 };

function newState(text: string, options: { catalogFacts?: Record<string, unknown>; observations?: Array<Record<string, unknown>>; unusable?: string } = {}) {
  if (options.unusable) {
    const report = verifyUnusableSource({ source, sha256: sha(text), bytes: Buffer.byteLength(text), reason: options.unusable });
    return { state: report.state, completeBookStatus: report.completeBookStatus, admission: assessAdmission({ state: report.state, completeBookStatus: report.completeBookStatus }), anomalyTypes: report.anomalies.map(item => item.type) };
  }
  const result = verifyDirectText({
    source, text, sha256: sha(text), bytes: Buffer.byteLength(text),
    ...(options.catalogFacts ? { catalog: options.catalogFacts as never } : {}),
    ...(options.observations ? { observations: options.observations as never } : {}),
  });
  return { state: result.report.state, completeBookStatus: result.report.completeBookStatus, admission: assessAdmission({ state: result.report.state, completeBookStatus: result.report.completeBookStatus }), anomalyTypes: result.report.anomalies.map(item => item.type) };
}

const normalCatalog = catalog(3);
const normalFiles = files(3);
const normalText = composeValidatedText(identity, normalFiles.map(file => ({ order: file.order, title: file.title, text: file.text })));
const missingFiles = normalFiles.slice(0, 2);
const missingText = composeValidatedText(identity, missingFiles.map(file => ({ order: file.order, title: file.title, text: file.text })));
const duplicateFiles = files(3, order => order === 2 ? body(1) : body(order));
const duplicateText = composeValidatedText(identity, duplicateFiles.map(file => ({ order: file.order, title: file.title, text: file.text })));
const shortFiles = files(3, order => order === 2 ? '她回来了。' : body(order));
const shortText = composeValidatedText(identity, shortFiles.map(file => ({ order: file.order, title: file.title, text: file.text })));
const emptyText = composeValidatedText(identity, files(3, () => ''));
const changedCatalog = catalog(3, n => n === 3 ? '第3章 改版标题' : `第${n}章 海边来信`);

const cases = [
  { id: 'normal', description: '完整目录与三章可读正文', legacy: assessNovelDownload({ book: identity, catalog: normalCatalog, files: normalFiles }), next: newState(normalText, { catalogFacts: { present: true, entries: 3, declaredChapters: 3, partial: false } }) },
  { id: 'missing-chapter', description: '目录三章只取得两章正文', legacy: assessNovelDownload({ book: identity, catalog: normalCatalog, files: missingFiles }), next: newState(missingText, { catalogFacts: { present: true, entries: 2, declaredChapters: 3, partial: true, missingNumbers: 1 }, observations: [{ type: 'missing_chapter_number', detail: 'Source catalog entry 3 has no acquired body', confirmed: true, chapterNumber: 3 }] }) },
  { id: 'duplicate-number', description: '两章使用相同章节号且正文不同', legacy: assessNovelDownload({ book: identity, catalog: normalCatalog, files: files(3, order => order === 2 ? body(1) : body(order)) }), next: newState(duplicateText, { catalogFacts: { present: true, entries: 3, declaredChapters: 3, partial: false, conflicts: 1 } }) },
  { id: 'catalog-changed', description: '获取后来源目录标题发生变化', legacy: assessNovelDownload({ book: identity, catalog: normalCatalog, files: normalFiles, catalogAfter: changedCatalog }), next: newState(normalText, { catalogFacts: { present: true, entries: 3, declaredChapters: 3, partial: true }, observations: [{ type: 'catalog_partial', detail: 'Source catalog changed after acquisition; completeness remains unverified', confirmed: false }] }) },
  { id: 'short-chapter', description: '一章正文明显过短', legacy: assessNovelDownload({ book: identity, catalog: normalCatalog, files: shortFiles }), next: newState(shortText, { catalogFacts: { present: true, entries: 3, declaredChapters: 3, partial: false } }) },
  { id: 'unusable', description: '所有章节正文为空', legacy: assessNovelDownload({ book: identity, catalog: normalCatalog, files: files(3, () => '') }), next: newState(emptyText, { unusable: 'All acquired chapter bodies are empty' }) },
].map(item => ({
  id: item.id,
  description: item.description,
  legacy: { complete: item.legacy.complete, issueCodes: item.legacy.issues.map(issue => issue.code), warningCodes: item.legacy.warnings.map(issue => issue.code) },
  unified: item.next,
  changed: item.legacy.complete !== item.next.admission.importable || (item.legacy.complete && item.next.state === 'N4_UNUSABLE'),
}));

const report = { generatedAt: new Date().toISOString(), legacySource: 'tests/fixtures/legacy-novel-integrity.ts (historical differential only)', cases };
writeFileSync(join(destination, 'legacy-diff.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(cases.map(item => ({ id: item.id, legacy: item.legacy.complete, state: item.unified.state, importable: item.unified.admission.importable, legacyIssues: item.legacy.issueCodes, newAnomalies: item.unified.anomalyTypes })), null, 2));
