import type { Dispute } from '../resources/disputes';
import type { StellarTransaction } from '../resources/stellar';
import type { Payment, Refund, StringMetadata } from '../types';

/** A Stellar multisig transaction payload delivered via webhook. */
export type MultisigTransaction = StellarTransaction;

/**
 * The delivery envelope sent by facilpay-api for every webhook delivery.
 *
 * Field names verified against a real delivery captured from facilpay-api:
 * {
 *   "id": "evt_01H...",
 *   "type": "payment.completed",
 *   "timestamp": "2024-05-01T12:34:56.789Z",
 *   "data": { ... }
 * }
 */
export interface WebhookEnvelope<TType extends string, TData> {
  /** Unique id of the delivery, e.g. `evt_01H...`. */
  id: string;
  /** Event type discriminator. */
  type: TType;
  /** ISO-8601 timestamp of when the event occurred. */
  timestamp: string;
  /** Event-specific payload. */
  data: TData;
}

/**
 * Source-of-truth webhook event catalog, aligned with facilpay-api.
 *
 * Every event name that an endpoint can subscribe to lives here. Both
 * {@link WebhookEventType} and `CreateWebhookParams.events` derive from this
 * map, so subscribing to an event and typing a delivery can never drift apart.
 */
export interface WebhookEventCatalog<TMeta extends StringMetadata<TMeta> = Record<string, string>> {
  'payment.created': Payment<TMeta>;
  'payment.completed': Payment<TMeta>;
  'payment.failed': Payment<TMeta>;
  'payment.expired': Payment<TMeta>;
  'payment.split_processed': Payment<TMeta>;
  'payment_link.created': PaymentLink<TMeta>;
  'payment_link.paid': PaymentLink<TMeta>;
  'payment_link.expired': PaymentLink<TMeta>;
  'refund.issued': Refund;
  'dispute.opened': Dispute;
  'dispute.updated': Dispute;
  'dispute.closed': Dispute;
  'recurring_payment.created': RecurringPayment<TMeta>;
  'recurring_payment.charged': RecurringPayment<TMeta>;
  'recurring_payment.failed': RecurringPayment<TMeta>;
  'recurring_payment.cancelled': RecurringPayment<TMeta>;
  'transaction.multisig_required': MultisigTransaction;
  'transaction.multisig_completed': MultisigTransaction;
  test: TestEventData;
}

/** All supported webhook event type literals, derived from the catalog. */
export type WebhookEventType = keyof WebhookEventCatalog;

/** Synthetic event used by facilpay-api to validate an endpoint. */
export interface TestEventData {
  message: string;
}

/** A payment link payload delivered via webhook. */
export interface PaymentLink<TMeta extends StringMetadata<TMeta> = Record<string, string>> {
  id: string;
  url: string;
  amount: string;
  asset: string;
  status: 'active' | 'paid' | 'expired';
  createdAt: string;
  expiresAt?: string;
  metadata?: TMeta;
}

/** A recurring payment schedule payload delivered via webhook. */
export interface RecurringPayment<TMeta extends StringMetadata<TMeta> = Record<string, string>> {
  id: string;
  paymentId: string;
  amount: string;
  asset: string;
  interval: 'daily' | 'weekly' | 'monthly' | 'yearly';
  status: 'active' | 'paused' | 'cancelled' | 'completed';
  nextChargeAt?: string;
  metadata?: TMeta;
  createdAt: string;
}

export type PaymentCreatedEvent<TMeta extends StringMetadata<TMeta> = Record<string, string>> =
  WebhookEnvelope<'payment.created', Payment<TMeta>>;
export type PaymentCompletedEvent<TMeta extends StringMetadata<TMeta> = Record<string, string>> =
  WebhookEnvelope<'payment.completed', Payment<TMeta>>;
export type PaymentFailedEvent<TMeta extends StringMetadata<TMeta> = Record<string, string>> =
  WebhookEnvelope<'payment.failed', Payment<TMeta>>;
export type PaymentExpiredEvent<TMeta extends StringMetadata<TMeta> = Record<string, string>> =
  WebhookEnvelope<'payment.expired', Payment<TMeta>>;
export type PaymentSplitProcessedEvent<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> = WebhookEnvelope<'payment.split_processed', Payment<TMeta>>;
export type PaymentLinkCreatedEvent<TMeta extends StringMetadata<TMeta> = Record<string, string>> =
  WebhookEnvelope<'payment_link.created', PaymentLink<TMeta>>;
export type PaymentLinkPaidEvent<TMeta extends StringMetadata<TMeta> = Record<string, string>> =
  WebhookEnvelope<'payment_link.paid', PaymentLink<TMeta>>;
export type PaymentLinkExpiredEvent<TMeta extends StringMetadata<TMeta> = Record<string, string>> =
  WebhookEnvelope<'payment_link.expired', PaymentLink<TMeta>>;
export type RefundIssuedEvent = WebhookEnvelope<'refund.issued', Refund>;
export type DisputeOpenedEvent = WebhookEnvelope<'dispute.opened', Dispute>;
export type DisputeUpdatedEvent = WebhookEnvelope<'dispute.updated', Dispute>;
export type DisputeClosedEvent = WebhookEnvelope<'dispute.closed', Dispute>;
export type RecurringPaymentCreatedEvent<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> = WebhookEnvelope<'recurring_payment.created', RecurringPayment<TMeta>>;
export type RecurringPaymentChargedEvent<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> = WebhookEnvelope<'recurring_payment.charged', RecurringPayment<TMeta>>;
export type RecurringPaymentFailedEvent<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> = WebhookEnvelope<'recurring_payment.failed', RecurringPayment<TMeta>>;
export type RecurringPaymentCancelledEvent<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> = WebhookEnvelope<'recurring_payment.cancelled', RecurringPayment<TMeta>>;
export type TransactionMultisigRequiredEvent = WebhookEnvelope<
  'transaction.multisig_required',
  MultisigTransaction
>;
export type TransactionMultisigCompletedEvent = WebhookEnvelope<
  'transaction.multisig_completed',
  MultisigTransaction
>;
export type TestEvent = WebhookEnvelope<'test', TestEventData>;

/**
 * Discriminated union of every webhook event, keyed on `type`.
 *
 * `switch (event.type)` narrows `event.data` automatically.
 */
export type FacilPayEvent<TMeta extends StringMetadata<TMeta> = Record<string, string>> =
  | PaymentCreatedEvent<TMeta>
  | PaymentCompletedEvent<TMeta>
  | PaymentFailedEvent<TMeta>
  | PaymentExpiredEvent<TMeta>
  | PaymentSplitProcessedEvent<TMeta>
  | PaymentLinkCreatedEvent<TMeta>
  | PaymentLinkPaidEvent<TMeta>
  | PaymentLinkExpiredEvent<TMeta>
  | RefundIssuedEvent
  | DisputeOpenedEvent
  | DisputeUpdatedEvent
  | DisputeClosedEvent
  | RecurringPaymentCreatedEvent<TMeta>
  | RecurringPaymentChargedEvent<TMeta>
  | RecurringPaymentFailedEvent<TMeta>
  | RecurringPaymentCancelledEvent<TMeta>
  | TransactionMultisigRequiredEvent
  | TransactionMultisigCompletedEvent
  | TestEvent;

/**
 * Legacy event names that were previously accepted by `WebhookEvent`.
 *
 * @deprecated Use the canonical catalog names instead:
 * - `payment.completed` -> `payment.completed`
 * - `payment.refunded` -> `refund.issued`
 * - `dispute.created` -> `dispute.opened`
 */
export type DeprecatedWebhookEventType = 'payment.refunded' | 'dispute.created';

/**
 * Type guard narrowing a {@link FacilPayEvent} to a specific event type.
 *
 * ```ts
 * if (isEventType(event, 'refund.issued')) {
 *   event.data.paymentId; // narrowed
 * }
 * ```
 */
export function isEventType<
  TType extends WebhookEventType,
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
>(
  event: FacilPayEvent<TMeta>,
  type: TType,
): event is Extract<FacilPayEvent<TMeta>, { type: TType }> {
  return event.type === type;
}
