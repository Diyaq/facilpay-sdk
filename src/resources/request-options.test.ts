import { describe, expect, it, vi } from 'vitest';
import { HttpClient } from '../core/http';
import { FacilPayConnectionError } from '../core/errors';
import { DisputesResource } from './disputes';
import { RecurringPaymentsResource } from './recurring-payments';
import { PaymentLinksResource } from './payment-links';
import { ApiKeysResource } from './api-keys';
import { WebhooksResource } from './webhooks';
import { SettlementsResource } from './settlements';
import type { ResourceRequestOptions } from './request-options';

function createMockHttp() {
  return {
    request: vi.fn(async () => ({ data: {}, status: 200, headers: new Headers() })),
    get: vi.fn(async () => ({ data: [], total: 0, page: 1, limit: 20 })),
    post: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
  } as unknown as HttpClient & {
    request: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    patch: ReturnType<typeof vi.fn>;
  };
}

function abortedSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
}

const opts: ResourceRequestOptions = {
  signal: abortedSignal(),
  timeout: 1000,
  idempotencyKey: 'idem_1',
  headers: { 'X-Custom': 'yes' },
};

describe('resource request options (signal / timeout)', () => {
  it('disputes.create forwards signal, timeout, idempotencyKey and headers', async () => {
    const http = createMockHttp();
    const disputes = new DisputesResource(http);

    await disputes.create('pay_123', { reason: 'fraud' }, opts);

    expect(http.post).toHaveBeenCalledWith(
      expect.stringContaining('/dispute'),
      expect.anything(),
      expect.objectContaining({
        signal: opts.signal,
        timeout: 1000,
        idempotencyKey: 'idem_1',
        headers: { 'X-Custom': 'yes' },
      }),
    );
  });

  it('disputes.list forwards options to every page request', async () => {
    const http = createMockHttp();
    const disputes = new DisputesResource(http);

    const page = disputes.list({ status: 'OPENED' }, opts);
    await page;

    expect(http.get).toHaveBeenCalledWith(
      '/v1/disputes',
      expect.objectContaining({
        signal: opts.signal,
        timeout: 1000,
        params: expect.objectContaining({ status: 'OPENED', page: 1, limit: 20 }),
      }),
    );
  });

  it('disputes.retrieve forwards options', async () => {
    const http = createMockHttp();
    const disputes = new DisputesResource(http);
    await disputes.retrieve('dsp_1', opts);
    expect(http.get).toHaveBeenCalledWith('/v1/disputes/dsp_1', opts);
  });

  it('disputes.update forwards options', async () => {
    const http = createMockHttp();
    const disputes = new DisputesResource(http);
    await disputes.update('dsp_1', { status: 'UNDER_REVIEW' }, opts);
    expect(http.patch).toHaveBeenCalledWith('/v1/disputes/dsp_1', { status: 'UNDER_REVIEW' }, opts);
  });

  it('disputes.uploadEvidence forwards options', async () => {
    const http = createMockHttp();
    const disputes = new DisputesResource(http);
    const form = new FormData();
    await disputes.uploadEvidence('dsp_1', form, opts);
    expect(http.post).toHaveBeenCalledWith(
      '/v1/disputes/dsp_1/evidence',
      form,
      expect.objectContaining({ signal: opts.signal, timeout: 1000, idempotencyKey: 'idem_1' }),
    );
  });

  it('settlements.list forwards options to every page request', async () => {
    const http = createMockHttp();
    const settlements = new SettlementsResource(http);
    const page = settlements.list({ status: 'PAID' }, opts);
    await page;
    expect(http.get).toHaveBeenCalledWith(
      '/v1/settlements',
      expect.objectContaining({
        signal: opts.signal,
        timeout: 1000,
        params: expect.objectContaining({ status: 'PAID', page: 1, limit: 20 }),
      }),
    );
  });

  it('recurring-payments.list forwards options to every page request', async () => {
    const http = createMockHttp();
    (http.get as any).mockResolvedValue({ data: [], total: 0, limit: 20, offset: 0 });
    const recurring = new RecurringPaymentsResource(http);
    const signal = abortedSignal();

    const page = recurring.list({ status: 'active' }, { signal, timeout: 500 });
    await page;

    expect(http.get).toHaveBeenCalledWith(
      '/v1/recurring-payments',
      expect.objectContaining({ signal, timeout: 500, params: expect.objectContaining({ status: 'active' }) }),
    );
  });

  it('recurring-payments.pause forwards options', async () => {
    const http = createMockHttp();
    const recurring = new RecurringPaymentsResource(http);
    await recurring.pause('rp_1', opts);
    expect(http.post).toHaveBeenCalledWith('/v1/recurring-payments/rp_1/pause', {}, opts);
  });

  it('recurring-payments.resume forwards options', async () => {
    const http = createMockHttp();
    const recurring = new RecurringPaymentsResource(http);
    await recurring.resume('rp_1', opts);
    expect(http.post).toHaveBeenCalledWith('/v1/recurring-payments/rp_1/resume', {}, opts);
  });

  it('recurring-payments.cancel forwards options', async () => {
    const http = createMockHttp();
    const recurring = new RecurringPaymentsResource(http);
    await recurring.cancel('rp_1', opts);
    expect(http.post).toHaveBeenCalledWith('/v1/recurring-payments/rp_1/cancel', {}, opts);
  });

  it('payment-links.retrieve forwards signal and timeout', async () => {
    const http = createMockHttp();
    const links = new PaymentLinksResource(http, 'https://pay.facilpay.io');
    const signal = abortedSignal();

    await links.retrieve('tok_123', { signal, timeout: 500 });

    expect(http.request).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET', signal, timeout: 500 }),
    );
  });

  it('api-keys.retrieve forwards signal and timeout', async () => {
    const http = createMockHttp();
    const apiKeys = new ApiKeysResource(http);
    const signal = abortedSignal();

    await apiKeys.retrieve('key_123', { signal, timeout: 500 });

    expect(http.request).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET', signal, timeout: 500 }),
    );
  });

  it('webhooks.list forwards signal and timeout', async () => {
    const http = createMockHttp();
    const webhooks = new WebhooksResource(http);
    const signal = abortedSignal();

    await webhooks.list({ signal, timeout: 500 });

    expect(http.request).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET', signal, timeout: 500 }),
    );
  });

  it('aborts a real request when the signal is already aborted', async () => {
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const http = new HttpClient({ fetch });

    await expect(
      http.request({ path: '/disputes', signal: abortedSignal(), timeout: 5000 }),
    ).rejects.toThrow(FacilPayConnectionError);
  });

  it('times out a hanging request after the per-request timeout', async () => {
    const fetch = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    ) as unknown as typeof fetch;
    const http = new HttpClient({ fetch });

    await expect(http.request({ path: '/disputes', timeout: 20 })).rejects.toThrow(
      /timed out after 20ms/,
    );
  });
});
