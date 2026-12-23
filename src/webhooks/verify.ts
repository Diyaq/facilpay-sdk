import { FacilPaySignatureVerificationError } from '../errors';

export type WebhookPayload = string | Uint8Array | Buffer;

/** Default timestamp tolerance, in seconds, applied when a header carries `t=`. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

export interface ConstructEventOptions {
  /**
   * Maximum allowed difference, in seconds, between the signed timestamp in a
   * `t=<ts>,v1=<hex>` header and the current time. Applies in both directions,
   * so it also bounds clock skew. Defaults to {@link DEFAULT_TOLERANCE_SECONDS}
   * (300). Pass `false` to turn the check off. Plain hex headers carry no
   * timestamp and are never checked.
   */
  tolerance?: number | false;
  /**
   * Current time in seconds, used for timestamp tolerance checks. Defaults to
   * `Math.floor(Date.now() / 1000)`. Exposed for deterministic tests.
   */
  now?: number;
}

const HEX_RE = /^[0-9a-fA-F]+$/;

function isBytes(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array || (typeof Buffer !== 'undefined' && Buffer.isBuffer(value));
}

function toBytes(payload: WebhookPayload): Uint8Array {
  if (typeof payload === 'string') {
    return new TextEncoder().encode(payload);
  }
  if (isBytes(payload)) {
    return payload;
  }
  throw new FacilPaySignatureVerificationError(
    'Webhook payload must be the raw request body as a string, Uint8Array, or Buffer. ' +
      'Do not pass a parsed object: verify the signature against the raw body before parsing JSON.',
  );
}

function normalizeSecrets(secret: string | string[]): string[] {
  const secrets = Array.isArray(secret) ? secret : [secret];
  if (secrets.length === 0 || secrets.some((s) => typeof s !== 'string' || s.length === 0)) {
    throw new FacilPaySignatureVerificationError(
      'A webhook signing secret (or non-empty array of secrets) is required.',
    );
  }
  return secrets;
}

interface ParsedSignature {
  signatures: string[];
  timestamp?: number;
  /** The `t` value exactly as it appeared in the header; it is part of the signed payload. */
  rawTimestamp?: string;
}

function parseSignatureHeader(signature: string): ParsedSignature {
  if (typeof signature !== 'string' || signature.length === 0) {
    throw new FacilPaySignatureVerificationError('Missing X-FacilPay-Signature header.');
  }

  // Support both the plain hex digest and a `t=<ts>,v1=<hex>` scheme. In the
  // timestamped scheme the HMAC covers `${t}.${body}`, matching how
  // facilpay-api builds its signed payload, so `t` cannot be altered.
  if (signature.includes('=')) {
    const parts = signature.split(',');
    const signatures: string[] = [];
    let timestamp: number | undefined;
    let rawTimestamp: string | undefined;
    for (const part of parts) {
      const [key, value = ''] = part.split('=', 2).map((p) => p.trim());
      if (key === 't') {
        const parsed = Number(value);
        if (value.length === 0 || !Number.isFinite(parsed)) {
          throw new FacilPaySignatureVerificationError(
            'Malformed timestamp in X-FacilPay-Signature header.',
          );
        }
        timestamp = parsed;
        rawTimestamp = value;
      } else if (key === 'v1' || key === 'v0') {
        signatures.push(value);
      }
    }
    if (signatures.length === 0) {
      throw new FacilPaySignatureVerificationError(
        'Malformed X-FacilPay-Signature header: no signature value found.',
      );
    }
    return { signatures, timestamp, rawTimestamp };
  }

  return { signatures: [signature.trim()] };
}

function assertHex(value: string): void {
  if (value.length === 0 || value.length % 2 !== 0 || !HEX_RE.test(value)) {
    throw new FacilPaySignatureVerificationError(
      'Malformed X-FacilPay-Signature header: expected a hex-encoded HMAC-SHA256 digest.',
    );
  }
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function getNodeCrypto(): typeof import('node:crypto') | undefined {
  try {
    const req = typeof require === 'function' ? require : undefined;
    if (req) {
      return req('node:crypto');
    }
  } catch {
    // Not running on Node or crypto unavailable; fall back to Web Crypto.
  }
  return undefined;
}

function computeNodeHmac(
  payload: Uint8Array,
  secret: string,
  nodeCrypto: typeof import('node:crypto'),
): Uint8Array {
  return nodeCrypto.createHmac('sha256', secret).update(payload).digest();
}

async function computeWebHmac(payload: Uint8Array, secret: string): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new FacilPaySignatureVerificationError(
      'No crypto implementation available: expected node:crypto or Web Crypto (crypto.subtle).',
    );
  }
  const key = await subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const digest = await subtle.sign('HMAC', key, payload);
  return new Uint8Array(digest);
}

function checkTolerance(
  timestamp: number | undefined,
  options: ConstructEventOptions | undefined,
): void {
  if (timestamp === undefined) {
    return;
  }
  const tolerance = options?.tolerance ?? DEFAULT_TOLERANCE_SECONDS;
  if (tolerance === false) {
    return;
  }
  const now = options?.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > tolerance) {
    throw new FacilPaySignatureVerificationError(
      'Webhook timestamp is outside the allowed tolerance.',
    );
  }
}

/**
 * Build the bytes covered by the HMAC: the raw body for plain hex headers, or
 * `${t}.${body}` when the header carries a timestamp.
 */
function signedPayload(body: Uint8Array, rawTimestamp: string | undefined): Uint8Array {
  if (rawTimestamp === undefined) {
    return body;
  }
  const prefix = new TextEncoder().encode(`${rawTimestamp}.`);
  const out = new Uint8Array(prefix.length + body.length);
  out.set(prefix, 0);
  out.set(body, prefix.length);
  return out;
}

function matchesAny(expected: Uint8Array, candidates: string[]): boolean {
  let matched = false;
  for (const candidate of candidates) {
    assertHex(candidate);
    const provided = hexToBytes(candidate);
    // Evaluate every candidate to keep timing independent of which one matches.
    if (constantTimeEqual(expected, provided)) {
      matched = true;
    }
  }
  return matched;
}

/**
 * Verify a webhook signature against one or more endpoint secrets.
 *
 * Accepts the raw request body (string, Uint8Array, or Buffer) and the value of
 * the `X-FacilPay-Signature` header. Uses `node:crypto` synchronously when
 * available and falls back to Web Crypto (`crypto.subtle`) on edge runtimes.
 *
 * @throws {FacilPaySignatureVerificationError} on missing header, malformed
 * hex, or signature mismatch.
 */
export function verifySignature(
  payload: WebhookPayload,
  signature: string,
  secret: string | string[],
  options?: ConstructEventOptions,
): boolean {
  const body = toBytes(payload);
  const secrets = normalizeSecrets(secret);
  const { signatures, timestamp, rawTimestamp } = parseSignatureHeader(signature);
  checkTolerance(timestamp, options);
  const signed = signedPayload(body, rawTimestamp);

  const nodeCrypto = getNodeCrypto();
  if (nodeCrypto) {
    let matched = false;
    for (const s of secrets) {
      const expected = computeNodeHmac(signed, s, nodeCrypto);
      if (matchesAny(expected, signatures)) {
        matched = true;
      }
    }
    if (!matched) {
      throw new FacilPaySignatureVerificationError('Webhook signature verification failed.');
    }
    return true;
  }

  // Web Crypto path is async; surface a clear error for the sync entrypoint.
  throw new FacilPaySignatureVerificationError(
    'Synchronous verification requires node:crypto. Use Webhooks.constructEvent() on edge runtimes.',
  );
}

/**
 * Verify a webhook signature and return the parsed event.
 *
 * The raw body is verified before JSON parsing so tampered payloads never reach
 * application code. Works on Node and edge runtimes via Web Crypto.
 *
 * @throws {FacilPaySignatureVerificationError} on missing header, malformed
 * hex, or signature mismatch.
 */
export async function constructEvent<T = unknown>(
  payload: WebhookPayload,
  signature: string,
  secret: string | string[],
  options?: ConstructEventOptions,
): Promise<T> {
  const body = toBytes(payload);
  const secrets = normalizeSecrets(secret);
  const { signatures, timestamp, rawTimestamp } = parseSignatureHeader(signature);
  checkTolerance(timestamp, options);
  const signed = signedPayload(body, rawTimestamp);

  let matched = false;
  for (const s of secrets) {
    const expected = await computeWebHmac(signed, s);
    if (matchesAny(expected, signatures)) {
      matched = true;
    }
  }
  if (!matched) {
    throw new FacilPaySignatureVerificationError('Webhook signature verification failed.');
  }

  const text = typeof payload === 'string' ? payload : new TextDecoder().decode(body);
  return JSON.parse(text) as T;
}

export interface GenerateTestHeaderOptions {
  /**
   * Produce a `t=<timestamp>,v1=<hex>` header signed over `${t}.${body}`.
   * Pass a Unix time in seconds, or `true` for the current time. When omitted,
   * a plain hex digest of the body is returned.
   */
  timestamp?: number | true;
}

/**
 * Generate a valid `X-FacilPay-Signature` header value for a payload and secret.
 * Intended for users' own tests.
 */
export function generateTestHeader(
  payload: WebhookPayload,
  secret: string,
  options?: GenerateTestHeaderOptions,
): string {
  const body = toBytes(payload);
  const nodeCrypto = getNodeCrypto();
  if (nodeCrypto) {
    if (options?.timestamp === undefined) {
      return bytesToHex(computeNodeHmac(body, secret, nodeCrypto));
    }
    const t = String(
      options.timestamp === true ? Math.floor(Date.now() / 1000) : options.timestamp,
    );
    const digest = bytesToHex(computeNodeHmac(signedPayload(body, t), secret, nodeCrypto));
    return `t=${t},v1=${digest}`;
  }
  throw new FacilPaySignatureVerificationError('generateTestHeader requires node:crypto.');
}

export const Webhooks = {
  verifySignature,
  constructEvent,
  generateTestHeader,
};
