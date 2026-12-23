import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { verifySignature, constructEvent, generateTestHeader } from './verify';
import { FacilPaySignatureVerificationError } from '../errors';

const SECRET = 'whsec_test_secret_123';
const OLD_SECRET = 'whsec_old_secret_456';
const PAYLOAD = JSON.stringify({ id: 'evt_123', type: 'payment.succeeded' });

function hmacHex(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

/** Build a `t=,v1=` header signed over `${t}.${payload}`, as facilpay-api does. */
function timestampedHeader(payload: string, secret: string, t: number): string {
  return `t=${t},v1=${hmacHex(`${t}.${payload}`, secret)}`;
}

describe('webhook signature verification', () => {
  beforeEach(() => {
    // verify.ts resolves node:crypto through a global require probe; ensure the
    // synchronous Node code path is available under vitest's ESM transform.
    vi.stubGlobal('require', createRequire(import.meta.url));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('accepts a valid signature (Node crypto path)', () => {
    expect(verifySignature(PAYLOAD, hmacHex(PAYLOAD, SECRET), SECRET)).toBe(true);
  });

  it('accepts a valid signature and returns the parsed event (WebCrypto path)', async () => {
    const event = await constructEvent<{ id: string }>(
      PAYLOAD,
      hmacHex(PAYLOAD, SECRET),
      SECRET,
    );
    expect(event).toEqual(JSON.parse(PAYLOAD));
  });

  it('rejects a tampered payload', async () => {
    const header = hmacHex(PAYLOAD, SECRET);
    const tampered = PAYLOAD.replace('succeeded', 'failed');
    expect(() => verifySignature(tampered, header, SECRET)).toThrow(
      FacilPaySignatureVerificationError,
    );
    await expect(constructEvent(tampered, header, SECRET)).rejects.toThrow(
      FacilPaySignatureVerificationError,
    );
  });

  it('rejects a wrong secret', async () => {
    const header = hmacHex(PAYLOAD, SECRET);
    expect(() => verifySignature(PAYLOAD, header, 'whsec_wrong')).toThrow(
      FacilPaySignatureVerificationError,
    );
    await expect(constructEvent(PAYLOAD, header, 'whsec_wrong')).rejects.toThrow(
      FacilPaySignatureVerificationError,
    );
  });

  it('rejects a missing signature header', async () => {
    expect(() => verifySignature(PAYLOAD, '', SECRET)).toThrow(
      FacilPaySignatureVerificationError,
    );
    await expect(constructEvent(PAYLOAD, '', SECRET)).rejects.toThrow(
      FacilPaySignatureVerificationError,
    );
  });

  it('rejects an expired timestamp', async () => {
    const now = Math.floor(Date.now() / 1000);
    const header = timestampedHeader(PAYLOAD, SECRET, now - 600);
    expect(() => verifySignature(PAYLOAD, header, SECRET, { tolerance: 300 })).toThrow(
      FacilPaySignatureVerificationError,
    );
    await expect(
      constructEvent(PAYLOAD, header, SECRET, { tolerance: 300 }),
    ).rejects.toThrow(FacilPaySignatureVerificationError);
  });

  it('accepts a fresh timestamp within tolerance', async () => {
    const now = Math.floor(Date.now() / 1000);
    const header = timestampedHeader(PAYLOAD, SECRET, now);
    expect(verifySignature(PAYLOAD, header, SECRET, { tolerance: 300 })).toBe(true);
    await expect(constructEvent(PAYLOAD, header, SECRET)).resolves.toEqual(JSON.parse(PAYLOAD));
  });

  it.each([
    ['old', OLD_SECRET],
    ['new', SECRET],
  ])(
    'constructEvent accepts a webhook signed with the %s rotation secret',
    async (_, signingSecret) => {
      const header = hmacHex(PAYLOAD, signingSecret);

      expect(verifySignature(PAYLOAD, header, [SECRET, OLD_SECRET])).toBe(true);
      await expect(constructEvent(PAYLOAD, header, [SECRET, OLD_SECRET])).resolves.toEqual(
        JSON.parse(PAYLOAD),
      );
    },
  );

  it('constructEvent rejects a signature that matches neither rotation secret', async () => {
    const header = hmacHex(PAYLOAD, 'whsec_unconfigured_secret');

    await expect(constructEvent(PAYLOAD, header, [SECRET, OLD_SECRET])).rejects.toThrow(
      FacilPaySignatureVerificationError,
    );
  });

  it('compares signatures in constant time (single-bit change fails)', () => {
    const valid = hmacHex(PAYLOAD, SECRET);
    const flipped = valid.slice(0, -1) + (valid.endsWith('0') ? '1' : '0');
    expect(() => verifySignature(PAYLOAD, flipped, SECRET)).toThrow(
      FacilPaySignatureVerificationError,
    );
  });

  it('evaluates every candidate when several signatures are provided', () => {
    const zeros = '00'.repeat(32);
    const header = `v1=${zeros},v1=${hmacHex(PAYLOAD, SECRET)}`;
    expect(verifySignature(PAYLOAD, header, SECRET)).toBe(true);
    expect(() => verifySignature(PAYLOAD, `v1=${zeros}`, SECRET)).toThrow(
      FacilPaySignatureVerificationError,
    );
  });
});

describe('webhook timestamp tolerance', () => {
  const NOW = 1_700_000_000;

  beforeEach(() => {
    vi.stubGlobal('require', createRequire(import.meta.url));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('signs the timestamp: a changed `t` fails verification', async () => {
    const header = timestampedHeader(PAYLOAD, SECRET, NOW - 1000);
    // Move the timestamp forward while keeping the original digest.
    const forged = header.replace(`t=${NOW - 1000}`, `t=${NOW}`);
    expect(() => verifySignature(PAYLOAD, forged, SECRET, { now: NOW })).toThrow(
      'Webhook signature verification failed.',
    );
    await expect(constructEvent(PAYLOAD, forged, SECRET, { now: NOW })).rejects.toThrow(
      'Webhook signature verification failed.',
    );
  });

  it('rejects a body-only digest in the timestamped format', () => {
    const header = `t=${NOW},v1=${hmacHex(PAYLOAD, SECRET)}`;
    expect(() => verifySignature(PAYLOAD, header, SECRET, { now: NOW })).toThrow(
      FacilPaySignatureVerificationError,
    );
  });

  it('enforces a 300 second tolerance by default', async () => {
    const atLimit = timestampedHeader(PAYLOAD, SECRET, NOW - 300);
    const expired = timestampedHeader(PAYLOAD, SECRET, NOW - 301);
    expect(verifySignature(PAYLOAD, atLimit, SECRET, { now: NOW })).toBe(true);
    expect(() => verifySignature(PAYLOAD, expired, SECRET, { now: NOW })).toThrow(
      'Webhook timestamp is outside the allowed tolerance.',
    );
    await expect(constructEvent(PAYLOAD, expired, SECRET, { now: NOW })).rejects.toThrow(
      'Webhook timestamp is outside the allowed tolerance.',
    );
  });

  it('bounds clock skew for timestamps in the future', () => {
    const slightlyAhead = timestampedHeader(PAYLOAD, SECRET, NOW + 120);
    const farAhead = timestampedHeader(PAYLOAD, SECRET, NOW + 301);
    expect(verifySignature(PAYLOAD, slightlyAhead, SECRET, { now: NOW })).toBe(true);
    expect(() => verifySignature(PAYLOAD, farAhead, SECRET, { now: NOW })).toThrow(
      'Webhook timestamp is outside the allowed tolerance.',
    );
  });

  it('accepts a custom tolerance', () => {
    const header = timestampedHeader(PAYLOAD, SECRET, NOW - 500);
    expect(verifySignature(PAYLOAD, header, SECRET, { now: NOW, tolerance: 600 })).toBe(true);
    expect(() => verifySignature(PAYLOAD, header, SECRET, { now: NOW, tolerance: 60 })).toThrow(
      FacilPaySignatureVerificationError,
    );
  });

  it('can be turned off with tolerance: false', async () => {
    const header = timestampedHeader(PAYLOAD, SECRET, NOW - 86_400);
    expect(verifySignature(PAYLOAD, header, SECRET, { now: NOW, tolerance: false })).toBe(true);
    await expect(
      constructEvent(PAYLOAD, header, SECRET, { now: NOW, tolerance: false }),
    ).resolves.toEqual(JSON.parse(PAYLOAD));
  });

  it('keeps accepting plain hex signatures without a timestamp', async () => {
    const header = hmacHex(PAYLOAD, SECRET);
    expect(verifySignature(PAYLOAD, header, SECRET, { now: NOW })).toBe(true);
    await expect(constructEvent(PAYLOAD, header, SECRET, { now: NOW })).resolves.toEqual(
      JSON.parse(PAYLOAD),
    );
  });

  it('rejects an empty timestamp', () => {
    const header = `t=,v1=${hmacHex(PAYLOAD, SECRET)}`;
    expect(() => verifySignature(PAYLOAD, header, SECRET)).toThrow(
      'Malformed timestamp in X-FacilPay-Signature header.',
    );
  });

  it('generateTestHeader produces timestamped headers', () => {
    const header = generateTestHeader(PAYLOAD, SECRET, { timestamp: NOW });
    expect(header).toBe(timestampedHeader(PAYLOAD, SECRET, NOW));
    expect(verifySignature(PAYLOAD, header, SECRET, { now: NOW })).toBe(true);

    const current = generateTestHeader(PAYLOAD, SECRET, { timestamp: true });
    expect(current).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verifySignature(PAYLOAD, current, SECRET)).toBe(true);

    expect(generateTestHeader(PAYLOAD, SECRET)).toBe(hmacHex(PAYLOAD, SECRET));
  });
});
