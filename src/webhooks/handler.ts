import { FacilPaySignatureVerificationError } from '../errors';
import type { StringMetadata } from '../types';
import { constructEvent, type ConstructEventOptions, type WebhookPayload } from './verify';
import type { WebhookEventStore } from './store';
import type {
  DisputeOpenedEvent,
  DisputeClosedEvent,
  DisputeUpdatedEvent,
  FacilPayEvent,
  PaymentLinkCreatedEvent,
  PaymentLinkExpiredEvent,
  PaymentLinkPaidEvent,
  PaymentCompletedEvent,
  PaymentCreatedEvent,
  PaymentExpiredEvent,
  PaymentFailedEvent,
  PaymentSplitProcessedEvent,
  RecurringPaymentCancelledEvent,
  RecurringPaymentChargedEvent,
  RecurringPaymentCreatedEvent,
  RecurringPaymentFailedEvent,
  RefundIssuedEvent,
  TestEvent,
  TransactionMultisigCompletedEvent,
  TransactionMultisigRequiredEvent,
  WebhookEventType,
} from './events';

// ---------------------------------------------------------------------------
// Per-event handler map — strongly typed per event type
// ---------------------------------------------------------------------------

/**
 * Map from every {@link WebhookEventType} to the event object it carries.
 * Used to infer the correct handler signature per key.
 *
 * @internal
 */
export interface WebhookEventMap<TMeta extends StringMetadata<TMeta> = Record<string, string>> {
  'payment.created': PaymentCreatedEvent<TMeta>;
  'payment.completed': PaymentCompletedEvent<TMeta>;
  'payment.failed': PaymentFailedEvent<TMeta>;
  'payment.expired': PaymentExpiredEvent<TMeta>;
  'payment.split_processed': PaymentSplitProcessedEvent<TMeta>;
  'payment_link.created': PaymentLinkCreatedEvent<TMeta>;
  'payment_link.paid': PaymentLinkPaidEvent<TMeta>;
  'payment_link.expired': PaymentLinkExpiredEvent<TMeta>;
  'refund.issued': RefundIssuedEvent;
  'dispute.opened': DisputeOpenedEvent;
  'dispute.updated': DisputeUpdatedEvent;
  'dispute.closed': DisputeClosedEvent;
  'recurring_payment.created': RecurringPaymentCreatedEvent<TMeta>;
  'recurring_payment.charged': RecurringPaymentChargedEvent<TMeta>;
  'recurring_payment.failed': RecurringPaymentFailedEvent<TMeta>;
  'recurring_payment.cancelled': RecurringPaymentCancelledEvent<TMeta>;
  'transaction.multisig_required': TransactionMultisigRequiredEvent;
  'transaction.multisig_completed': TransactionMultisigCompletedEvent;
  test: TestEvent;
}

/** An async or sync handler for a specific event type. */
export type WebhookEventHandler<
  K extends WebhookEventType,
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> = (event: WebhookEventMap<TMeta>[K]) => void | Promise<void>;

/** The `on` map passed to {@link createWebhookHandler}. */
export type WebhookHandlerMap<TMeta extends StringMetadata<TMeta> = Record<string, string>> = {
  [K in WebhookEventType]?: WebhookEventHandler<K, TMeta>;
};

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface WebhookHandlerOptions<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> extends ConstructEventOptions {
  /**
   * The endpoint signing secret (`whsec_…`). Pass an array of two secrets
   * during key rotation — both are tried before rejecting.
   */
  secret: string | string[];

  /**
   * Per-event handlers. Only the types you list are called; unrecognised types
   * are silently ignored. The handler receives a narrowed event object whose
   * `data` field is typed for the specific event.
   *
   * @example
   * ```ts
   * on: {
   *   'payment.completed': async (event) => {
   *     await db.markPaid(event.data.id);
   *   },
   *   'refund.issued': async (event) => {
   *     await db.recordRefund(event.data.id, event.data.paymentId);
   *   },
   * }
   * ```
   */
  on: WebhookHandlerMap<TMeta>;
}

type DispatchOutcome = 'bad_signature' | 'ok' | 'duplicate' | 'handler_error';

// ---------------------------------------------------------------------------
// Shared verification + dispatch
// ---------------------------------------------------------------------------

async function verifyAndDispatch<TMeta extends StringMetadata<TMeta>>(
  rawBody: WebhookPayload,
  signature: string | null | undefined,
  options: WebhookHandlerOptions<TMeta>,
): Promise<'bad_signature' | 'ok' | 'handler_error'> {
  if (!signature) {
    return 'bad_signature';
  }

  let event: FacilPayEvent<TMeta>;
  try {
    event = await constructEvent<FacilPayEvent<TMeta>>(rawBody, signature, options.secret, {
      tolerance: options.tolerance,
      now: options.now,
    });
  } catch (err) {
    if (err instanceof FacilPaySignatureVerificationError) {
      return 'bad_signature';
    }
    throw err;
  }

  const handler = options.on[event.type as WebhookEventType] as
    WebhookEventHandler<WebhookEventType, TMeta> | undefined;

  if (!handler) {
    return 'ok';
  }

  const store = options.store;
  const eventId = typeof event.id === 'string' && event.id.length > 0 ? event.id : undefined;
  if (store && eventId) {
    let claimed: boolean;
    try {
      claimed = await store.claim(eventId);
    } catch {
      // The store is unavailable: answer 500 so the delivery is retried later.
      return 'handler_error';
    }
    if (!claimed) {
      return 'duplicate';
    }
  }

  try {
    await handler(event as never);
  } catch {
    if (store && eventId) {
      try {
        await store.release(eventId);
      } catch {
        // Nothing more to do: the handler error is what gets reported.
      }
    }
    return 'handler_error';
  }

  return 'ok';
}

// ---------------------------------------------------------------------------
// Fetch adapter (Next.js App Router, Hono, Cloudflare Workers, Bun)
// ---------------------------------------------------------------------------

export type FetchWebhookHandler = (request: Request) => Promise<Response>;

/**
 * Build a Fetch-compatible webhook handler for use in Next.js App Router
 * (`route.ts`), Hono, Cloudflare Workers, or any other runtime that deals in
 * standard `Request` / `Response` objects.
 *
 * The handler:
 * - Reads the raw body from the `Request` before any JSON parsing.
 * - Returns `400` when the `X-FacilPay-Signature` header is missing.
 * - Returns `400` when the signature is wrong or the payload was tampered with.
 * - Returns `500` when your handler throws.
 * - Returns `200 { received: true }` on success.
 * - Returns `200 { received: true, duplicate: true }` without calling your
 *   handler when `store` already holds the event ID.
 *
 * @example Next.js App Router (`app/api/webhooks/facilpay/route.ts`):
 * ```ts
 * import { createWebhookHandler } from '@facilpay/sdk';
 *
 * export const runtime = 'nodejs';
 *
 * const handler = createWebhookHandler({
 *   secret: process.env.FACILPAY_WEBHOOK_SECRET!,
 *   on: {
 *     'payment.completed': async (event) => {
 *       await db.markPaid(event.data.id);
 *     },
 *   },
 * });
 *
 * export { handler as POST };
 * ```
 */
export function createWebhookHandler<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
  options: WebhookHandlerOptions<TMeta>,
): FetchWebhookHandler;

// ---------------------------------------------------------------------------
// Express adapter
// ---------------------------------------------------------------------------

// Minimal typings so the SDK stays dependency-free (no `@types/express`).
export interface ExpressRequest {
  headers: Record<string, string | string[] | undefined>;
  body: Buffer | unknown;
  get(name: string): string | undefined;
}

export interface ExpressResponse {
  sendStatus(code: number): void;
  status(code: number): { json(body: unknown): void };
}

export type NextFunction = (err?: unknown) => void;

export type ExpressWebhookHandler = (
  req: ExpressRequest,
  res: ExpressResponse,
  next: NextFunction,
) => Promise<void>;

/**
 * Build an Express webhook middleware for use with `express.raw()`.
 *
 * Register the route **before** `express.json()` and add
 * `express.raw({ type: 'application/json' })` as the preceding middleware so
 * the body reaches this handler as a `Buffer`.
 *
 * - Returns `400` on a missing or invalid signature.
 * - Returns `500` when your handler throws.
 * - Returns `200` on success, and for a duplicate when `store` is set.
 *
 * @example
 * ```ts
 * import { createWebhookHandler } from '@facilpay/sdk';
 * import express from 'express';
 *
 * const webhookHandler = createWebhookHandler.express({
 *   secret: process.env.FACILPAY_WEBHOOK_SECRET!,
 *   on: {
 *     'payment.completed': async (event) => {
 *       console.log('paid', event.data.id);
 *     },
 *   },
 * });
 *
 * app.post(
 *   '/webhooks/facilpay',
 *   express.raw({ type: 'application/json' }),
 *   webhookHandler,
 * );
 * ```
 */
export function createWebhookHandler<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
  options: WebhookHandlerOptions<TMeta>,
): ExpressWebhookHandler;

// ---------------------------------------------------------------------------
// Overload implementation — returns both adapter types via `.express` property
// ---------------------------------------------------------------------------

export function createWebhookHandler<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
  options: WebhookHandlerOptions<TMeta>,
): FetchWebhookHandler {
  // Fetch (default) handler
  const fetchHandler: FetchWebhookHandler = async (request: Request): Promise<Response> => {
    const rawBody = await request.text();
    const signature = request.headers.get('x-facilpay-signature');

    const outcome = await verifyAndDispatch(rawBody, signature, options);

    switch (outcome) {
      case 'bad_signature':
        return Response.json({ error: 'Invalid webhook signature.' }, { status: 400 });
      case 'handler_error':
        return Response.json({ error: 'Internal server error.' }, { status: 500 });
      case 'duplicate':
        return Response.json({ received: true, duplicate: true }, { status: 200 });
      default:
        return Response.json({ received: true }, { status: 200 });
    }
  };

  return fetchHandler;
}

/**
 * Build an Express webhook middleware. Identical options to
 * {@link createWebhookHandler}; the only difference is the calling convention
 * (`req, res, next`).
 */
createWebhookHandler.express = function expressAdapter<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
>(options: WebhookHandlerOptions<TMeta>): ExpressWebhookHandler {
  return async (req: ExpressRequest, res: ExpressResponse, next: NextFunction): Promise<void> => {
    // Express with express.raw() delivers the body as a Buffer.
    // Fall back to a string for frameworks that pre-parse it as text.
    let rawBody: WebhookPayload;
    if (Buffer.isBuffer(req.body)) {
      rawBody = req.body;
    } else if (typeof req.body === 'string') {
      rawBody = req.body;
    } else {
      res
        .status(400)
        .json({ error: 'Raw body unavailable. Add express.raw() before this handler.' });
      return;
    }

    const signature = req.get('x-facilpay-signature') ?? req.get('X-FacilPay-Signature');

    const outcome = await verifyAndDispatch(rawBody, signature, options);

    switch (outcome) {
      case 'bad_signature':
        res.status(400).json({ error: 'Invalid webhook signature.' });
        return;
      case 'handler_error':
        res.status(500).json({ error: 'Internal server error.' });
        return;
      case 'duplicate':
        res.status(200).json({ received: true, duplicate: true });
        return;
      default:
        res.status(200).json({ received: true });
    }
  };
};
