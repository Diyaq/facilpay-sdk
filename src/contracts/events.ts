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

/** Known payment contract events (discriminated by `kind`). */
export type PaymentContractEvent =
  | {
      kind: 'payment_created';
      event: ContractEvent;
      paymentId: bigint;
      customer: string;
      merchant: string;
      token: string;
      amount: bigint;
    }
  | {
      kind: 'installment_paid';
      event: ContractEvent;
      paymentId: bigint;
      payer: string;
      amount: bigint;
    }
  | {
      kind: 'payment_cancelled';
      event: ContractEvent;
      paymentId: bigint;
      caller: string;
    }
  | {
      kind: 'payment_completed';
      event: ContractEvent;
      paymentId: bigint;
    }
  | {
      kind: 'unknown';
      event: ContractEvent;
      topic: string;
    };

function toBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === 'string' && value !== '') return BigInt(value);
  // Last resort: keep it stable (never throw).
  return 0n;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function topicString(topics: unknown[]): string {
  return topics.map((t) => String(t)).join(':');
}

/**
 * Parse a decoded contract event into a typed payment-contract event.
 *
 * Unrecognised topics return a `{ kind: 'unknown' }` variant so contract
 * upgrades do not break consumers. This function never throws.
 */
export function parseContractEvent(event: ContractEvent): PaymentContractEvent {
  try {
    const topics = event.topics ?? [];
    const t0 = String(topics[0] ?? '').toLowerCase();
    const t1 = String(topics[1] ?? '').toLowerCase();
    const v = asRecord(event.value);

    // Topics are commonly ["payment", "<action>", ...] or ["<action>", ...].
    const action = t0 === 'payment' || t0 === 'pmt' ? t1 : t0;

    if (action === 'created' || action === 'payment_created' || action === 'create_payment') {
      return {
        kind: 'payment_created',
        event,
        paymentId: toBigInt(v?.id ?? v?.payment_id ?? topics[2] ?? 0n),
        customer: String(v?.customer ?? topics[3] ?? ''),
        merchant: String(v?.merchant ?? ''),
        token: String(v?.token ?? ''),
        amount: toBigInt(v?.amount ?? 0n),
      };
    }

    if (action === 'installment_paid' || action === 'installment' || action === 'pay_installment') {
      return {
        kind: 'installment_paid',
        event,
        paymentId: toBigInt(v?.payment_id ?? v?.id ?? topics[2] ?? 0n),
        payer: String(v?.payer ?? v?.customer ?? ''),
        amount: toBigInt(v?.amount ?? 0n),
      };
    }

    if (action === 'cancelled' || action === 'canceled' || action === 'payment_cancelled' || action === 'cancel_payment') {
      return {
        kind: 'payment_cancelled',
        event,
        paymentId: toBigInt(v?.payment_id ?? v?.id ?? topics[2] ?? 0n),
        caller: String(v?.caller ?? v?.customer ?? ''),
      };
    }

    if (action === 'completed' || action === 'payment_completed') {
      return {
        kind: 'payment_completed',
        event,
        paymentId: toBigInt(v?.payment_id ?? v?.id ?? topics[2] ?? 0n),
      };
    }

    return { kind: 'unknown', event, topic: topicString(topics) };
  } catch {
    return { kind: 'unknown', event, topic: topicString(event.topics ?? []) };
  }
}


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
