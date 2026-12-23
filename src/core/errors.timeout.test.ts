import { describe, expect, it } from 'vitest';
import {
  FacilPayAbortError,
  FacilPayConnectionError,
  FacilPayTimeoutError,
  isFacilPayConnectionError,
  isFacilPayError,
} from './errors';

describe('timeout and abort errors', () => {
  it('FacilPayTimeoutError extends FacilPayConnectionError and carries timeoutMs', () => {
    const cause = new Error('aborted');
    const err = new FacilPayTimeoutError(5000, cause);
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(FacilPayConnectionError);
    expect(err).toBeInstanceOf(FacilPayTimeoutError);
    expect(err.name).toBe('FacilPayTimeoutError');
    expect(err.message).toBe('Request timed out after 5000ms');
    expect(err.timeoutMs).toBe(5000);
    expect(err.cause).toBe(cause);
    expect(isFacilPayError(err)).toBe(true);
    expect(isFacilPayConnectionError(err)).toBe(true);
  });

  it('FacilPayAbortError extends FacilPayConnectionError and keeps cause', () => {
    const cause = new DOMException('The operation was aborted.', 'AbortError');
    const err = new FacilPayAbortError(cause);
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(FacilPayConnectionError);
    expect(err).toBeInstanceOf(FacilPayAbortError);
    expect(err.name).toBe('FacilPayAbortError');
    expect(err.message).toBe('Request was aborted');
    expect(err.cause).toBe(cause);
    expect(isFacilPayError(err)).toBe(true);
    expect(isFacilPayConnectionError(err)).toBe(true);
  });
});
