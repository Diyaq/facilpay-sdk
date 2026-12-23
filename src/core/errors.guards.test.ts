import { describe, expect, it } from 'vitest';
import {
  FacilPayAPIError,
  FacilPayConnectionError,
  FacilPayError,
  FacilPayValidationError,
  isFacilPayError,
  isFacilPayAPIError,
  isFacilPayConnectionError,
} from './errors';

describe('type guards', () => {
  it('recognizes FacilPayError instances', () => {
    const err = new FacilPayError('boom', { code: 'x' });
    expect(isFacilPayError(err)).toBe(true);
    expect(isFacilPayAPIError(err)).toBe(false);
    expect(isFacilPayConnectionError(err)).toBe(false);
  });

  it('recognizes FacilPayAPIError instances and narrows', () => {
    const err = new FacilPayAPIError('nope', { status: 400, requestId: 'r1' });
    expect(isFacilPayError(err)).toBe(true);
    expect(isFacilPayAPIError(err)).toBe(true);
    expect(isFacilPayConnectionError(err)).toBe(false);
    if (isFacilPayAPIError(err)) {
      // type narrowing
      expect(err.status).toBe(400);
      expect(err.requestId).toBe('r1');
    }
  });

  it('recognizes FacilPayConnectionError instances', () => {
    const err = new FacilPayConnectionError('offline');
    expect(isFacilPayError(err)).toBe(true);
    expect(isFacilPayConnectionError(err)).toBe(true);
    expect(isFacilPayAPIError(err)).toBe(false);
  });

  it('recognizes subclasses as FacilPayError', () => {
    expect(isFacilPayError(new FacilPayValidationError('bad'))).toBe(true);
  });

  it('recognizes a branded error from a simulated second copy', () => {
    // Simulate another copy/realm by creating a plain object with the same symbol brand.
    const brand = Symbol.for('@facilpay/sdk/FacilPayError');
    const apiBrand = Symbol.for('@facilpay/sdk/FacilPayAPIError');
    const fake = Object.assign(new Error('fake'), {
      name: 'FacilPayAPIError',
      status: 500,
      [brand]: true,
      [apiBrand]: true,
    });
    expect(isFacilPayError(fake)).toBe(true);
    expect(isFacilPayAPIError(fake)).toBe(true);
    expect(isFacilPayConnectionError(fake)).toBe(false);
  });

  it('rejects plain errors, null and non-objects', () => {
    expect(isFacilPayError(new Error('plain'))).toBe(false);
    expect(isFacilPayAPIError(new Error('plain'))).toBe(false);
    expect(isFacilPayConnectionError(new Error('plain'))).toBe(false);
    expect(isFacilPayError(null)).toBe(false);
    expect(isFacilPayError(undefined)).toBe(false);
    expect(isFacilPayError('boom')).toBe(false);
    expect(isFacilPayError({ name: 'FacilPayError', message: 'x' })).toBe(false);
  });

  it('does not rely on error.name alone', () => {
    const fake = { name: 'FacilPayAPIError', status: 400, message: 'x' };
    expect(isFacilPayAPIError(fake)).toBe(false);
  });
});
