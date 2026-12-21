import { describe, expect, it, vi } from 'vitest';
import { subscribeToContractEvents } from './events';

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
