import { describe, expect, it } from 'vitest';
import { createApiError, FacilPayAPIError } from './errors';

describe('API error field-level messages', () => {
  it('joins array message bodies into a readable message and exposes details', () => {
    const err = createApiError(400, {
      body: { message: ['amount must be positive', 'currency is required'] },
      requestId: 'req_1',
    });
    expect(err).toBeInstanceOf(FacilPayAPIError);
    expect(err.message).toBe('amount must be positive; currency is required');
    expect(err.details).toEqual(['amount must be positive', 'currency is required']);
    expect(err.status).toBe(400);
    expect(err.requestId).toBe('req_1');
  });

  it('keeps string message bodies as-is', () => {
    const err = createApiError(422, { body: { message: 'Invalid email' } });
    expect(err.message).toBe('Invalid email');
    expect(err.details).toEqual([]);
  });

  it('falls back for empty array message bodies', () => {
    const err = createApiError(400, { body: { message: [] } });
    expect(err.message).toBe('Request failed with status 400');
    expect(err.details).toEqual([]);
  });

  it('falls back for missing message bodies', () => {
    const err = createApiError(404, { body: { error: 'not_found' } });
    expect(err.message).toBe('Request failed with status 404');
    expect(err.details).toEqual([]);
  });

  it('handles non-JSON string bodies', () => {
    const err = createApiError(502, { body: 'Bad gateway' });
    expect(err.message).toBe('Bad gateway');
    expect(err.details).toEqual([]);
  });

  it('handles non-JSON/unexpected bodies', () => {
    const err = createApiError(500, { body: 123 });
    expect(err.message).toBe('Request failed with status 500');
    expect(err.details).toEqual([]);
  });
});
