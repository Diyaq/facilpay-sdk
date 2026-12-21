import { describe, expect, it, vi } from 'vitest';
import { subscribeToContractEvents, parseContractEvent } from './events';
import type { ContractEvent, PaymentContractEvent } from './events';

function makeEvent(id: string) {
  return {
    id,
    ledger: 1,
    contractId: 'CABC',
    topic: [],
    value: undefined,
    inSuccessfulContractCall: true,
  };
}

describe('subscribeToContractEvents', () => {
  it('yields decoded events and stops when aborted', async () => {
    const server = {
      getEvents: vi.fn().mockResolvedValue({
        events: [makeEvent('e1')],
        cursor: 'c1',
      }),
    };

    const ac = new AbortController();
    const iter = subscribeToContractEvents(server as any, 'CABC', {
      startLedger: 1,
      signal: ac.signal,
      pollIntervalMs: 10,
      maxPollIntervalMs: 10,
    });

    const first = await iter.next();
    expect(first.value?.id).toBe('e1');

    ac.abort();
    // Should end cleanly (not throw) whether aborted while waiting/fetching.
    const second = await iter.next();
    expect(second.done).toBe(true);
  });

  it('ends cleanly when aborted during backoff wait', async () => {
    const ac = new AbortController();
    const server = {
      getEvents: vi.fn().mockImplementation(async () => {
        ac.abort();
        throw new Error('network');
      }),
    };

    const iter = subscribeToContractEvents(server as any, 'CABC', {
      startLedger: 1,
      signal: ac.signal,
      pollIntervalMs: 10,
      maxPollIntervalMs: 10,
    });

    const result = await iter.next();
    expect(result.done).toBe(true);
  });
});


describe('parseContractEvent', () => {
  const base: ContractEvent = {
    id: 'evt-1',
    ledger: 123,
    contractId: 'CABC',
    topics: [],
    value: undefined,
    inSuccessfulContractCall: true,
  };

  it('parses a payment_created event with bigint fields', () => {
    const parsed = parseContractEvent({
      ...base,
      topics: ['payment', 'created'],
      value: { id: 7n, customer: 'GCUST', merchant: 'GMERCH', token: 'CTOK', amount: 10000000n },
    });

    expect(parsed.kind).toBe('payment_created');
    if (parsed.kind === 'payment_created') {
      expect(parsed.paymentId).toBe(7n);
      expect(parsed.amount).toBe(10000000n);
      expect(parsed.customer).toBe('GCUST');
      // type-level narrowing check
      const _id: bigint = parsed.paymentId;
      expect(typeof _id).toBe('bigint');
    }
  });

  it('parses an installment_paid event', () => {
    const parsed = parseContractEvent({
      ...base,
      topics: ['payment', 'installment_paid'],
      value: { payment_id: 9n, payer: 'GPAYER', amount: 5n },
    });
    expect(parsed.kind).toBe('installment_paid');
    if (parsed.kind === 'installment_paid') {
      expect(parsed.paymentId).toBe(9n);
      expect(parsed.payer).toBe('GPAYER');
      expect(parsed.amount).toBe(5n);
    }
  });

  it('returns unknown variant for unrecognised topics and never throws', () => {
    const parsed = parseContractEvent({
      ...base,
      topics: ['payment', 'some_new_thing'],
      value: { weird: 'shape' },
    });
    expect(parsed.kind).toBe('unknown');
    if (parsed.kind === 'unknown') {
      expect(parsed.topic).toContain('some_new_thing');
      expect(parsed.event.id).toBe('evt-1');
    }
  });

  it('never throws on malformed input', () => {
    const parsed = parseContractEvent({
      ...base,
      topics: [null as any],
      value: 123 as any,
    });
    expect(parsed.kind).toBe('unknown');
  });
});

// Type-level narrowing sanity (compile-time)
type _Narrowed =
  Extract<PaymentContractEvent, { kind: 'payment_created' }> extends { paymentId: bigint; amount: bigint }
    ? true
    : never;
const _narrowOk: _Narrowed = true;
void _narrowOk;
