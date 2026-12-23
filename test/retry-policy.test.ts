import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpClient, type RetryOptions } from '../src/core/http';
import { FacilPayAPIError, FacilPayError } from '../src/core/errors';
import { CurrenciesResource } from '../src/resources/currencies';
import type { ResourceRequestOptions } from '../src/resources/request-options';

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('HttpClient retry policy', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('uses the retry policy maxRetries in preference to the legacy shorthand', () => {
    const http = new HttpClient({
      maxRetries: 1,
      retry: { maxRetries: 3 },
    });

    expect(http.maxRetries).toBe(3);
  });

  it.each([
    [-1, undefined],
    [1.5, undefined],
    [undefined, { maxRetries: -1 }],
    [undefined, { maxRetries: 1.5 }],
    [undefined, { baseDelay: -1 }],
    [undefined, { baseDelay: Number.POSITIVE_INFINITY }],
    [undefined, { maxDelay: Number.NaN }],
    [undefined, { retryOn: 'yes' }],
  ])('rejects invalid retry configuration', (maxRetries, retry) => {
    expect(
      () =>
        new HttpClient({
          maxRetries: maxRetries as number | undefined,
          retry: retry as RetryOptions | undefined,
        }),
    ).toThrow(FacilPayError);
  });

  it('lets retryOn override the default decision for response errors', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(400, { message: 'retry me' }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    const retryOn = vi.fn(
      (error: unknown, attempt: number) =>
        error instanceof FacilPayAPIError && error.status === 400 && attempt === 1,
    );
    const http = new HttpClient({
      fetch: fetch as unknown as typeof globalThis.fetch,
      retry: { maxRetries: 1, baseDelay: 0, retryOn },
    });

    await expect(http.request({ path: '/payments' })).resolves.toMatchObject({
      data: { ok: true },
      status: 200,
    });
    expect(retryOn).toHaveBeenCalledWith(expect.objectContaining({ status: 400 }), 1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('lets retryOn suppress a response status that would retry by default', async () => {
    const fetch = vi.fn(async () => jsonResponse(500, { message: 'do not retry' }));
    const retryOn = vi.fn(() => false);
    const http = new HttpClient({
      fetch: fetch as unknown as typeof globalThis.fetch,
      retry: { maxRetries: 2, retryOn },
    });

    await expect(http.request({ path: '/payments' })).rejects.toBeInstanceOf(FacilPayAPIError);
    expect(retryOn).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('passes network errors and the failed attempt number to retryOn', async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    const retryOn = vi.fn((error: unknown, attempt: number) => (
      error instanceof TypeError && attempt === 1
    ));
    const http = new HttpClient({
      fetch: fetch as unknown as typeof globalThis.fetch,
      retry: { maxRetries: 1, baseDelay: 0, retryOn },
    });

    await expect(http.request({ path: '/payments' })).resolves.toMatchObject({
      data: { ok: true },
    });
    expect(retryOn).toHaveBeenCalledWith(expect.any(TypeError), 1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('allows a per-request retry policy to override client settings', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, { message: 'retry me' }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    const http = new HttpClient({
      fetch: fetch as unknown as typeof globalThis.fetch,
      retry: { maxRetries: 0, retryOn: () => false },
    });

    const result = await http.request({
      path: '/payments',
      retry: { maxRetries: 1, baseDelay: 0, retryOn: () => true },
    });

    expect(result.data).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('accepts retry options on resource request options', async () => {
    const get = vi.fn().mockResolvedValue([]);
    const currencies = new CurrenciesResource({
      get,
    } as unknown as ConstructorParameters<typeof CurrenciesResource>[0]);
    const options: ResourceRequestOptions = {
      maxRetries: 1,
      retry: { baseDelay: 10, maxDelay: 100, retryOn: () => true },
    };

    await currencies.list(options);

    expect(get).toHaveBeenCalledWith('/v1/currencies', options);
  });

  it('applies configured baseDelay and maxDelay to the backoff', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, { message: 'retry me' }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    const http = new HttpClient({
      fetch: fetch as unknown as typeof globalThis.fetch,
      retry: { maxRetries: 1, baseDelay: 100, maxDelay: 50 },
    });
    vi.mocked(Math.random).mockReturnValue(0.5);

    const pending = http.request({ path: '/payments' });
    await vi.advanceTimersByTimeAsync(24);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ data: { ok: true } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('caps Retry-After using the configured maxDelay', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, { message: 'slow down' }, { 'retry-after': '120' }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    const http = new HttpClient({
      fetch: fetch as unknown as typeof globalThis.fetch,
      retry: { maxRetries: 1, maxDelay: 3_000 },
    });

    const pending = http.request({ path: '/payments' });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ data: { ok: true } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
