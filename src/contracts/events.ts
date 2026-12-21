import { nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { SorobanRpc } from '@stellar/stellar-sdk';

/** Options for subscribing to contract events. */
export interface ContractEventOptions {
  /** Ledger to start streaming from (inclusive). */
  startLedger: number;
  /** Optional topic filter (e.g. `['payment', 'created']`). */
  topics?: string[];
  /** Optional abort signal to stop the iterator. */
  signal?: AbortSignal;
  /** Base backoff in ms between polls (defaults to 1000). */
  pollIntervalMs?: number;
  /** Maximum backoff in ms (defaults to 30000). */
  maxPollIntervalMs?: number;
}

/** Back-compat alias. */
export type ContractEventsOptions = ContractEventOptions;

/** A decoded, typed contract event. */
export interface ContractEvent<T = unknown> {
  /** Event id, usable as a pagination cursor. */
  id: string;
  /** Ledger the event was emitted in. */
  ledger: number;
  /** Contract that emitted the event. */
  contractId: string;
  /** Event topics, decoded to native values. */
  topics: unknown[];
  /** Event payload, decoded to a native value. */
  value: T;
  /** Whether the transaction that emitted the event succeeded. */
  inSuccessfulContractCall: boolean;
}

interface EventsServer {
  getEvents(request: any): Promise<any>;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function decodeEvent(raw: SorobanRpc.Api.EventResponse): ContractEvent {
  return {
    id: raw.id,
    ledger: raw.ledger,
    contractId: raw.contractId ?? '',
    topics: (raw.topic ?? []).map((t: xdr.ScVal) => scValToNative(t)),
    value: raw.value ? scValToNative(raw.value) : undefined,
    inSuccessfulContractCall: raw.inSuccessfulContractCall,
  };
}

/**
 * Poll Soroban RPC `getEvents` with cursor handling and exponential backoff,
 * yielding decoded events until aborted.
 *
 * Shared by the payment, escrow and refund contract bindings.
 */
export async function* subscribeToContractEvents(
  server: EventsServer,
  contractId: string,
  options: ContractEventOptions,
): AsyncGenerator<ContractEvent, void, unknown> {
  const { startLedger, topics, signal } = options;
  const baseInterval = options.pollIntervalMs ?? 1000;
  const maxInterval = options.maxPollIntervalMs ?? 30000;

  let cursor: string | undefined;
  let backoff = baseInterval;

  while (!signal?.aborted) {
    try {
      const response = await server.getEvents({
        startLedger: cursor ? undefined : startLedger,
        cursor,
        filters: [
          {
            type: 'contract',
            contractIds: [contractId],
            ...(topics && topics.length > 0
              ? {
                  topics: [
                    topics.map((t) =>
                      nativeToScVal(t, { type: 'symbol' }).toXDR('base64'),
                    ),
                  ],
                }
              : {}),
          },
        ],
        limit: 100,
      });

      backoff = baseInterval;

      for (const event of response.events ?? []) {
        if (signal?.aborted) return;
        yield decodeEvent(event as SorobanRpc.Api.EventResponse);
      }

      if (response.cursor) {
        cursor = response.cursor;
      }

      if (signal?.aborted) return;
      await sleep(baseInterval, signal);
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) return;
      try {
        await sleep(backoff, signal);
      } catch (sleepErr) {
        if (signal?.aborted || isAbortError(sleepErr)) return;
        throw sleepErr;
      }
      backoff = Math.min(backoff * 2, maxInterval);
    }
  }
}
