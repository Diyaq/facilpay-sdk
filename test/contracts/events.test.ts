import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { streamContractEvents } from '../../src/contracts/payment';
import { subscribeToContractEvents, type SorobanEventsRpc } from '../../src/contracts/events';

/**
 * Offline tests for the two Soroban event pollers. `getEvents` is a scripted
 * mock and all waiting goes through fake timers, so no test touches the
 * network or waits in real time.
 */

const CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const POLL_MS = 100;
const MAX_BACKOFF_MS = 250;

interface GetEventsRequest {
  startLedger?: number;
  cursor?: string;
  limit?: number;
  filters: Array<{ type: string; contractIds: string[]; topics?: unknown }>;
}

type GetEventsMock = Mock<(request: GetEventsRequest) => Promise<unknown>>;

function rawEvent(n: number) {
  return {
    id: `evt-${n}`,
    type: 'contract',
    ledger: 1000 + n,
    ledgerClosedAt: '2026-01-01T00:00:00Z',
    contractId: CONTRACT_ID,
    pagingToken: `pt-${n}`,
    topic: [nativeToScVal('payment', { type: 'symbol' })],
    value: nativeToScVal(BigInt(n), { type: 'u64' }),
    inSuccessfulContractCall: true,
    txHash: `tx-${n}`,
  };
}

function page(events: number[], cursor?: string) {
  return { latestLedger: 2000, events: events.map(rawEvent), ...(cursor ? { cursor } : {}) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function requestAt(getEvents: GetEventsMock, index: number): GetEventsRequest {
  const call = getEvents.mock.calls[index];
  if (!call) throw new Error(`getEvents was not called ${index + 1} time(s)`);
  return call[0];
}

/** Calls `next()` and advances fake time in poll-sized steps until it settles. */
async function nextWithTimers<T>(gen: AsyncGenerator<T, void, unknown>) {
  const pending = gen.next();
  let settled = false;
  const markSettled = () => {
    settled = true;
  };
  pending.then(markSettled, markSettled);
  for (let i = 0; i < 1000 && !settled; i += 1) {
    await vi.advanceTimersByTimeAsync(POLL_MS);
  }
  if (!settled) throw new Error('generator did not yield');
  return pending;
}

async function take<T>(gen: AsyncGenerator<T, void, unknown>, count: number): Promise<T[]> {
  const out: T[] = [];
  while (out.length < count) {
    const result = await nextWithTimers(gen);
    if (result.done) break;
    out.push(result.value);
  }
  return out;
}

/**
 * Asserts that the next `getEvents` call happens exactly `ms` after now:
 * not at `ms - 1`, and at `ms`.
 */
async function expectNextCallAfter(getEvents: GetEventsMock, ms: number, totalCalls: number) {
  await vi.advanceTimersByTimeAsync(ms - 1);
  expect(getEvents).toHaveBeenCalledTimes(totalCalls - 1);
  await vi.advanceTimersByTimeAsync(1);
  expect(getEvents).toHaveBeenCalledTimes(totalCalls);
}

interface StartOptions {
  startLedger?: number;
  signal?: AbortSignal;
}

interface Implementation {
  name: string;
  start(getEvents: GetEventsMock, options: StartOptions): AsyncGenerator<{ id: string }, void, unknown>;
}

const implementations: Implementation[] = [
  {
    name: 'streamContractEvents',
    start: (getEvents, { startLedger, signal }) =>
      streamContractEvents({ getEvents } as never, CONTRACT_ID, {
        startLedger: startLedger ?? 500,
        signal,
        pollIntervalMs: POLL_MS,
        maxPollIntervalMs: MAX_BACKOFF_MS,
      }),
  },
  {
    name: 'subscribeToContractEvents',
    start: (getEvents, { startLedger, signal }) =>
      subscribeToContractEvents({ getEvents } as unknown as SorobanEventsRpc, CONTRACT_ID, {
        startLedger: startLedger ?? 500,
        signal,
        pollIntervalMs: POLL_MS,
        maxBackoffMs: MAX_BACKOFF_MS,
      }),
  },
];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each(implementations)('$name', ({ start }) => {
  let getEvents: GetEventsMock;
  let controller: AbortController;

  beforeEach(() => {
    getEvents = vi.fn<(request: GetEventsRequest) => Promise<unknown>>();
    getEvents.mockResolvedValue(page([]));
    controller = new AbortController();
  });

  afterEach(() => {
    controller.abort();
  });

  it('uses startLedger for the first request and the cursor afterwards', async () => {
    getEvents.mockResolvedValueOnce(page([1], 'cursor-1')).mockResolvedValueOnce(page([2], 'cursor-2'));
    const gen = start(getEvents, { startLedger: 500, signal: controller.signal });

    await take(gen, 2);

    const first = requestAt(getEvents, 0);
    expect(first.startLedger).toBe(500);
    expect(first.cursor).toBeUndefined();
    expect(first.limit).toBe(100);
    expect(first.filters).toHaveLength(1);
    expect(first.filters[0]).toMatchObject({ type: 'contract', contractIds: [CONTRACT_ID] });

    const second = requestAt(getEvents, 1);
    expect(second.cursor).toBe('cursor-1');
    expect(second.startLedger).toBeUndefined();

    controller.abort();
    await gen.return();
  });

  it('yields events from several polls once each and in order', async () => {
    getEvents
      .mockResolvedValueOnce(page([1, 2], 'cursor-1'))
      .mockResolvedValueOnce(page([], 'cursor-1'))
      .mockResolvedValueOnce(page([3, 4], 'cursor-2'))
      .mockResolvedValueOnce(page([5], 'cursor-3'));
    const gen = start(getEvents, { signal: controller.signal });

    const events = await take(gen, 5);

    expect(events.map((e) => e.id)).toEqual(['evt-1', 'evt-2', 'evt-3', 'evt-4', 'evt-5']);
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
    expect(getEvents).toHaveBeenCalledTimes(4);
    expect(requestAt(getEvents, 1).cursor).toBe('cursor-1');
    expect(requestAt(getEvents, 2).cursor).toBe('cursor-1');
    expect(requestAt(getEvents, 3).cursor).toBe('cursor-2');

    controller.abort();
    await gen.return();
  });

  it('backs off exponentially on RPC errors, caps at the maximum and resets after a success', async () => {
    getEvents
      .mockRejectedValueOnce(new Error('rpc down 1'))
      .mockRejectedValueOnce(new Error('rpc down 2'))
      .mockRejectedValueOnce(new Error('rpc down 3'))
      .mockRejectedValueOnce(new Error('rpc down 4'))
      .mockResolvedValueOnce(page([1], 'cursor-1'))
      .mockRejectedValueOnce(new Error('rpc down 5'))
      .mockResolvedValueOnce(page([2], 'cursor-2'));
    const gen = start(getEvents, { signal: controller.signal });

    const firstNext = gen.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(getEvents).toHaveBeenCalledTimes(1);

    await expectNextCallAfter(getEvents, 100, 2); // base delay
    await expectNextCallAfter(getEvents, 200, 3); // doubled
    await expectNextCallAfter(getEvents, 250, 4); // 400 capped at maxBackoff
    await expectNextCallAfter(getEvents, 250, 5); // stays at the cap
    await expect(firstNext).resolves.toEqual({ done: false, value: expect.objectContaining({ id: 'evt-1' }) });

    const secondNext = gen.next();
    await expectNextCallAfter(getEvents, POLL_MS, 6); // regular poll interval, fails
    await expectNextCallAfter(getEvents, 100, 7); // backoff was reset to the base delay
    await expect(secondNext).resolves.toEqual({ done: false, value: expect.objectContaining({ id: 'evt-2' }) });

    controller.abort();
    await gen.return();
  });

  it('does not poll when aborted before the first request', async () => {
    controller.abort();
    const gen = start(getEvents, { signal: controller.signal });

    await expect(gen.next()).resolves.toEqual({ done: true, value: undefined });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getEvents).not.toHaveBeenCalled();
  });

  it('stops without yielding when aborted while a successful fetch is in flight', async () => {
    const inFlight = deferred<unknown>();
    getEvents.mockImplementationOnce(() => inFlight.promise);
    const gen = start(getEvents, { signal: controller.signal });

    const next = gen.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(getEvents).toHaveBeenCalledTimes(1);

    controller.abort();
    inFlight.resolve(page([1, 2], 'cursor-1'));

    await expect(next).resolves.toEqual({ done: true, value: undefined });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getEvents).toHaveBeenCalledTimes(1);
  });

  it('stops without backing off when aborted while a failing fetch is in flight', async () => {
    const inFlight = deferred<unknown>();
    getEvents.mockImplementationOnce(() => inFlight.promise);
    const gen = start(getEvents, { signal: controller.signal });

    const next = gen.next();
    await vi.advanceTimersByTimeAsync(0);

    controller.abort();
    inFlight.reject(new Error('rpc down'));

    await expect(next).resolves.toEqual({ done: true, value: undefined });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getEvents).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects with an AbortError and stops polling when aborted while waiting between polls', async () => {
    getEvents.mockResolvedValueOnce(page([1], 'cursor-1'));
    const gen = start(getEvents, { signal: controller.signal });

    await expect(gen.next()).resolves.toMatchObject({ done: false, value: { id: 'evt-1' } });

    const waiting = gen.next();
    await vi.advanceTimersByTimeAsync(POLL_MS / 2);
    expect(getEvents).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    controller.abort();

    await expect(waiting).rejects.toHaveProperty('name', 'AbortError');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getEvents).toHaveBeenCalledTimes(1);
    await expect(gen.next()).resolves.toEqual({ done: true, value: undefined });
  });

  it('rejects with an AbortError when aborted during an error backoff', async () => {
    getEvents.mockRejectedValueOnce(new Error('rpc down'));
    const gen = start(getEvents, { signal: controller.signal });

    const next = gen.next();
    await vi.advanceTimersByTimeAsync(POLL_MS / 2);
    expect(getEvents).toHaveBeenCalledTimes(1);

    controller.abort();

    await expect(next).rejects.toHaveProperty('name', 'AbortError');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getEvents).toHaveBeenCalledTimes(1);
  });
});

describe('streamContractEvents topic filters', () => {
  const symbol = (value: string) => nativeToScVal(value, { type: 'symbol' }).toXDR('base64');

  it('encodes topics as base64 XDR symbols in a single topic filter', async () => {
    const getEvents = vi.fn<(request: GetEventsRequest) => Promise<unknown>>().mockResolvedValue(page([1]));
    const controller = new AbortController();
    const gen = streamContractEvents({ getEvents } as never, CONTRACT_ID, {
      startLedger: 1,
      topics: ['payment', 'created'],
      signal: controller.signal,
    });

    await gen.next();

    expect(requestAt(getEvents, 0).filters[0]?.topics).toEqual([[symbol('payment'), symbol('created')]]);
    controller.abort();
    await gen.return();
  });

  it('omits the topic filter when no topics are given', async () => {
    const getEvents = vi.fn<(request: GetEventsRequest) => Promise<unknown>>().mockResolvedValue(page([1]));
    const controller = new AbortController();
    const gen = streamContractEvents({ getEvents } as never, CONTRACT_ID, {
      startLedger: 1,
      topics: [],
      signal: controller.signal,
    });

    await gen.next();

    expect(requestAt(getEvents, 0).filters[0]).not.toHaveProperty('topics');
    controller.abort();
    await gen.return();
  });

  it('decodes event topics and values to native values', async () => {
    const getEvents = vi.fn<(request: GetEventsRequest) => Promise<unknown>>().mockResolvedValue(page([7]));
    const controller = new AbortController();
    const gen = streamContractEvents({ getEvents } as never, CONTRACT_ID, {
      startLedger: 1,
      signal: controller.signal,
    });

    const { value } = await gen.next();

    expect(value).toEqual({
      id: 'evt-7',
      ledger: 1007,
      contractId: CONTRACT_ID,
      topics: ['payment'],
      value: 7n,
      inSuccessfulContractCall: true,
    });
    controller.abort();
    await gen.return();
  });
});

describe('subscribeToContractEvents topic filters and cursors', () => {
  it('forwards topic filters unchanged', async () => {
    const getEvents = vi.fn<(request: GetEventsRequest) => Promise<unknown>>().mockResolvedValue(page([1]));
    const controller = new AbortController();
    const topics = [['transfer'], ['mint', '*']];
    const gen = subscribeToContractEvents({ getEvents } as unknown as SorobanEventsRpc, CONTRACT_ID, {
      startLedger: 1,
      topics,
      signal: controller.signal,
    });

    await gen.next();

    expect(requestAt(getEvents, 0).filters[0]?.topics).toEqual([['transfer'], ['mint', '*']]);
    controller.abort();
    await gen.return();
  });

  it('omits the topic filter when no topics are given', async () => {
    const getEvents = vi.fn<(request: GetEventsRequest) => Promise<unknown>>().mockResolvedValue(page([1]));
    const controller = new AbortController();
    const gen = subscribeToContractEvents({ getEvents } as unknown as SorobanEventsRpc, CONTRACT_ID, {
      startLedger: 1,
      topics: [],
      signal: controller.signal,
    });

    await gen.next();

    expect(requestAt(getEvents, 0).filters[0]).not.toHaveProperty('topics');
    controller.abort();
    await gen.return();
  });

  it('falls back to the last paging token when the response has no cursor', async () => {
    const getEvents = vi
      .fn<(request: GetEventsRequest) => Promise<unknown>>()
      .mockResolvedValueOnce(page([1, 2]))
      .mockResolvedValueOnce(page([3]));
    const controller = new AbortController();
    const gen = subscribeToContractEvents({ getEvents } as unknown as SorobanEventsRpc, CONTRACT_ID, {
      startLedger: 1,
      pollIntervalMs: POLL_MS,
      signal: controller.signal,
    });

    await take(gen, 3);

    const second = requestAt(getEvents, 1);
    expect(second.cursor).toBe('pt-2');
    expect(second.startLedger).toBeUndefined();
    controller.abort();
    await gen.return();
  });

  it('passes raw topics and values through without decoding', async () => {
    const getEvents = vi.fn<(request: GetEventsRequest) => Promise<unknown>>().mockResolvedValue(page([3]));
    const controller = new AbortController();
    const gen = subscribeToContractEvents({ getEvents } as unknown as SorobanEventsRpc, CONTRACT_ID, {
      signal: controller.signal,
    });

    const { value } = await gen.next();
    const raw = rawEvent(3);

    expect(value).toEqual({
      id: 'evt-3',
      type: 'contract',
      ledger: 1003,
      ledgerClosedAt: raw.ledgerClosedAt,
      contractId: CONTRACT_ID,
      topics: raw.topic,
      value: raw.value,
      txHash: 'tx-3',
      pagingToken: 'pt-3',
    });
    expect(requestAt(getEvents, 0)).not.toHaveProperty('startLedger');
    controller.abort();
    await gen.return();
  });
});
