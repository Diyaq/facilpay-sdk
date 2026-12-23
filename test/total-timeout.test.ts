import { describe, it, expect, vi, afterEach } from 'vitest';
import { HttpClient } from '../src/core/http';
import { FacilPayConnectionError } from '../src/core/errors';

describe('totalTimeout', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stops retrying when the backoff delay would exceed the total budget', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    let calls = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      calls += 1;
      return new Response(JSON.stringify({ message: 'oops' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    });

    const client = new HttpClient({
      baseUrl: 'https://api.facilpay.io',
      fetch: fetchMock as any,
      maxRetries: 5,
      timeout: 100,
      totalTimeout: 300,
    });

    const promise = client.request({ method: 'GET', path: '/v1/ping' });
    const rejection = expect(promise).rejects.toMatchObject({ status: 500 });

    await vi.advanceTimersByTimeAsync(1000);
    await rejection;

    // Initial attempt happens immediately; at most one retry may fit before budget is exhausted.
    expect(calls).toBeLessThanOrEqual(2);
  });

  it('enforces totalTimeout across attempts including backoff', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const fetchMock = vi.fn().mockImplementation((_input: any, init: any) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    const client = new HttpClient({
      baseUrl: 'https://api.facilpay.io',
      fetch: fetchMock as any,
      maxRetries: 0,
      timeout: 5000,
      totalTimeout: 100,
    });

    const promise = client.request({ method: 'GET', path: '/v1/ping' });
    const rejection = expect(promise).rejects.toBeInstanceOf(FacilPayConnectionError);
    await vi.advanceTimersByTimeAsync(200);
    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
