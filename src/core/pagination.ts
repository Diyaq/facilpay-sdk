import { FacilPayError } from './errors';
import type { WithResponse } from './http';

/**
 * Auto-pagination helpers for page-based list endpoints.
 *
 * List endpoints return `{ data, total, page, limit }`-style envelopes. A
 * `PagePromise<T>` wraps the first page request so that it can be both
 * `await`-ed (resolving to the first `Page<T>`) and iterated with `for await`
 * (yielding every item across all pages).
 */

import { FacilPayValidationError } from './errors';

export interface PageEnvelope<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

export interface Page<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  nextPage(): PagePromise<T> | null;
}

export interface ToArrayOptions {
  /**
   * Required safety cap on the number of items collected. Prevents unbounded
   * memory use when iterating large collections.
   */
  limit: number;
}

/**
 * Fetches a single page given a 1-based page number.
 */
export type PageFetcher<T> = (
  page: number,
) => Promise<PageEnvelope<T>> & {
  withResponse?: () => Promise<WithResponse<PageEnvelope<T>>>;
};

function buildPage<T>(
  envelope: PageEnvelope<T>,
  fetchPage: PageFetcher<T>,
  requestedPage: number,
): Page<T> {
  const data = envelope.data ?? [];
  const page = typeof envelope.page === 'number' ? envelope.page : requestedPage;
  const limit = typeof envelope.limit === 'number' ? envelope.limit : (data.length || 1);
  const total = typeof envelope.total === 'number' ? envelope.total : data.length;
  const hasMore =
    typeof (envelope as { hasMore?: unknown }).hasMore === 'boolean'
      ? (envelope as unknown as { hasMore: boolean }).hasMore
      : page * limit < total;

  return {
    data,
    total,
    page,
    limit,
    hasMore,
    nextPage(): PagePromise<T> | null {
      if (!hasMore) {
        return null;
      }
      return createPagePromise(fetchPage, page + 1);
    },
  };
}

function createPagePromise<T>(fetchPage: PageFetcher<T>, page: number): PagePromise<T> {
  const firstPage = fetchPage(page).then((envelope) => buildPage(envelope, fetchPage, page));

  const promise = firstPage as PagePromise<T>;

  promise.then = firstPage.then.bind(firstPage);
  promise.catch = firstPage.catch.bind(firstPage);
  promise.finally = firstPage.finally.bind(firstPage);
  promise.withResponse = (): Promise<WithResponse<Page<T>, PageEnvelope<T>>> => {
    if (!firstRequest.withResponse) {
      return Promise.reject(
        new FacilPayError('Response metadata is unavailable for this page fetcher.'),
      );
    }
    return firstRequest.withResponse().then(({ response }) =>
      firstPage.then((data) => ({ data, response })),
    );
  };

  promise[Symbol.asyncIterator] = async function* (): AsyncGenerator<T, void, void> {
    let current: Page<T> | null = await firstPage;

    while (current) {
      for (const item of current.data) {
        yield item;
      }
      const next = current.nextPage();
      current = next ? await next : null;
    }
  };

  promise.toArray = async (options: ToArrayOptions): Promise<T[]> => {
    const { limit } = options;
    const items: T[] = [];

    for await (const item of promise) {
      if (items.length >= limit) {
        break;
      }
      items.push(item);
    }

    return items;
  };

  promise.pages = async function* (): AsyncGenerator<Page<T>, void, void> {
    let current: Page<T> = await firstPage;
    yield current;
    while (current.hasMore) {
      const next = current.nextPage();
      if (!next) return;
      current = await next;
      yield current;
    }
  };

  return promise;
}

/**
 * A promise that resolves to the first `Page<T>` and can also be iterated
 * across every page with `for await`.
 */
export interface PagePromise<T> extends Promise<Page<T>>, AsyncIterable<T> {
  /** Resolves to the first page and its original HTTP response metadata. */
  withResponse(): Promise<WithResponse<Page<T>, PageEnvelope<T>>>;
  /**
   * Collects items across all pages, stopping at the required `limit` cap.
   */
  toArray(options: ToArrayOptions): Promise<T[]>;
  /**
   * Iterates over each page (instead of each item). Pages are fetched lazily.
   */
  pages(): AsyncIterable<Page<T>>;
}

/**
 * Creates a `PagePromise<T>` from a page fetcher. The fetcher receives a
 * 1-based page number and returns the raw response envelope.
 */
function normalizeStartPage(page: number): number {
  if (!Number.isInteger(page) || page < 1) {
    throw new FacilPayValidationError('Page must be a positive integer (>= 1).');
  }
  return page;
}

export function paginate<T>(fetchPage: PageFetcher<T>, startPage = 1): PagePromise<T> {
  return createPagePromise(fetchPage, normalizeStartPage(startPage));
}

/**
 * Query parameters that can be forwarded to a page-based list endpoint.
 * Values are serialized as query string entries; `undefined` entries are
 * skipped so callers can pass optional filters directly.
 */
export type PageQuery = Record<string, string | number | boolean | undefined>;

/**
 * Creates a `PagePromise<T>` from a page fetcher that also accepts query
 * parameters. The same query is forwarded to every subsequent page so that
 * filters (status, event type, `since`, ...) stay consistent across pages.
 */
export function paginateQuery<T>(
  fetchPage: (page: number, query: PageQuery) => Promise<PageEnvelope<T>>,
  query: PageQuery = {},
  startPage = 1,
): PagePromise<T> {
  return createPagePromise((page) => fetchPage(page, query), normalizeStartPage(startPage));
}
