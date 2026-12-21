import { describe, it, expect, vi } from 'vitest';
import { HttpClient } from '../src/core/http';
import { FacilPayError } from '../src/core/errors';

describe('apiKey provider', () => {
  it('resolves a sync provider per request', async () => {
    const provider = vi.fn(() => 'fp_test_sync_123');
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const client = new HttpClient({ baseUrl: 'https://api.facilpay.io', fetch: fetchMock as any, apiKeyProvider: provider });
    await client.request({ method: 'GET', path: '/v1/ping' });
    await client.request({ method: 'GET', path: '/v1/ping' });

    expect(provider).toHaveBeenCalledTimes(2);
    const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers);
    expect(headers.get('authorization')).toBe('ApiKey fp_test_sync_123');
  });

  it('resolves an async provider and shares one pending lookup for concurrent requests', async () => {
    let resolveKey!: (v: string) => void;
    const provider = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveKey = resolve;
        }),
    );
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const client = new HttpClient({ baseUrl: 'https://api.facilpay.io', fetch: fetchMock as any, apiKeyProvider: provider });

    const p1 = client.request({ method: 'GET', path: '/v1/one' });
    const p2 = client.request({ method: 'GET', path: '/v1/two' });
    await Promise.resolve();
    await Promise.resolve();

    expect(provider).toHaveBeenCalledTimes(1);
    resolveKey('fp_live_async_123');
    await Promise.all([p1, p2]);

    expect(provider).toHaveBeenCalledTimes(1);
    const h1 = new Headers(fetchMock.mock.calls[0]![1]?.headers);
    const h2 = new Headers(fetchMock.mock.calls[1]![1]?.headers);
    expect(h1.get('authorization')).toBe('ApiKey fp_live_async_123');
    expect(h2.get('authorization')).toBe('ApiKey fp_live_async_123');
  });

  it('rejects when provider returns an invalid key', async () => {
    const provider = vi.fn(async () => 'sk_bad');
    const fetchMock = vi.fn();
    const client = new HttpClient({ baseUrl: 'https://api.facilpay.io', fetch: fetchMock as any, apiKeyProvider: provider });

    await expect(client.request({ method: 'GET', path: '/v1/ping' })).rejects.toBeInstanceOf(FacilPayError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects when provider throws', async () => {
    const provider = vi.fn(async () => {
      throw new Error('vault down');
    });
    const fetchMock = vi.fn();
    const client = new HttpClient({ baseUrl: 'https://api.facilpay.io', fetch: fetchMock as any, apiKeyProvider: provider });

    await expect(client.request({ method: 'GET', path: '/v1/ping' })).rejects.toThrow('vault down');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
