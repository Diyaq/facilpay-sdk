import { describe, expect, it, vi } from 'vitest';
import { HttpClient } from '../core/http';
import { FacilPayAPIError, FacilPayConnectionError } from '../core/errors';
import { Payments } from './payments';

describe('payments.exportStream', () => {
  it('returns a ReadableStream without buffering the body', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('id,amount\n'));
        controller.enqueue(new TextEncoder().encode('p1,10\n'));
        controller.close();
      },
    });
    const fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    const http = new HttpClient({ baseUrl: 'https://api.facilpay.io', fetch: fetchMock });
    const payments = new Payments(http);

    const result = await payments.exportStream({ status: 'succeeded' });
    expect(result).toBeInstanceOf(ReadableStream);

    const text = await new Response(result).text();
    expect(text).toBe('id,amount\np1,10\n');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toContain('/v1/payments/export');
    expect(url).toContain('status=succeeded');
  });

  it('throws FacilPayAPIError for error responses', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ message: 'nope' }), {
        status: 400,
        headers: { 'content-type': 'application/json', 'x-request-id': 'req_1' },
      }),
    );
    const http = new HttpClient({ baseUrl: 'https://api.facilpay.io', fetch: fetchMock });
    const payments = new Payments(http);

    await expect(payments.exportStream()).rejects.toBeInstanceOf(FacilPayAPIError);
  });

  it('aborts through signal', async () => {
    const fetchMock = vi.fn((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
      }),
    ) as unknown as typeof fetch;
    const http = new HttpClient({ baseUrl: 'https://api.facilpay.io', fetch: fetchMock });
    const payments = new Payments(http);
    const controller = new AbortController();
    const promise = payments.exportStream(undefined, { signal: controller.signal } as any);
    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(FacilPayConnectionError);
  });

  it('does not consume/log response bodies via debug logger', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('secret-csv'));
        controller.close();
      },
    });
    const fetchMock = vi.fn(async () => new Response(stream, { status: 200 }));
    const debug = vi.fn();
    const http = new HttpClient({ baseUrl: 'https://api.facilpay.io', fetch: fetchMock, logger: { debug } });
    const payments = new Payments(http);

    const result = await payments.exportStream();
    // body not consumed yet
    expect(debug).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(debug.mock.calls[0]);
    expect(logged).toContain('[stream]');
    expect(logged).not.toContain('secret-csv');

    // still readable
    const text = await new Response(result).text();
    expect(text).toBe('secret-csv');
  });
});
