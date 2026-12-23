import { expectTypeOf } from 'expect-type';
import type { ResponsePromise } from '../core/http';
import type { Payment } from '../types';
import type {
  FacilPayEvent,
  PaymentCompletedEvent,
  PaymentLinkPaidEvent,
  RecurringPaymentCreatedEvent,
} from '../webhooks/events';
import type { Payments } from './payments';
import type { PaymentLink, PaymentLinksResource } from './payment-links';
import type { RecurringPayment, RecurringPaymentsResource } from './recurring-payments';
import type { WebhookHandlerOptions } from '../webhooks/handler';
import { createWebhookHandler } from '../webhooks/handler';

interface OrderMetadata {
  orderId: string;
  source: string;
}

declare const payments: Payments;
declare const paymentLinks: PaymentLinksResource;
declare const recurringPayments: RecurringPaymentsResource;

const createdPayment = payments.create<OrderMetadata>({
  amount: 10,
  currency: 'USD',
  metadata: { orderId: 'order_123', source: 'store' },
});
expectTypeOf(createdPayment).toEqualTypeOf<ResponsePromise<Payment<OrderMetadata>>>();
expectTypeOf(createdPayment).toMatchTypeOf<Promise<Payment<OrderMetadata>>>();
expectTypeOf<
  Awaited<ReturnType<typeof createdPayment.withResponse>>['response']['rateLimit']
>().toMatchTypeOf<{ limit?: number; remaining?: number; reset?: number } | undefined>();
expectTypeOf<Awaited<typeof createdPayment>['metadata']>().toEqualTypeOf<
  OrderMetadata | undefined
>();

const createdLink = paymentLinks.create<OrderMetadata>({
  amount: 10,
  currency: 'USD',
  metadata: { orderId: 'order_123', source: 'store' },
});
expectTypeOf(createdLink).toEqualTypeOf<ResponsePromise<PaymentLink<OrderMetadata>>>();
expectTypeOf(createdLink).toMatchTypeOf<Promise<PaymentLink<OrderMetadata>>>();
expectTypeOf<Awaited<typeof createdLink>['metadata']>().toEqualTypeOf<OrderMetadata | undefined>();

const createdRecurringPayment = recurringPayments.create<OrderMetadata>({
  customerId: 'cus_123',
  amount: 10,
  currency: 'USD',
  interval: 'monthly',
  metadata: { orderId: 'order_123', source: 'store' },
});
expectTypeOf(createdRecurringPayment).toEqualTypeOf<
  ResponsePromise<RecurringPayment<OrderMetadata>>
>();
expectTypeOf(createdRecurringPayment).toMatchTypeOf<Promise<RecurringPayment<OrderMetadata>>>();
expectTypeOf<Awaited<typeof createdRecurringPayment>['metadata']>().toEqualTypeOf<
  OrderMetadata | undefined
>();

expectTypeOf<Payment['metadata']>().toEqualTypeOf<Record<string, string> | undefined>();
expectTypeOf<Payment<OrderMetadata>['metadata']>().toEqualTypeOf<OrderMetadata | undefined>();

declare const paymentEvent: PaymentCompletedEvent<OrderMetadata>;
expectTypeOf(paymentEvent.data.metadata).toEqualTypeOf<OrderMetadata | undefined>();

declare const paymentLinkEvent: PaymentLinkPaidEvent<OrderMetadata>;
expectTypeOf(paymentLinkEvent.data.metadata).toEqualTypeOf<OrderMetadata | undefined>();

declare const recurringEvent: RecurringPaymentCreatedEvent<OrderMetadata>;
expectTypeOf(recurringEvent.data.metadata).toEqualTypeOf<OrderMetadata | undefined>();

declare const event: FacilPayEvent<OrderMetadata>;
if (event.type === 'payment.completed') {
  expectTypeOf(event.data.metadata).toEqualTypeOf<OrderMetadata | undefined>();
}

declare const webhookOptions: WebhookHandlerOptions<OrderMetadata>;
webhookOptions.on['payment.completed'] = (receivedEvent) => {
  expectTypeOf(receivedEvent.data.metadata).toEqualTypeOf<OrderMetadata | undefined>();
};

createWebhookHandler<OrderMetadata>({
  secret: 'whsec_test',
  on: {
    'payment.completed': (receivedEvent) => {
      expectTypeOf(receivedEvent.data.metadata).toEqualTypeOf<OrderMetadata | undefined>();
    },
  },
});
