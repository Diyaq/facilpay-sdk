import { FacilPayConnectionError, FacilPayError, FacilPayTimeoutError, FacilPayAbortError, createApiError } from './errors';
import { detectRuntime, VERSION, clientUserAgent } from './version';
import { redactForLog } from './redaction';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export type ResponseType = 'json' | 'text' | 'arrayBuffer' | 'stream';

export type QueryValue =
  | string
  | number
  | boolean
  | Date
  | null
  | undefined
  | Array<string | number | boolean | Date | null | undefined>;

export type QueryParams = Record<string, QueryValue>;

/** Retry settings; omitted values inherit the defaults or client policy. */
export interface RetryOptions {
  /** Maximum number of retry attempts after the initial request. */
  maxRetries?: number;
  /** Base delay in milliseconds for exponential backoff. */
  baseDelay?: number;
  /** Maximum backoff or `Retry-After` delay in milliseconds. */
  maxDelay?: number;
  /** Overrides the default retry decision for failed requests. */
  retryOn?: (error: unknown, attempt: number) => boolean;
}

export interface RequestOptions<TBody = unknown> {
  method?: HttpMethod;
  path: string;
  query?: QueryParams;
  body?: TBody;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  correlationId?: string;
  signal?: AbortSignal;
  responseType?: ResponseType;
  timeout?: number;
  /**
   * Retry policy for this request. Specified values override the client policy.
   */
  retry?: RetryOptions;
  /** Observes each HTTP response, including responses that will be retried. */
  onResponse?: OnResponse;
  /**
   * Maximum retries for this request. Shorthand for `retry.maxRetries`.
   */
  maxRetries?: number;
  /**
   * Overall time budget (ms) for the whole request, including all attempts
   * and backoff sleeps. When exceeded, the last error is thrown.
   */
  totalTimeout?: number;
}

/**
 * Per-call options accepted by the {@link HttpClient} convenience helpers
 * (`get`/`post`/`put`/`patch`/`delete`) and by resource request-option bags.
 *
 * Identical to {@link RequestOptions} minus the transport fields the helpers
 * fill in (`method`, `path`, `body`), plus an optional `params` alias that
 * helpers forward as the query string.
 */
export type BaseRequestOptions = Omit<RequestOptions, 'method' | 'path' | 'body'>;

export interface HelperOptions extends BaseRequestOptions {
  /**
   * Query parameters forwarded as the URL query string.
   * Accepts plain param objects (e.g. `{ page: 2 }`) as well as `query`.
   */
  params?: object;
}

export interface Logger {
  debug?: (...args: (string | object)[]) => unknown;
  info?: (...args: (string | object)[]) => unknown;
  warn?: (...args: (string | object)[]) => unknown;
  error?: (...args: (string | object)[]) => unknown;
}

export interface AppInfo {
  name: string;
  version?: string;
  url?: string;
}

export interface HttpClientOptions {
  baseUrl?: string;
  apiKey?: string;
  /**
   * Function that returns an API key per request. When set, the key is
   * resolved for each request and concurrent lookups share one pending call.
   */
  apiKeyProvider?: () => string | Promise<string>;
  /** Internal hook invoked when a provider key is resolved. */
  onApiKeyResolved?: (key: string) => void;
  version?: string;
  timeout?: number;
  fetch?: typeof fetch;
  headers?: Record<string, string>;
  logger?: Logger;
  /**
   * Maximum automatic retries for failed requests. Defaults to 2. This
   * shorthand is overridden by `retry.maxRetries` when both are supplied.
   *
   * Retries apply to network errors, timeouts, `408`, `429`, `5xx` and `409`
   * lock-timeout conflicts. Non-idempotent requests (`POST`/`PUT`/`PATCH`/
   * `DELETE`) are only retried when an `Idempotency-Key` is present.
   */
  maxRetries?: number;
  /** Identifies a plugin/integration built on top of the SDK. */
  appInfo?: AppInfo;
}

export type OnResponse = (response: HttpResponse<unknown>) => void | Promise<void>;

export interface HttpResponse<T> {
  data: T;
  status: number;
  headers: Headers;
  requestId?: string;
  correlationId?: string;
  rateLimit?: RateLimitInfo;
}

/** Result of calling `.withResponse()` on an SDK resource-call promise. */
export interface WithResponse<T, TResponse = T> {
  data: T;
  response: HttpResponse<TResponse>;
}

/** A normal promise of resource data with access to its HTTP response. */
export interface ResponsePromise<T, TResponse = T> extends Promise<T> {
  withResponse(): Promise<WithResponse<T, TResponse>>;
}

export function responsePromiseFrom<T, TResponse = T>(
  data: Promise<T>,
  response: Promise<HttpResponse<TResponse>> | (() => Promise<HttpResponse<TResponse>>),
): ResponsePromise<T, TResponse> {
  return Object.assign(data, {
    withResponse: (): Promise<WithResponse<T, TResponse>> => {
      const responsePromise = typeof response === 'function' ? response() : response;
      return Promise.all([data, responsePromise]).then(([result, httpResponse]) => ({
          data: result,
          response: httpResponse,
        }));
    },
  });
}

export function createResponsePromise<T>(request: Promise<HttpResponse<T>>): ResponsePromise<T, T> {
  return responsePromiseFrom(
    request.then((response) => response.data),
    request,
  );
}

export function mapResponsePromise<T, U>(
  request: ResponsePromise<T, T>,
  map: (data: T) => U,
): ResponsePromise<U, U> {
  const data = request.then(map);
  return responsePromiseFrom(data, () =>
    request.withResponse().then(({ response: original }) => ({
      ...original,
      data: map(original.data),
    })),
  );
}

/** Parses the standard numeric X-RateLimit headers, ignoring missing or invalid values. */
export function parseRateLimitHeaders(headers: Headers): RateLimitInfo | undefined {
  const rateLimit: RateLimitInfo = {};
  for (const [header, key] of [
    ['x-ratelimit-limit', 'limit'],
    ['x-ratelimit-remaining', 'remaining'],
    ['x-ratelimit-reset', 'reset'],
  ] as const) {
    const raw = headers.get(header);
    if (raw === null || raw.trim() === '') continue;
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0) rateLimit[key] = value;
  }
  return Object.keys(rateLimit).length > 0 ? rateLimit : undefined;
}

export const DEFAULT_BASE_URL = 'https://api.facilpay.io';
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_MAX_RETRIES = 2;
const INITIAL_RETRY_DELAY_MS = 250;
const MAX_RETRY_DELAY_MS = 5_000;

/**
 * Validate retry options shared by HttpClient and FacilPay constructors.
 */
export function validateRetryOptions(maxRetries: unknown, retry: unknown): void {
  if (
    maxRetries !== undefined &&
    (typeof maxRetries !== 'number' || !Number.isInteger(maxRetries) || maxRetries < 0)
  ) {
    throw new FacilPayError(
      `Invalid \`maxRetries\` option: expected a non-negative integer, received ${String(maxRetries)}.`,
    );
  }
  if (retry === undefined) return;
  if (retry === null || typeof retry !== 'object' || Array.isArray(retry)) {
    throw new FacilPayError('Invalid `retry` option: expected an object.');
  }

  const policy = retry as Record<string, unknown>;
  if (
    policy.maxRetries !== undefined &&
    (typeof policy.maxRetries !== 'number' ||
      !Number.isInteger(policy.maxRetries) ||
      policy.maxRetries < 0)
  ) {
    throw new FacilPayError(
      `Invalid \`retry.maxRetries\` option: expected a non-negative integer, received ${String(policy.maxRetries)}.`,
    );
  }
  for (const key of ['baseDelay', 'maxDelay'] as const) {
    const delay = policy[key];
    if (
      delay !== undefined &&
      (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0)
    ) {
      throw new FacilPayError(
        `Invalid \`retry.${key}\` option: expected a non-negative finite number, received ${String(delay)}.`,
      );
    }
  }
  if (policy.retryOn !== undefined && typeof policy.retryOn !== 'function') {
    throw new FacilPayError('Invalid `retry.retryOn` option: expected a function.');
  }
}

function validateOnResponse(onResponse: unknown): void {
  if (onResponse !== undefined && typeof onResponse !== 'function') {
    throw new FacilPayError('Invalid `onResponse` option: expected a function.');
  }
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

function serializeQueryValue(value: Exclude<QueryValue, undefined>): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}


/**
 * Whether a request body must be sent as-is rather than JSON-encoded.
 * `FormData` and `Blob` bodies are passed straight to `fetch`, which sets the
 * `Content-Type` (including the multipart boundary) itself.
 */
export function isRawBody(body: unknown): body is FormData | Blob {
  return (
    (typeof FormData !== 'undefined' && body instanceof FormData) ||
    (typeof Blob !== 'undefined' && body instanceof Blob)
  );
}

function hasInvalidHeaderValue(value: string): boolean {
  return /[\r\n]/.test(value);
}

export function validateAppInfo(appInfo: AppInfo): void {
  if (typeof appInfo.name !== 'string' || appInfo.name.trim().length === 0 || hasInvalidHeaderValue(appInfo.name)) {
    throw new FacilPayError('Invalid `appInfo.name`: expected a non-empty string without line breaks.');
  }
  if (appInfo.version !== undefined && (typeof appInfo.version !== 'string' || appInfo.version.length === 0 || hasInvalidHeaderValue(appInfo.version))) {
    throw new FacilPayError('Invalid `appInfo.version`: expected a string without line breaks.');
  }
  if (appInfo.url !== undefined && (typeof appInfo.url !== 'string' || appInfo.url.length === 0 || hasInvalidHeaderValue(appInfo.url))) {
    throw new FacilPayError('Invalid `appInfo.url`: expected a string without line breaks.');
  }
}

export function formatAppInfo(appInfo: AppInfo): string {
  let out = appInfo.name.trim();
  if (appInfo.version) out += `/${appInfo.version.trim()}`;
  if (appInfo.url) out += ` (${appInfo.url.trim()})`;
  return out;
}

function serializeBody(body: unknown): BodyInit | undefined {
  if (body === undefined) return undefined;
  if (isRawBody(body)) return body;
  return JSON.stringify(body);
}

function getEnvironmentLogger(): Logger | undefined {
  const g = globalThis as typeof globalThis & {
    process?: { env?: Record<string, string | undefined> };
  };
  if (detectRuntime() !== 'node' || g.process?.env?.FACILPAY_LOG !== 'debug') return undefined;
  return console;
}

function extractErrorDetails(body: unknown): string[] {
  if (body !== null && typeof body === 'object') {
    const message = (body as { message?: unknown }).message;
    if (Array.isArray(message)) {
      return message.filter((m): m is string => typeof m === 'string');
    }
  }
  return [];
}

/**
 * Resolve the message for a failed response, preferring the API's own
 * `message` field when the body carries one.
 */
function extractErrorMessage(body: unknown, status: number): string {
  if (typeof body === 'string' && body.length > 0) {
    return `Request failed with status ${status}: ${body}`;
  }
  if (body !== null && typeof body === 'object') {
    const message = (body as { message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0) {
      return `Request failed with status ${status}: ${message}`;
    }
    if (Array.isArray(message)) {
      const parts = message.filter((m): m is string => typeof m === 'string');
      if (parts.length > 0) return parts.join('; ');
    }
  }
  return `Request failed with status ${status}`;
}

function responseHeadersToObject(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    result[key] = value;
  });
  return result;
}

export function serializeQuery(query?: QueryParams): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item === undefined) continue;
        params.append(key, serializeQueryValue(item));
      }
    } else {
      params.append(key, serializeQueryValue(value));
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function buildUrl(baseUrl: string, path: string, query?: QueryParams): string {
  const base = stripTrailingSlashes(baseUrl);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  // Resources pass versioned paths (e.g. `/v1/payments`) while callers may
  // also pass unversioned ones (e.g. `/payments`). Avoid `/v1/v1/...`.
  const versionedPath =
    normalizedPath === '/v1' || normalizedPath.startsWith('/v1/')
      ? normalizedPath
      : `/v1${normalizedPath}`;
  return `${base}${versionedPath}${serializeQuery(query)}`;
}

/**
 * Parses a `Retry-After` header value (delay seconds or an HTTP-date) into a
 * millisecond delay. Returns `undefined` when the value is missing/invalid.
 */
export function parseRetryAfterMs(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }
  const time = Date.parse(trimmed);
  if (!Number.isNaN(time)) {
    return Math.max(0, time - Date.now());
  }
  return undefined;
}

/**
 * Computes the delay before the next attempt: exponential backoff with full
 * jitter, capped at `MAX_RETRY_DELAY_MS`. A server-provided `Retry-After`
 * delay is honored (capped) instead of the computed backoff.
 */
export function getRetryDelayMs(
  failedAttempt: number,
  retryAfterMs?: number,
  baseDelayMs = INITIAL_RETRY_DELAY_MS,
  maxDelayMs = MAX_RETRY_DELAY_MS,
): number {
  if (retryAfterMs !== undefined) {
    return Math.min(Math.max(0, retryAfterMs), maxDelayMs);
  }
  const cap = Math.min(maxDelayMs, baseDelayMs * 2 ** (failedAttempt - 1));
  return Math.random() * cap;
}

function evaluateRetryOn(
  retryOn: RetryOptions['retryOn'],
  error: unknown,
  attempt: number,
): boolean {
  if (!retryOn) return true;
  const decision = retryOn(error, attempt);
  if (typeof decision !== 'boolean') {
    throw new FacilPayError('The `retryOn` predicate must return a boolean.');
  }
  return decision;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isLockTimeoutBody(body: unknown): boolean {
  if (typeof body === 'string') return /lock|timeout/i.test(body);
  if (body && typeof body === 'object') {
    return Object.values(body).some((value) => isLockTimeoutBody(value));
  }
  return false;
}

/**
 * Whether a failed response status is worth retrying. `409` is only retried
 * when the body signals a lock timeout, so genuine conflicts fail fast.
 */
export function isRetryableStatus(status: number, body?: unknown): boolean {
  if (status === 408 || status === 429) return true;
  if (status >= 500 && status <= 599) return true;
  if (status === 409) return isLockTimeoutBody(body);
  return false;
}

type ConcurrencyWaiter = {
  resolve: () => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

export class HttpClient {
  readonly baseUrl: string;
  readonly version: string;
  readonly timeout: number;
  readonly maxRetries: number;
  private readonly retryPolicy: Required<
    Pick<RetryOptions, 'maxRetries' | 'baseDelay' | 'maxDelay'>
  > &
    Pick<RetryOptions, 'retryOn'>;
  private readonly apiKey?: string;
  private readonly apiKeyProvider?: () => string | Promise<string>;
  private readonly onApiKeyResolved?: (key: string) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultHeaders: Record<string, string>;
  private readonly logger?: Logger;
  private readonly appInfo?: AppInfo;

  constructor(options: HttpClientOptions = {}) {
    if (options.appInfo) {
      validateAppInfo(options.appInfo);
    }
    this.baseUrl = stripTrailingSlashes(options.baseUrl ?? DEFAULT_BASE_URL);
    this.version = options.version ?? VERSION;
    this.timeout = options.timeout ?? DEFAULT_TIMEOUT;
    this.retryPolicy = {
      maxRetries: options.retry?.maxRetries ?? options.maxRetries ?? DEFAULT_MAX_RETRIES,
      baseDelay: options.retry?.baseDelay ?? INITIAL_RETRY_DELAY_MS,
      maxDelay: options.retry?.maxDelay ?? MAX_RETRY_DELAY_MS,
      retryOn: options.retry?.retryOn,
    };
    this.maxRetries = this.retryPolicy.maxRetries;
    this.apiKey = options.apiKey;
    this.apiKeyProvider = options.apiKeyProvider;
    this.onApiKeyResolved = options.onApiKeyResolved;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.defaultHeaders = { ...options.headers };
    this.logger = options.logger ?? getEnvironmentLogger();
    this.appInfo = options.appInfo;
  }

  private buildHeaders(
    extra?: Record<string, string>,
    idempotencyKey?: string,
    correlationId?: string,
    rawBody = false,
    apiKey?: string,
  ): Record<string, string> {
    const userAgent = this.appInfo
      ? `${clientUserAgent(this.version)} ${formatAppInfo(this.appInfo)}`
      : clientUserAgent(this.version);
    const headers: Record<string, string> = {
      // Raw (FormData/Blob) bodies let `fetch` set the Content-Type so the
      // multipart boundary is correct.
      ...(rawBody ? {} : { 'Content-Type': 'application/json' }),
      Accept: 'application/json',
      'User-Agent': userAgent,
      'X-FacilPay-Client': userAgent,
      ...this.defaultHeaders,
      ...extra,
    };
    const resolvedKey = apiKey ?? this.apiKey;
    if (resolvedKey) headers.Authorization = `ApiKey ${resolvedKey}`;
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    if (correlationId) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'x-correlation-id') delete headers[key];
      }
      headers['X-Correlation-Id'] = correlationId;
    }
    return headers;
  }

  private logRequest(level: 'debug' | 'error', details: Record<string, unknown>): void {
    try {
      this.logger?.[level]?.(redactForLog(details) as string | object);
    } catch {
      // Logging must never change request behavior.
    }
  }

  private isRetryableRequest(method: HttpMethod, hasIdempotencyKey: boolean): boolean {
    return method === 'GET' || method === 'HEAD' || method === 'OPTIONS' || hasIdempotencyKey;
  }

  async request<T = unknown, TBody = unknown>(
    options: RequestOptions<TBody>,
  ): Promise<HttpResponse<T>> {
    validateRetryOptions(options.maxRetries, options.retry);
    validateOnResponse(options.onResponse);

    const {
      method = 'GET',
      path,
      query,
      body,
      headers,
      idempotencyKey: providedIdempotencyKey,
      correlationId,
      signal,
      responseType = 'json',
      timeout = this.timeout,
    } = options;
    const onResponse = options.onResponse ?? this.onResponse;
    const policy = {
      maxRetries: options.retry?.maxRetries ?? options.maxRetries ?? this.retryPolicy.maxRetries,
      baseDelay: options.retry?.baseDelay ?? this.retryPolicy.baseDelay,
      maxDelay: options.retry?.maxDelay ?? this.retryPolicy.maxDelay,
      retryOn: options.retry?.retryOn ?? this.retryPolicy.retryOn,
    };

    // Resolve the idempotency key once per logical request so that retries of
    // this call reuse the same key. POST requests get an auto-generated key
    // when the caller did not provide one; caller-provided keys are always
    // validated before anything is sent.
    let idempotencyKey: string | undefined;
    if (providedIdempotencyKey !== undefined) {
      idempotencyKey = validateIdempotencyKey(providedIdempotencyKey);
    } else if (method === 'POST') {
      idempotencyKey = generateIdempotencyKey();
    }

    const url = buildUrl(this.baseUrl, path, query);
    const resolvedApiKey = await this.resolveApiKey();
    const requestHeaders = this.buildHeaders(
      headers,
      idempotencyKey,
      correlationId,
      isRawBody(body),
      resolvedApiKey,
    );
    const configuredIdempotencyKey = [
      ...Object.entries(this.defaultHeaders),
      ...Object.entries(headers ?? {}),
    ].some(([key, value]) => key.toLowerCase() === 'idempotency-key' && value !== '');
    const canRetryRequest = this.isRetryableRequest(
      method,
      providedIdempotencyKey !== undefined || configuredIdempotencyKey,
    );
    const startedAt = Date.now();
    let attempt = 1;

    while (true) {
      const controller = new AbortController();
      let timedOut = false;
      const onExternalAbort = (): void => controller.abort();
      if (signal?.aborted) {
        controller.abort();
      } else {
        signal?.addEventListener('abort', onExternalAbort, { once: true });
      }
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeout);
      const cleanupAttempt = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onExternalAbort);
      };

      let responseStatus: number | undefined;
      let requestId: string | undefined;
      let responseHeaders: Record<string, string> | undefined;
      let responseBody: unknown;
      let retryAfterMs: number | undefined;
      let responseHookFailed = false;

      try {
        const response = await this.fetchImpl(url, {
          method,
          headers: requestHeaders,
          body: serializeBody(body),
          signal: controller.signal,
        });

        responseStatus = response.status;
        responseHeaders = responseHeadersToObject(response.headers);
        requestId = response.headers.get('x-request-id') ?? undefined;
        const responseCorrelationId = response.headers.get('x-correlation-id') ?? undefined;
        responseBody = await this.parseBody(response, responseType);
        retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        const rateLimit = parseRateLimitHeaders(response.headers);
        const httpResponse: HttpResponse<T> = {
          data: responseBody as T,
          status: response.status,
          headers: response.headers,
          requestId,
          correlationId: responseCorrelationId,
          rateLimit,
        };
        if (onResponse) {
          try {
            await onResponse(httpResponse);
          } catch (error) {
            responseHookFailed = true;
            throw error;
          }
        }

        if (!response.ok) {
          const message = extractErrorMessage(responseBody, response.status);
          if (response.status === 429) {
            throw new FacilPayRateLimitError(message, {
              body: responseBody,
              requestId,
              correlationId: responseCorrelationId,
              retryAfter: retryAfterMs === undefined ? undefined : retryAfterMs / 1000,
              rateLimit,
            });
          }
          throw new FacilPayAPIError(message, {
            status: response.status,
            body: responseBody,
            requestId,
            correlationId: responseCorrelationId,
          });
        }

        this.logRequest('debug', {
          method,
          path,
          query,
          status: responseStatus,
          durationMs: Date.now() - startedAt,
          attempt,
          requestId,
          request: { headers: requestHeaders, body },
          response: { headers: responseHeaders, body: responseBody },
        });
        cleanupAttempt();
        return httpResponse;
      } catch (error) {
        if (responseHookFailed) {
          cleanupAttempt();
          throw error;
        }
        if (error instanceof FacilPayAPIError) {
          let shouldRetry = false;
          if (!signal?.aborted && attempt <= policy.maxRetries && canRetryRequest) {
            try {
              shouldRetry = policy.retryOn
                ? evaluateRetryOn(policy.retryOn, error, attempt)
                : isRetryableStatus(error.status, error.body);
            } catch (retryError) {
              cleanupAttempt();
              throw retryError;
            }
          }
          if (shouldRetry) {
            cleanupAttempt();
            await sleep(
              getRetryDelayMs(attempt, retryAfterMs, policy.baseDelay, policy.maxDelay),
              signal,
            );
            attempt += 1;
            continue;
          }
          this.logRequest('error', {
            method,
            path,
            query,
            status: responseStatus,
            durationMs: Date.now() - startedAt,
            attempt,
            requestId,
            request: { headers: requestHeaders, body },
            response: { headers: responseHeaders, body: responseBody },
            error: error.message,
          });
          cleanupAttempt();
          throw error;
        }

        const abortedByCaller =
          signal?.aborted === true ||
          (error instanceof Error && error.name === 'AbortError' && !timedOut);
        let shouldRetry = false;
        if (!abortedByCaller && attempt <= policy.maxRetries && canRetryRequest) {
          try {
            shouldRetry = policy.retryOn ? evaluateRetryOn(policy.retryOn, error, attempt) : true;
          } catch (retryError) {
            cleanupAttempt();
            throw retryError;
          }
        }
        if (shouldRetry) {
          cleanupAttempt();
          await sleep(
            getRetryDelayMs(attempt, undefined, policy.baseDelay, policy.maxDelay),
            signal,
          );
          attempt += 1;
          continue;
        }

        this.logRequest('error', {
          method,
          path,
          query,
          status: responseStatus,
          durationMs: Date.now() - startedAt,
          attempt,
          requestId,
          request: { headers: requestHeaders, body },
          response: { headers: responseHeaders, body: responseBody },
          error: connectionError.message,
        });
        cleanupAttempt();
        if (timedOut) {
          throw new FacilPayTimeoutError(timeout, error);
        }
        if (error instanceof Error && error.name === 'AbortError') {
          throw new FacilPayAbortError(error);
        }
        throw new FacilPayConnectionError('Network request failed', error);
      }
    }

    // Should be unreachable, but keeps TS happy.
    throw (lastError instanceof Error
      ? lastError
      : new FacilPayConnectionError('Request failed'));
  }

  /** Makes a request that resolves to its body and supports `.withResponse()`. */
  requestData<T = unknown, TBody = unknown>(
    options: RequestOptions<TBody>,
  ): ResponsePromise<T> {
    return createResponsePromise(this.request<T, TBody>(options));
  }

  private async parseBody(response: Response, responseType: ResponseType): Promise<unknown> {
    if (responseType === 'stream') return response.body;
    if (responseType === 'arrayBuffer') return response.arrayBuffer();
    if (responseType === 'text') return response.text();
    const text = await response.text();
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  /**
   * Sends a request and returns the response body as a stream without buffering it.
   *
   * Error responses are read and thrown as {@link FacilPayError}. The timeout
   * (defaulting to the client timeout) applies until the response headers are
   * received; after that the timer is cleared so large bodies can be consumed
   * without being cut off. An explicit `signal` aborts the request/stream at any
   * time.
   */
  async requestStream<TBody = unknown>(
    options: RequestOptions<TBody>,
  ): Promise<ReadableStream<Uint8Array>> {
    const {
      method = 'GET',
      path,
      query,
      body,
      headers,
      idempotencyKey: providedIdempotencyKey,
      correlationId,
      signal,
      timeout = this.timeout,
    } = options;

    let idempotencyKey: string | undefined;
    if (providedIdempotencyKey !== undefined) {
      idempotencyKey = validateIdempotencyKey(providedIdempotencyKey);
    } else if (method === 'POST') {
      idempotencyKey = generateIdempotencyKey();
    }

    const url = buildUrl(this.baseUrl, path, query);
    const requestHeaders = this.buildHeaders(
      headers,
      idempotencyKey,
      correlationId,
      isRawBody(body),
    );

    const controller = new AbortController();
    let timedOut = false;
    const timer = timeout > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeout)
      : undefined;
    const onExternalAbort = (): void => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await this.fetchImpl(url, {
        method,
        headers: requestHeaders,
        body: serializeBody(body),
        signal: controller.signal,
      });

      if (timer) clearTimeout(timer);

      if (!response.ok) {
        const requestId = response.headers.get('x-request-id') ?? undefined;
        const responseCorrelationId = response.headers.get('x-correlation-id') ?? undefined;
        const responseBody = await this.parseBody(response, 'json');
        throw createApiError(response.status, {
          body: responseBody,
          requestId,
          correlationId: responseCorrelationId,
          retryAfter: parseRetryAfter(response.headers),
        });
      }

      if (!response.body) {
        throw new FacilPayConnectionError('Streaming response body is not available');
      }

      // Do not log or consume the response body for streams.
      this.logRequest('debug', {
        method,
        path,
        query,
        status: response.status,
        requestId: response.headers.get('x-request-id') ?? undefined,
        request: { headers: requestHeaders, body: isRawBody(body) ? '[stream/body]' : body },
        response: { headers: responseHeadersToObject(response.headers), body: '[stream]' },
      });

      return response.body as ReadableStream<Uint8Array>;
    } catch (error) {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
      if (error instanceof FacilPayError) throw error;
      if (timedOut) {
        throw new FacilPayConnectionError(`Request timed out after ${timeout}ms`, error);
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new FacilPayConnectionError('Request was aborted', error);
      }
      throw new FacilPayConnectionError('Network request failed', error);
    } finally {
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }
  }

  /**
   * Convenience options for the `get`/`post`/`patch`/`put`/`delete` helpers.
   * Accepts `params` as an alias of `query` for resource modules.
   */
  private unwrapOptions(
    options: Omit<RequestOptions, 'method' | 'path' | 'body' | 'query'> & {
      query?: QueryParams;
      params?: object;
    },
  ): Omit<RequestOptions, 'method' | 'path' | 'body'> {
    const { params, query, ...rest } = options;
    return { ...rest, query: { ...(params as QueryParams | undefined), ...query } };
  }

  /** `GET` helper that resolves with the unwrapped response body. */
  get<T>(
    path: string,
    options: Omit<RequestOptions, 'method' | 'path' | 'body' | 'query'> & {
      query?: QueryParams;
      params?: object;
    } = {},
  ): ResponsePromise<T> {
    return createResponsePromise(
      this.request<T>({ ...this.unwrapOptions(options), method: 'GET', path }),
    );
  }

  /** `POST` helper that resolves with the unwrapped response body. */
  post<T, TBody = unknown>(
    path: string,
    body?: TBody,
    options: Omit<RequestOptions, 'method' | 'path' | 'body' | 'query'> & {
      query?: QueryParams;
      params?: object;
    } = {},
  ): ResponsePromise<T> {
    return createResponsePromise(
      this.request<T, TBody>({
        ...this.unwrapOptions(options),
        method: 'POST',
        path,
        body,
      }),
    );
  }

  /** `PUT` helper that resolves with the unwrapped response body. */
  put<T, TBody = unknown>(
    path: string,
    body?: TBody,
    options: Omit<RequestOptions, 'method' | 'path' | 'body' | 'query'> & {
      query?: QueryParams;
      params?: object;
    } = {},
  ): ResponsePromise<T> {
    return createResponsePromise(
      this.request<T, TBody>({
        ...this.unwrapOptions(options),
        method: 'PUT',
        path,
        body,
      }),
    );
  }

  /** `PATCH` helper that resolves with the unwrapped response body. */
  patch<T, TBody = unknown>(
    path: string,
    body?: TBody,
    options: Omit<RequestOptions, 'method' | 'path' | 'body' | 'query'> & {
      query?: QueryParams;
      params?: object;
    } = {},
  ): ResponsePromise<T> {
    return createResponsePromise(
      this.request<T, TBody>({
        ...this.unwrapOptions(options),
        method: 'PATCH',
        path,
        body,
      }),
    );
  }

  /** `DELETE` helper that resolves with the unwrapped response body. */
  delete<T>(
    path: string,
    options: Omit<RequestOptions, 'method' | 'path' | 'body' | 'query'> & {
      query?: QueryParams;
      params?: object;
    } = {},
  ): ResponsePromise<T> {
    return createResponsePromise(
      this.request<T>({
        ...this.unwrapOptions(options),
        method: 'DELETE',
        path,
      }),
    );
  }

  /**
   * `GET` helper for page-based list endpoints. Returns a `PagePromise` that
   * resolves to the first page and iterates every page with `for await`.
   */
  getPage<T, TParams extends { page?: number; limit?: number } = { page?: number; limit?: number }>(
    path: string,
    params?: TParams,
    options: Omit<RequestOptions, 'method' | 'path' | 'body' | 'query'> & {
      query?: QueryParams;
      params?: object;
    } = {},
  ): PagePromise<T> {
    const { page: startPage, limit = 20, ...restParams } = (params ?? {}) as {
      page?: number;
      limit?: number;
    } & Record<string, unknown>;
    const base = this.unwrapOptions(options);
    return paginate<T>(
      (page) =>
        this.get<PageEnvelope<T>>(path, {
          ...base,
          query: { ...base.query, ...(restParams as QueryParams), page, limit },
        }),
      startPage ?? 1,
    );
  }
}
