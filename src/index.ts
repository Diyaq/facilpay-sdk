import { FacilPay } from './client';
import {
  FacilPayAPIError,
  FacilPayConnectionError,
  FacilPayError,
  FacilPayRateLimitError,
  FacilPaySignatureVerificationError,
  FacilPayValidationError,
  FacilPayTimeoutError,
  FacilPayAbortError,
  isFacilPayError,
  isFacilPayAPIError,
  isFacilPayConnectionError,
} from './core/errors';
import { VERSION } from './core/version';

export {
  FacilPay,
  FacilPayAPIError,
  FacilPayConnectionError,
  FacilPayError,
  FacilPayRateLimitError,
  FacilPaySignatureVerificationError,
  FacilPayValidationError,
  FacilPayTimeoutError,
  FacilPayAbortError,
  isFacilPayError,
  isFacilPayAPIError,
  isFacilPayConnectionError,
  VERSION,
};
export { formatAmount, fromMinorUnits, toMinorUnits } from './amount';
export type {
  FacilPayOptions,
  FacilPayEnvironment,
  FacilPayEnvironment as Environment,
} from './client';
export type {
  HttpResponse,
  Logger,
  OnResponse,
  ResponsePromise,
  RetryOptions,
  WithResponse,
} from './core/http';
export type { RateLimitInfo } from './core/errors';
export type { Payment, PaymentStatus, StringMetadata } from './types';

// Every resource module, including its parameter and response types, so
// consumers can type their own wrappers without deep imports.
export * from './resources';

// Auto-pagination primitives backing the async-iterable list methods.
export { paginate } from './core/pagination';
export type {
  Page,
  PageEnvelope,
  PageFetcher,
  PagePromise,
  ToArrayOptions,
} from './core/pagination';

// Webhook verification helpers and signed event types.
export {
  DEFAULT_TOLERANCE_SECONDS,
  Webhooks,
  constructEvent,
  generateTestHeader,
  verifySignature,
} from './webhooks/verify';
export type {
  ConstructEventOptions,
  GenerateTestHeaderOptions,
  WebhookPayload,
} from './webhooks/verify';
export { isEventType } from './webhooks/events';

// Framework webhook handler factory (Express, Next.js App Router, Hono, Workers, …).
export { createWebhookHandler } from './webhooks/handler';
export { MemoryWebhookEventStore } from './webhooks/store';
export type { MemoryWebhookEventStoreOptions, WebhookEventStore } from './webhooks/store';
export type {
  WebhookEventHandler,
  WebhookEventMap,
  WebhookHandlerMap,
  WebhookHandlerOptions,
  FetchWebhookHandler,
  ExpressWebhookHandler,
  ExpressRequest,
  ExpressResponse,
  NextFunction,
} from './webhooks/handler';
export type {
  DisputeClosedEvent,
  DisputeOpenedEvent,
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
  TestEventData,
  TransactionMultisigCompletedEvent,
  TransactionMultisigRequiredEvent,
  WebhookEnvelope,
  WebhookEventCatalog,
  WebhookEventType,
} from './webhooks/events';

// Soroban contract bindings live behind the separate `@facilpay/sdk/contracts`
// entry point so REST-only consumers never pull in `@stellar/stellar-sdk`.
// The contracts entry point is resolved via the package `exports` map and is
// intentionally NOT re-exported here.

export default FacilPay;
