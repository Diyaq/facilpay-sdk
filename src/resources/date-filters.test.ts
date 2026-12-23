import { describe, expect, it, vi } from 'vitest';
import { FacilPayValidationError } from '../core/errors';
import { Payments } from './payments';
import { SettlementsResource } from './settlements';
import { Stellar } from './stellar';
import { ApiKeysResource } from './api-keys';
import { WebhooksResource } from './webhooks';
import { normalizeDateFilter } from './date-filters';

function mockHttp() {
  return {
    get: vi.fn(async () => ({ data: [], total: 0, page: 1, limit: 20 })),
    post: vi.fn(async () => ({})),
    request: vi.fn(async () => ({ data: [], total: 0, page: 1, limit: 20, status: 200, headers: new Headers() })),
  } as any;
}

describe('date filter normalization', () => {
  it('converts Date to ISO string and leaves strings unchanged', () => {
    const d = new Date('2026-01-02T03:04:05.000Z');
    expect(normalizeDateFilter('from', d)).toBe('2026-01-02T03:04:05.000Z');
    expect(normalizeDateFilter('from', '2026-01-02T03:04:05.000Z')).toBe('2026-01-02T03:04:05.000Z');
    expect(normalizeDateFilter('from', undefined)).toBeUndefined();
  });

  it('uses date-only format when requested', () => {
    const d = new Date('2026-01-02T23:59:59.000Z');
    expect(normalizeDateFilter('from', d, 'date')).toBe('2026-01-02');
  });

  it('throws on invalid Date before request', () => {
    expect(() => normalizeDateFilter('from', new Date('nope'))).toThrow(FacilPayValidationError);
  });
});

describe('date filters on resource methods', () => {
  it('payments.list accepts Date filters', async () => {
    const http = mockHttp();
    const payments = new Payments(http);
    const from = new Date('2026-01-01T00:00:00.000Z');
    await payments.list({ from, to: '2026-02-01T00:00:00.000Z' });
    expect(http.get).toHaveBeenCalledWith('/v1/payments', expect.objectContaining({
      params: expect.objectContaining({ from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' }),
    }));
  });

  it('payments.export accepts Date filters', async () => {
    const http = mockHttp();
    http.get.mockResolvedValue('csv');
    const payments = new Payments(http);
    await payments.export({ from: new Date('2026-01-01T00:00:00.000Z') });
    expect(http.get).toHaveBeenCalledWith('/v1/payments/export', expect.objectContaining({
      params: expect.objectContaining({ from: '2026-01-01T00:00:00.000Z' }),
    }));
  });

  it('settlements.list accepts Date filters as date-only', async () => {
    const http = mockHttp();
    const settlements = new SettlementsResource(http);
    const page = settlements.list({ from: new Date('2026-01-01T12:00:00.000Z'), to: '2026-01-31' });
    await page;
    expect(http.get).toHaveBeenCalledWith('/v1/settlements', expect.objectContaining({
      params: expect.objectContaining({ from: '2026-01-01', to: '2026-01-31' }),
    }));
  });

  it('stellar.transactions accepts Date filters', async () => {
    const http = mockHttp();
    http.get.mockResolvedValue([]);
    const stellar = new Stellar(http);
    await stellar.transactions({ from: new Date('2026-03-01T00:00:00.000Z'), to: '2026-03-02T00:00:00.000Z' });
    expect(http.get).toHaveBeenCalledWith('/v1/stellar/transactions', expect.objectContaining({
      params: expect.objectContaining({ from: '2026-03-01T00:00:00.000Z', to: '2026-03-02T00:00:00.000Z' }),
    }));
  });

  it('apiKeys.usage accepts Date filters', async () => {
    const http = mockHttp();
    http.request.mockResolvedValue({ data: [], total: 0 });
    const apiKeys = new ApiKeysResource(http);
    await apiKeys.usage('key_1', { from: new Date('2026-04-01T00:00:00.000Z'), to: '2026-04-02T00:00:00.000Z' });
    expect(http.request).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ from: '2026-04-01T00:00:00.000Z', to: '2026-04-02T00:00:00.000Z' }),
    }));
  });

  it('webhooks.listDeliveries accepts Date since filter', async () => {
    const http = mockHttp();
    const webhooks = new WebhooksResource(http);
    await webhooks.listDeliveries('wh_1', { since: new Date('2026-05-01T00:00:00.000Z') });
    expect(http.request).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ since: '2026-05-01T00:00:00.000Z' }),
    }));
  });

  it('throws before request on invalid Date', async () => {
    const http = mockHttp();
    const payments = new Payments(http);
    await expect(payments.list({ from: new Date('bad') })).rejects.toBeInstanceOf(FacilPayValidationError);
    expect(http.get).not.toHaveBeenCalled();
  });
});
