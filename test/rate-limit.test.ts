import { describe, expect, it, vi } from 'vitest';
import { FacilPayRateLimitError } from '../src/core/errors';
import { HttpClient } from '../src/core/http';
import { Payments } from '../src/resources/payments';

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

describe('rate-limit response metadata', () => {
  it('parses rate-limit headers and exposes them through withResponse()', async () => {
    const http = new HttpClient({
      fetch: vi.fn(async () =>
        jsonResponse(200, { ok: true }, {
          'x-ratelimit-limit': '100',
          'x-ratelimit-remaining': '42',
          'x-ratelimit-reset': '1735689600',
        }),
      ) as unknown as typeof fetch,
    });

    const result = await new Payments(http)
      .create({ amount: 10, currency: 'USD' })
      .withResponse();

    expect(result.data).toEqual({ ok: true });
    expect(result.response).toMatchObject({
      status: 200,
      rateLimit: { limit: 100, remaining: 42, reset: 1_735_689_600 },
    });
  });

  it('calls onResponse for retryable responses as well as the final response', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(429, { message: 'slow down' }, {
          'retry-after': '0',
          'x-ratelimit-limit': '20',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1735689600',
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    const onResponse = vi.fn();
    const http = new HttpClient({
      fetch: fetch as unknown as typeof globalThis.fetch,
      retry: { maxRetries: 1, baseDelay: 0 },
      onResponse,
    });

    await expect(http.get('/payments')).resolves.toEqual({ ok: true });

    expect(onResponse).toHaveBeenCalledTimes(2);
    expect(onResponse).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        status: 429,
        rateLimit: expect.objectContaining({ limit: 20, remaining: 0 }),
      }),
    );
    expect(onResponse).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ status: 200 }),
    );
  });

  it('supports a per-request onResponse hook', async () => {
    const onResponse = vi.fn();
    const http = new HttpClient({
      fetch: vi.fn(async () => jsonResponse(200, { ok: true })) as unknown as typeof fetch,
    });

    await http.get('/payments', { onResponse });

    expect(onResponse).toHaveBeenCalledWith(
      expect.objectContaining({ status: 200, data: { ok: true } }),
    );
  });

  it('preserves rate-limit metadata through a paginated promise', async () => {
    const http = new HttpClient({
      fetch: vi.fn(async () =>
        jsonResponse(200, { data: [], total: 0, page: 1, limit: 20 }, {
          'x-ratelimit-remaining': '9',
        }),
      ) as unknown as typeof fetch,
    });

    const result = await http.getPage<{ id: string }>('/payments').withResponse();

    expect(result.data).toMatchObject({ data: [], hasMore: false });
    expect(result.response.rateLimit).toEqual({ remaining: 9 });
  });

  it('exposes retryAfter and rateLimit on a final 429 error', async () => {
    const http = new HttpClient({
      fetch: vi.fn(async () =>
        jsonResponse(429, { message: 'slow down' }, {
          'retry-after': '12',
          'x-ratelimit-limit': '30',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1735689600',
        }),
      ) as unknown as typeof fetch,
      maxRetries: 0,
    });

    const error = await http.get('/payments').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(FacilPayRateLimitError);
    expect(error).toMatchObject({
      retryAfter: 12,
      rateLimit: { limit: 30, remaining: 0, reset: 1_735_689_600 },
    });
  });
});
