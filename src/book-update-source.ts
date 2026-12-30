import { readFile } from 'node:fs/promises';
import { parseEpub } from './epub.ts';
import { parsePdf } from './pdf.ts';
import { decodeFileBestEffort } from './stream-import.ts';

export type UpdateSourceFormat = 'txt' | 'md' | 'epub' | 'pdf';

const SUPPORTED = /\.(txt|md|epub|pdf)$/iu;

/** Return the supported update format, or undefined for a non-book file. */
export function updateSourceFormat(filename: string): UpdateSourceFormat | undefined {
  const match = SUPPORTED.exec(filename.trim());
  return match?.[1]?.toLowerCase() as UpdateSourceFormat | undefined;
}

/**
 * Extract the same readable text the normal local importer would obtain from a
 * TXT, Markdown, EPUB or text-layer PDF. EPUB/PDF conversion is intentionally
 * delegated to the existing import parsers; no second chapter/body parser is
 * introduced here.
 */
export async function extractUpdateSource(file: string, filename: string): Promise<{ text: string; format: UpdateSourceFormat }> {
  const format = updateSourceFormat(filename);
  if (!format) throw new Error('Only .txt, .md, .epub or .pdf updates are supported');
  if (format === 'epub') {
    const book = parseEpub(await readFile(file));
    if (!book.markdown.trim()) throw new Error('EPUB has no readable chapters');
    return { text: book.markdown, format };
  }
  if (format === 'pdf') {
    const book = await parsePdf(new Uint8Array(await readFile(file)));
    return { text: book.markdown, format };
  }
  const decoded = decodeFileBestEffort(file);
  return { text: decoded.text, format };
}
