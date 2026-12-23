import { describe, expect, it, vi } from 'vitest';
import { HttpClient } from './http';
import { VERSION, clientUserAgent } from './version';
import { FacilPay } from '../client';

describe('HttpClient version headers', () => {
  it('defaults to the SDK VERSION and uses clientUserAgent()', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ) as unknown as typeof fetch;
    const http = new HttpClient({ fetch: fetchMock });

    expect(http.version).toBe(VERSION);

    await http.request({ path: '/ping' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get('User-Agent')).toBe(clientUserAgent());
    expect(headers.get('User-Agent')).toContain(VERSION);
    expect(headers.get('X-FacilPay-Client')).toBe(clientUserAgent());
  });

  it('appends appInfo to User-Agent and X-FacilPay-Client', async () => {
    const fetchMock = vi.fn(
      async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    ) as unknown as typeof fetch;
    const http = new HttpClient({
      fetch: fetchMock,
      appInfo: { name: 'my-plugin', version: '1.2.3', url: 'https://example.com/plugin' },
    });

    await http.request({ path: '/ping' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    const expected = `${clientUserAgent()} my-plugin/1.2.3 (https://example.com/plugin)`;
    expect(headers.get('User-Agent')).toBe(expected);
    expect(headers.get('X-FacilPay-Client')).toBe(expected);
  });

  it('rejects appInfo values that would produce invalid headers', () => {
    expect(() => new HttpClient({ appInfo: { name: 'bad\nname' } })).toThrow(/appInfo\.name/);
    expect(() => new HttpClient({ appInfo: { name: 'ok', version: '1.0\r\n' } })).toThrow(/appInfo\.version/);
    expect(() => new HttpClient({ appInfo: { name: 'ok', url: 'https://ex.com\n' } })).toThrow(/appInfo\.url/);
  });
});

describe('FacilPay appInfo', () => {
  it('keeps appInfo when using withOptions', async () => {
    const fetchMock = vi.fn(
      async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    ) as unknown as typeof fetch;
    const client = new FacilPay({
      apiKey: 'fp_test_123',
      fetch: fetchMock,
      appInfo: { name: 'my-plugin', version: '0.1.0' },
    });

    const cloned = client.withOptions({ timeout: 5000 });
    await cloned.http.request({ path: '/ping' });

    const [, init] = (fetchMock as any).mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get('User-Agent')).toContain('my-plugin/0.1.0');
    expect(headers.get('X-FacilPay-Client')).toContain('my-plugin/0.1.0');
  });
});
