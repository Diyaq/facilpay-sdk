import { describe, expect, it } from 'vitest';
import { FacilPayAPIError, FacilPayError } from './errors';

describe('error toJSON', () => {
  it('FacilPayError.toJSON returns name, message and code', () => {
    const err = new FacilPayError('boom', { code: 'E_BOOM' });
    expect(err.toJSON()).toEqual({
      name: 'FacilPayError',
      message: 'boom',
      code: 'E_BOOM',
    });
  });

  it('FacilPayAPIError.toJSON adds status, requestId and correlationId', () => {
    const err = new FacilPayAPIError('bad', {
      status: 400,
      requestId: 'req_123',
      correlationId: 'corr_456',
      body: { ok: false },
    });
    const json = err.toJSON();
    expect(json.name).toBe('FacilPayAPIError');
    expect(json.message).toBe('bad');
    expect(json.code).toBeUndefined();
    expect(json.status).toBe(400);
    expect(json.requestId).toBe('req_123');
    expect(json.correlationId).toBe('corr_456');
    expect(json.body).toEqual({ ok: false });
  });

  it('redacts API keys, webhook secrets and emails from body in JSON output', () => {
    const err = new FacilPayAPIError('Unauthorized', {
      status: 401,
      requestId: 'req_1',
      body: {
        message: 'Unauthorized',
        customer_email: 'person@example.com',
        email: 'other@test.org',
        authorization: 'Bearer secret-token',
        headers: {
          Authorization: 'ApiKey fp_live_ABC123SECRET',
          'x-api-key': 'fp_test_SecretKey999',
        },
        webhook_secret: 'whsec_topsecret123',
        nested: {
          note: 'contact person@example.com with whsec_abc123',
          token: 'fp_live_nestedtoken',
        },
      },
    });

    const text = JSON.stringify(err);
    expect(text).not.toContain('person@example.com');
    expect(text).not.toContain('other@test.org');
    expect(text).not.toContain('fp_live_ABC123SECRET');
    expect(text).not.toContain('fp_test_SecretKey999');
    expect(text).not.toContain('whsec_topsecret123');
    expect(text).not.toContain('whsec_abc123');
    expect(text).not.toContain('fp_live_nestedtoken');
    expect(text).not.toContain('Bearer secret-token');

    const json = err.toJSON() as any;
    expect(json.body.customer_email).toBe('[REDACTED_EMAIL]');
    expect(json.body.email).toBe('[REDACTED_EMAIL]');
    expect(json.body.authorization).toBe('[REDACTED]');
    expect(json.body.headers.Authorization).toBe('[REDACTED]');
    expect(json.body.headers['x-api-key']).toBe('[REDACTED]');
    expect(json.body.webhook_secret).toBe('[REDACTED]');
    expect(json.body.nested.note).not.toContain('person@example.com');
    expect(json.body.nested.note).not.toContain('whsec_abc123');
    expect(json.body.nested.token).toBe('[REDACTED]');
  });
});
