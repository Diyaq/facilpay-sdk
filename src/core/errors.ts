import { redactForLog } from './redaction';

const FACILPAY_ERROR_BRAND = Symbol.for('@facilpay/sdk/FacilPayError');
const FACILPAY_API_ERROR_BRAND = Symbol.for('@facilpay/sdk/FacilPayAPIError');
const FACILPAY_CONNECTION_ERROR_BRAND = Symbol.for('@facilpay/sdk/FacilPayConnectionError');

/**
 * Base error for all FacilPay SDK errors.
 */
export class FacilPayError extends Error {
  /** Machine-readable error code, when the throw site provides one. */
  public readonly code?: string;

  constructor(message: string, options?: { code?: string }) {
    super(message);
    this.name = 'FacilPayError';
    this.code = options?.code;
    (this as any)[FACILPAY_ERROR_BRAND] = true;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      message: this.message,
      code: this.code,
    };
  }
}

/**
 * Thrown when client-side validation rejects parameters before any request
 * is made (e.g. malformed idempotency keys or invalid resource arguments).
 */
export class FacilPayValidationError extends FacilPayError {
  /** Machine-readable failure code, when available. */
  public override readonly code?: string;

  constructor(message: string, options?: { code?: string }) {
    super(message, options);
    this.name = 'FacilPayValidationError';
    this.code = options?.code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when the SDK cannot reach the API (network failure, DNS error,
 * or a request that exceeded its configured timeout).
 */
export class FacilPayConnectionError extends FacilPayError {
  /** The underlying cause, when available (e.g. the original AbortError). */
  public readonly cause?: unknown;

  constructor(message = 'Failed to connect to the FacilPay API', cause?: unknown) {
    super(message);
    this.name = 'FacilPayConnectionError';
    this.cause = cause;
    (this as any)[FACILPAY_CONNECTION_ERROR_BRAND] = true;
  }
}

/**
 * Thrown when a request exceeds its configured timeout.
 */
export class FacilPayTimeoutError extends FacilPayConnectionError {
  public readonly timeoutMs: number;

  constructor(timeoutMs: number, cause?: unknown) {
    super(`Request timed out after ${timeoutMs}ms`, cause);
    this.name = 'FacilPayTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Thrown when a request is aborted by the caller.
 */
export class FacilPayAbortError extends FacilPayConnectionError {
  constructor(cause?: unknown) {
    super('Request was aborted', cause);
    this.name = 'FacilPayAbortError';
  }
}

/**
 * Thrown when a webhook signature is missing, malformed, or does not match
 * the expected HMAC digest for the provided secret(s).
 */
export class FacilPaySignatureVerificationError extends FacilPayError {
  constructor(message: string) {
    super(message);
    this.name = 'FacilPaySignatureVerificationError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when the API responds with a non-2xx status code.
 */
export class FacilPayAPIError extends FacilPayError {
  public readonly status: number;
  public readonly requestId?: string;
  public readonly correlationId?: string;
  public readonly body?: unknown;
  /** Field-level validation messages, when the API returns them. */
  public readonly details: string[];

  constructor(
    message: string,
    options: {
      status: number;
      requestId?: string;
      correlationId?: string;
      body?: unknown;
      details?: string[];
    },
  ) {
    super(message);
    this.name = 'FacilPayAPIError';
    this.status = options.status;
    this.requestId = options.requestId;
    this.correlationId = options.correlationId;
    this.body = options.body;
    this.details = options.details ?? [];
    (this as any)[FACILPAY_API_ERROR_BRAND] = true;
  }

  toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      status: this.status,
      requestId: this.requestId,
      correlationId: this.correlationId,
      details: this.details,
      ...(this.body !== undefined ? { body: redactForLog(this.body) } : {}),
    };
  }
}

function extractDetailsFromBody(body: unknown): string[] {
  if (body !== null && typeof body === 'object') {
    const message = (body as { message?: unknown }).message;
    if (Array.isArray(message)) {
      return message.filter((m): m is string => typeof m === 'string');
    }
  }
  return [];
}

function extractMessageFromBody(body: unknown, status: number): string {
  if (typeof body === 'string' && body.length > 0) return body;
  if (body !== null && typeof body === 'object') {
    const message = (body as { message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0) return message;
    if (Array.isArray(message)) {
      const parts = message.filter((m): m is string => typeof m === 'string');
      if (parts.length > 0) return parts.join('; ');
    }
  }
  return `Request failed with status ${status}`;
}

export function createApiError(
  status: number,
  options: { body?: unknown; requestId?: string; correlationId?: string; retryAfter?: number } = {},
): FacilPayAPIError {
  const { body, requestId, correlationId } = options;
  return new FacilPayAPIError(extractMessageFromBody(body, status), {
    status,
    requestId,
    correlationId,
    body,
    details: extractDetailsFromBody(body),
  });
}

function hasBrand(err: unknown, brand: symbol): boolean {
  return typeof err === 'object' && err !== null && (err as Record<symbol, unknown>)[brand] === true;
}

export function isFacilPayError(err: unknown): err is FacilPayError {
  return hasBrand(err, FACILPAY_ERROR_BRAND);
}

export function isFacilPayAPIError(err: unknown): err is FacilPayAPIError {
  return hasBrand(err, FACILPAY_API_ERROR_BRAND);
}

export function isFacilPayConnectionError(err: unknown): err is FacilPayConnectionError {
  return hasBrand(err, FACILPAY_CONNECTION_ERROR_BRAND);
}



