import { describe, it, expect, vi } from 'vitest';
import { HttpClient } from '../src/core/http';

function createFakeTracer() {
  const spans: any[] = [];
  const tracer = {
    startSpan: vi.fn((name: string) => {
      const span = {
        name,
        attributes: {} as Record<string, unknown>,
        status: undefined as any,
        exceptions: [] as unknown[],
        ended: false,
        setAttribute: vi.fn((key: string, value: unknown) => {
          span.attributes[key] = value;
        }),
        setStatus: vi.fn((status: any) => {
          span.status = status;
        }),
        recordException: vi.fn((err: unknown) => {
          span.exceptions.push(err);
        }),
        end: vi.fn(() => {
          span.ended = true;
        }),
      };
      spans.push(span);
      return span;
    }),
  };
  return { tracer, spans };
}

describe('tracing', () => {
  it('creates a span per SDK call with method, path, status, attempt count and request id', async () => {
    const { tracer, spans } = createFakeTracer();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-request-id': 'req_123' },
      }),
    );

    const client = new HttpClient({
      baseUrl: 'https://api.facilpay.io',
      fetch: fetchMock as any,
      tracer,
    });

    await client.request({ method: 'GET', path: '/v1/payments/p_1' });

    expect(tracer.startSpan).toHaveBeenCalledTimes(1);
    expect(spans[0].name).toBe('facilpay.request');
    expect(spans[0].attributes['facilpay.method']).toBe('GET');
    expect(spans[0].attributes['facilpay.path']).toBe('/v1/payments/p_1');
    expect(spans[0].attributes['http.status_code']).toBe(200);
    expect(spans[0].attributes['facilpay.attempt_count']).toBe(1);
    expect(spans[0].attributes['facilpay.request_id']).toBe('req_123');
    expect(spans[0].ended).toBe(true);
    // No sensitive data.
    const values = JSON.stringify(spans[0].attributes);
    expect(values).not.toContain('Authorization');
    expect(values).not.toContain('fp_test');
    expect(values).not.toContain('@');
  });

  it('records exception and sets error status on failure', async () => {
    const { tracer, spans } = createFakeTracer();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'nope' }), {
        status: 500,
        headers: { 'content-type': 'application/json', 'x-request-id': 'req_fail' },
      }),
    );

    const client = new HttpClient({
      baseUrl: 'https://api.facilpay.io',
      fetch: fetchMock as any,
      tracer,
      maxRetries: 0,
    });

    await expect(client.request({ method: 'GET', path: '/v1/ping' })).rejects.toBeTruthy();

    expect(spans[0].attributes['http.status_code']).toBe(500);
    expect(spans[0].attributes['facilpay.request_id']).toBe('req_fail');
    expect(spans[0].attributes['facilpay.attempt_count']).toBe(1);
    expect(spans[0].status).toMatchObject({ code: 2 });
    expect(spans[0].exceptions.length).toBe(1);
    expect(spans[0].ended).toBe(true);
  });
});
