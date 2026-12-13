/**
 * Ports for the footprint query. The feature only sees episode rows and a
 * minimal book projection; it never imports Library, HistoryStore or a writable
 * state object. The adapter lives at the assembly edge (Library), so this file
 * stays independently testable with in-memory arrays.
 */
import type { BrowseBookRef, BrowseEpisode, BrowseOrder } from '../../journal-browse.ts';

export interface FootprintFilter {
  bookKey?: string;
  before?: number;
  after?: number;
  upTo?: number;
  downTo?: number;
}

export type FootprintBook = BrowseBookRef;

export interface FootprintHistoryPort {
  /** Resolve one exact revision; undefined means the scope is not in the library. */
  book(bookKey: string): FootprintBook | undefined;
  count(filter: FootprintFilter, terms: readonly string[]): number;
  extremes(filter: FootprintFilter, terms: readonly string[]): { head: number | null; tail: number | null };
  page(filter: FootprintFilter, order: BrowseOrder, limit: number, terms: readonly string[]): BrowseEpisode[];
}
