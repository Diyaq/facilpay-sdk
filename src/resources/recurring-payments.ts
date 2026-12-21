import {
  mapResponsePromise,
  responsePromiseFrom,
  type HttpClient,
  type ResponsePromise,
} from '../core/http';
import { paginate, type PagePromise } from '../core/pagination';
import { FacilPayError } from '../errors';
import type { StringMetadata } from '../types';
import type { ResourceRequestOptions } from './request-options';

export type RecurringInterval = 'daily' | 'weekly' | 'monthly' | 'yearly';

export type RecurringPaymentStatus = 'active' | 'paused' | 'cancelled' | 'completed';

export interface CreateRecurringPaymentDto<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> {
  customerId: string;
  amount: number;
  currency: string;
  interval: RecurringInterval;
  intervalCount?: number;
  description?: string;
  metadata?: TMeta;
  startDate?: string;
  trialDays?: number;
}

export interface UpdateRecurringPaymentDto<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> {
  amount?: number;
  description?: string;
  metadata?: TMeta;
}

export interface ListRecurringPaymentsParams {
  customerId?: string;
  status?: RecurringPaymentStatus;
  limit?: number;
  offset?: number;
}

export interface RecurringPayment<TMeta extends StringMetadata<TMeta> = Record<string, string>> {
  id: string;
  customerId: string;
  amount: number;
  currency: string;
  interval: RecurringInterval;
  intervalCount: number;
  status: RecurringPaymentStatus;
  description?: string;
  metadata?: TMeta;
  startDate?: string;
  trialDays?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ListRecurringPaymentsResponse<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> {
  data: RecurringPayment<TMeta>[];
  total: number;
  limit: number;
  offset: number;
}

const STATE_TRANSITION_MESSAGES: Record<string, string> = {
  'resume:cancelled': 'Cannot resume a cancelled recurring payment.',
  'resume:completed': 'Cannot resume a completed recurring payment.',
  'pause:cancelled': 'Cannot pause a cancelled recurring payment.',
  'pause:completed': 'Cannot pause a completed recurring payment.',
  'cancel:cancelled': 'Recurring payment is already cancelled.',
};

function mapStateTransitionError(action: 'pause' | 'resume' | 'cancel', error: unknown): never {
  const status = (error as { status?: number })?.status;
  const message = (error as { message?: string })?.message ?? '';
  if (status === 409 || /state|transition|status/i.test(message)) {
    const key = `${action}:${(error as { currentStatus?: string })?.currentStatus ?? ''}`;
    const mapped = STATE_TRANSITION_MESSAGES[key];
    throw new FacilPayError(
      mapped ?? message ?? `Cannot ${action} recurring payment in its current state.`,
      { code: 'recurring_payment_invalid_state' },
    );
  }
  throw error;
}

export class RecurringPaymentsResource {
  constructor(private readonly client: HttpClient) {}

  /**
   * Create a recurring payment (subscription) for a customer.
   *
   * `POST /v1/recurring-payments`
   *
   * @param params - Customer, amount, currency, interval and optional trial/start date.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The created recurring payment.
   * @throws {FacilPayAPIError} When the API rejects the request (e.g. `422` invalid interval).
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * const subscription = await facilpay.recurringPayments.create({
   *   customerId: 'cus_123',
   *   amount: 9.99,
   *   currency: 'USD',
   *   interval: 'monthly',
   * });
   * ```
   */
  create<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    params: CreateRecurringPaymentDto<TMeta>,
    options?: ResourceRequestOptions,
  ): ResponsePromise<RecurringPayment<TMeta>> {
    return this.client.requestData<RecurringPayment<TMeta>>({
      method: 'POST',
      path: '/v1/recurring-payments',
      body: params,
      ...options,
    });
  }

  /**
   * List recurring payments. Returns a page that is also an `AsyncIterable`:
   * `await` it for the first page, or use `for await` to iterate every
   * recurring payment across all pages.
   *
   * `GET /v1/recurring-payments`
   *
   * @param params - Optional `customerId`/`status` filters and page size (`limit`).
   * @returns A page of recurring payments that can be iterated across all pages.
   * @throws {FacilPayAPIError} When the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * for await (const subscription of facilpay.recurringPayments.list({ status: 'active' })) {
   *   console.log(subscription.id);
   * }
   * ```
   */
  list<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    params?: ListRecurringPaymentsParams,
  ): PagePromise<RecurringPayment<TMeta>> {
    const limit = params?.limit ?? 20;
    // The API is offset-based; translate the 1-based page into an offset and
    // adapt the envelope to the page shape consumed by `paginate`.
    return paginate<RecurringPayment<TMeta>>((page) =>
      mapResponsePromise(
        this.client.get<ListRecurringPaymentsResponse<TMeta>>('/v1/recurring-payments', {
          params: { ...params, limit, offset: (page - 1) * limit },
        }),
        (response) => ({ data: response.data, total: response.total, page, limit }),
      ),
    );
  }

  /**
   * Retrieve a recurring payment by id.
   *
   * `GET /v1/recurring-payments/:id`
   *
   * @param id - Recurring payment id.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The recurring payment.
   * @throws {FacilPayAPIError} When the recurring payment does not exist (`404`) or the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * const subscription = await facilpay.recurringPayments.retrieve('rp_123');
   * ```
   */
  retrieve<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    id: string,
    options?: ResourceRequestOptions,
  ): ResponsePromise<RecurringPayment<TMeta>> {
    return this.client.requestData<RecurringPayment<TMeta>>({
      method: 'GET',
      path: `/v1/recurring-payments/${id}`,
      ...options,
    });
  }

  /**
   * Update the amount, description or metadata of a recurring payment.
   *
   * `PATCH /v1/recurring-payments/:id`
   *
   * @param id - Recurring payment id.
   * @param params - Fields to change.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The updated recurring payment.
   * @throws {FacilPayAPIError} When the recurring payment does not exist (`404`) or the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * await facilpay.recurringPayments.update('rp_123', { amount: 12.99 });
   * ```
   */
  update<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    id: string,
    params: UpdateRecurringPaymentDto<TMeta>,
    options?: ResourceRequestOptions,
  ): ResponsePromise<RecurringPayment<TMeta>> {
    return this.client.requestData<RecurringPayment<TMeta>>({
      method: 'PATCH',
      path: `/v1/recurring-payments/${id}`,
      body: params,
      ...options,
    });
  }

  /**
   * Pause an active recurring payment. No charges are made while paused.
   *
   * `POST /v1/recurring-payments/:id/pause`
   *
   * @param id - Recurring payment id.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The paused recurring payment.
   * @throws {FacilPayError} With code `recurring_payment_invalid_state` when the current status does not allow this transition.
   * @throws {FacilPayAPIError} When the recurring payment does not exist (`404`) or the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * await facilpay.recurringPayments.pause('rp_123');
   * ```
   */
  pause<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    id: string,
    options?: ResourceRequestOptions,
  ): ResponsePromise<RecurringPayment<TMeta>> {
    return this.transition<TMeta>(id, 'pause', options);
  }

  /**
   * Resume a paused recurring payment.
   *
   * `POST /v1/recurring-payments/:id/resume`
   *
   * @param id - Recurring payment id.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The resumed recurring payment.
   * @throws {FacilPayError} With code `recurring_payment_invalid_state` when the current status does not allow this transition.
   * @throws {FacilPayAPIError} When the recurring payment does not exist (`404`) or the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * await facilpay.recurringPayments.resume('rp_123');
   * ```
   */
  resume<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    id: string,
    options?: ResourceRequestOptions,
  ): ResponsePromise<RecurringPayment<TMeta>> {
    return this.transition<TMeta>(id, 'resume', options);
  }

  /**
   * Cancel a recurring payment. Cancelled recurring payments cannot be resumed.
   *
   * `POST /v1/recurring-payments/:id/cancel`
   *
   * @param id - Recurring payment id.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The cancelled recurring payment.
   * @throws {FacilPayError} With code `recurring_payment_invalid_state` when the current status does not allow this transition.
   * @throws {FacilPayAPIError} When the recurring payment does not exist (`404`) or the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * await facilpay.recurringPayments.cancel('rp_123');
   * ```
   */
  cancel<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    id: string,
    options?: ResourceRequestOptions,
  ): ResponsePromise<RecurringPayment<TMeta>> {
    return this.transition<TMeta>(id, 'cancel', options);
  }

  private transition<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    id: string,
    action: 'pause' | 'resume' | 'cancel',
    options?: ResourceRequestOptions,
  ): ResponsePromise<RecurringPayment<TMeta>> {
    const request = this.client.post<RecurringPayment<TMeta>>(
      `/v1/recurring-payments/${id}/${action}`,
      undefined,
      options,
    );
    const data = request.catch((error) => mapStateTransitionError(action, error));
    return responsePromiseFrom(data, () =>
      request.withResponse().then(({ response }) => response),
    );
  }
}
