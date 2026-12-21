import type { RequestOptions } from '../core/http';

/**
 * Per-request options accepted as the optional trailing argument of every
 * resource method.
 *
 * Lets callers cancel or bound a request, set an idempotency key, attach
 * headers, override the retry policy, or observe responses. Everything is
 * forwarded to {@link HttpClient.request}.
 */
export type ResourceRequestOptions = Pick<
  RequestOptions,
  'signal' | 'timeout' | 'idempotencyKey' | 'headers' | 'maxRetries' | 'retry' | 'onResponse'
>;
