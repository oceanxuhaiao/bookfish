/**
 * Footprint query use case.
 *
 * Pure query logic over a read-only history port: filter/paging counts, anchor
 * alignment and the item projection. It performs no writes, never returns a
 * writable state reference and does not open a Library. Diagnostics is an
 * optional receiver; when absent the only overhead is a few optional calls.
 */
import { browseItem, browseWindow, parseBrowseQuery, type BrowseOrder, type BrowsePage, type BrowseQuery } from '../../journal-browse.ts';
import type { Diagnostics } from '../../diagnostics/trace.ts';
import type { FootprintFilter, FootprintHistoryPort } from './ports.ts';

function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/not in the library|missing book revision|scope|limit|order|cursor|anchor|query|mutually exclusive|integer/i.test(message)) return 'invalid_query';
  if (/sqlite|database|history/i.test(message)) return 'history_unavailable';
  return 'browse_failed';
}

/**
 * An anchor means "the page that contains this record", aligned to the page-size
 * grid. Its rank is counted, the offset inside its page is filled from the
 * nearest neighbours, and the query starts at that page's first record.
 */
function windowFor(query: BrowseQuery, filter: FootprintFilter, terms: readonly string[], port: FootprintHistoryPort): { filter: FootprintFilter; queryOrder: BrowseOrder } {
  if (query.cursor || query.anchor === null) return browseWindow(query);
  const anchor = query.anchor;
  const rank = 1 + (query.order === 'desc'
    ? port.count({ ...filter, after: anchor }, terms)
    : port.count({ ...filter, before: anchor }, terms));
  const offset = (rank - 1) % query.limit;
  let start = anchor;
  if (offset > 0) {
    const neighbours = query.order === 'desc'
      ? port.page({ ...filter, after: anchor }, 'asc', offset, terms)
      : port.page({ ...filter, before: anchor }, 'desc', offset, terms);
    // A deleted anchor may sit near a boundary; fall back to the anchor-as-start window.
    if (neighbours.length < offset) return browseWindow(query);
    start = neighbours[neighbours.length - 1]!.sequence;
  }
  return { filter: { ...filter, ...(query.order === 'desc' ? { upTo: start } : { downTo: start }) }, queryOrder: query.order };
}

export function browseFootprint(input: unknown, port: FootprintHistoryPort, diagnostics?: Diagnostics): BrowsePage {
  const trace = diagnostics?.begin('journal.browse', 'journal');
  let stage = 'validate';
  try {
    const query = parseBrowseQuery(input);
    if (query.bookKey && !port.book(query.bookKey)) throw new Error('Book revision is not in the library');
    trace?.ok('validate');

    const filter: FootprintFilter = query.bookKey ? { bookKey: query.bookKey } : {};
    const terms = query.terms;
    stage = 'history.count';
    const total = port.count(filter, terms);
    const extremes = port.extremes(filter, terms);
    trace?.ok('history.count');

    stage = 'history.page';
    const window = windowFor(query, filter, terms, port);
    const fetched = port.page(window.filter, window.queryOrder, query.limit + 1, terms);
    let page = fetched.slice(0, query.limit);
    // The SQL direction follows the cursor edge; the display direction follows the user's order.
    if (window.queryOrder !== query.order) page = [...page].reverse();
    const first = page[0], last = page[page.length - 1];
    let start = 0, end = 0;
    if (page.length) {
      start = 1 + (query.order === 'desc'
        ? port.count({ ...filter, after: first!.sequence }, terms)
        : port.count({ ...filter, before: first!.sequence }, terms));
      end = start + page.length - 1;
    }
    trace?.ok('history.page');

    stage = 'project';
    const items = page.map(episode => {
      const book = port.book(episode.bookKey);
      if (!book) throw new Error('Episode references a missing book revision');
      return browseItem(episode, book);
    });
    trace?.ok('project');
    trace?.ok('browse', { commitState: 'after' });

    return {
      scope: { bookKey: query.bookKey }, order: query.order, limit: query.limit, query: terms, total,
      position: { start, end },
      page: { count: page.length, firstSequence: first?.sequence ?? null, lastSequence: last?.sequence ?? null },
      headSequence: extremes.head, tailSequence: extremes.tail,
      hasPrev: start > 1, hasNext: page.length > 0 && end < total,
      prevCursor: page.length ? { edge: query.order === 'desc' ? 'after' : 'before', sequence: first!.sequence } : null,
      nextCursor: page.length ? { edge: query.order === 'desc' ? 'before' : 'after', sequence: last!.sequence } : null,
      items,
    };
  } catch (error) {
    // Record once at the failing stage, then preserve the original exception.
    trace?.fail(stage, errorCode(error), { commitState: 'before' });
    throw error;
  }
}
