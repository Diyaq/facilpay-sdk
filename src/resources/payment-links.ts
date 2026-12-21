import type { HttpClient } from '../core/http';
import type { ResponsePromise } from '../core/http';
import { paginate, type PagePromise } from '../core/pagination';
import type { StringMetadata } from '../types';
import type { ResourceRequestOptions } from './request-options';

export type PaymentLinkSortBy = 'createdAt' | 'amount' | 'views' | 'completions' | 'updatedAt';

export type SortOrder = 'asc' | 'desc';

export interface PaymentLink<TMeta extends StringMetadata<TMeta> = Record<string, string>> {
  id: string;
  token: string;
  amount: number;
  currency: string;
  description?: string;
  expiresAt?: string;
  views: number;
  completions: number;
  active: boolean;
  /** Hosted checkout URL for this payment link. */
  url?: string;
  /** Current state of the payment link. */
  status?: string;
  metadata?: TMeta;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePaymentLinkParams<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> {
  amount: number;
  currency: string;
  description?: string;
  expiresAt?: Date | string;
  metadata?: TMeta;
}

export interface ListPaymentLinksParams {
  page?: number;
  limit?: number;
  sortBy?: PaymentLinkSortBy;
  sortOrder?: SortOrder;
}

export interface UpdatePaymentLinkParams<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> {
  amount?: number;
  currency?: string;
  description?: string;
  expiresAt?: Date | string;
  metadata?: TMeta;
}

export interface RedeemPaymentLinkParams {
  [key: string]: unknown;
}

export interface ListPaymentLinksResponse<
  TMeta extends StringMetadata<TMeta> = Record<string, string>,
> {
  data: PaymentLink<TMeta>[];
  page: number;
  limit: number;
  total: number;
}

export interface QrCodeResponse {
  token: string;
  url: string;
}

function serializeExpiresAt(value: Date | string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value instanceof Date ? value.toISOString() : value;
}

export class PaymentLinksResource {
  constructor(
    private readonly http: HttpClient,
    private readonly checkoutBaseUrl: string = '',
  ) {}

  /**
   * Create a shareable payment link. `expiresAt` accepts a `Date` or an ISO 8601 string.
   *
   * `POST /v1/payment-links`
   *
   * @param params - Amount, currency, optional description and expiry.
   * @returns The created payment link.
   * @throws {FacilPayAPIError} When the API rejects the request (e.g. `422` invalid amount or currency).
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * const link = await facilpay.paymentLinks.create({
   *   amount: 25,
   *   currency: 'USD',
   *   expiresAt: new Date(Date.now() + 86_400_000),
   * });
   * ```
   */
  create<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    params: CreatePaymentLinkParams<TMeta>,
    options?: ResourceRequestOptions,
  ): ResponsePromise<PaymentLink<TMeta>> {
    return this.http.post<PaymentLink<TMeta>>(
      '/v1/payment-links',
      {
        ...params,
        expiresAt: serializeExpiresAt(params.expiresAt),
      },
      options,
    );
  }

  /**
   * List payment links, with optional paging and sorting. Returns an auto-paginating
   * `PagePromise<PaymentLink>` that supports `for await` and `.toArray()`.
   *
   * `GET /v1/payment-links`
   *
   * @param params - Optional `page`, `limit`, `sortBy` and `sortOrder`.
   * @returns A `PagePromise` of payment links.
   * @throws {FacilPayAPIError} When the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * for await (const link of facilpay.paymentLinks.list({ sortBy: 'createdAt', sortOrder: 'desc' })) {
   *   console.log(link.id);
   * }
   *
   * const all = await facilpay.paymentLinks.list().toArray();
   * ```
   */
  list<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    params: ListPaymentLinksParams = {},
    options?: ResourceRequestOptions,
  ): PagePromise<PaymentLink<TMeta>> {
    return paginate<PaymentLink<TMeta>>((page) =>
      this.http.get<ListPaymentLinksResponse<TMeta>>('/v1/payment-links', {
        query: { ...params, page },
        ...options,
      }),
    );
  }

  /**
   * Retrieve a payment link by its token.
   *
   * `GET /v1/payment-links/:token`
   *
   * @param token - Payment link token.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The payment link.
   * @throws {FacilPayAPIError} When the payment link does not exist (`404`) or the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * const link = await facilpay.paymentLinks.retrieve('plk_tok_123');
   * ```
   */
  retrieve<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    token: string,
    options?: ResourceRequestOptions,
  ): ResponsePromise<PaymentLink<TMeta>> {
    return this.http.requestData<PaymentLink<TMeta>>({
      method: 'GET',
      path: `/v1/payment-links/${token}`,
      ...options,
    });
  }

  /**
   * Update the amount, currency, description or expiry of a payment link.
   *
   * `PATCH /v1/payment-links/:id`
   *
   * @param id - Payment link id.
   * @param params - Fields to change.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The updated payment link.
   * @throws {FacilPayAPIError} When the payment link does not exist (`404`) or the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * await facilpay.paymentLinks.update('plk_123', { description: 'Spring sale' });
   * ```
   */
  update<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    id: string,
    params: UpdatePaymentLinkParams<TMeta>,
    options?: ResourceRequestOptions,
  ): ResponsePromise<PaymentLink<TMeta>> {
    return this.http.requestData<PaymentLink<TMeta>>({
      method: 'PATCH',
      path: `/v1/payment-links/${id}`,
      body: {
        ...params,
        expiresAt: serializeExpiresAt(params.expiresAt),
      },
      ...options,
    });
  }

  /**
   * Deactivate a payment link so it can no longer be paid.
   *
   * `DELETE /v1/payment-links/:id`
   *
   * @param id - Payment link id.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The deactivated payment link (`active: false`).
   * @throws {FacilPayAPIError} When the payment link does not exist (`404`) or the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * await facilpay.paymentLinks.deactivate('plk_123');
   * ```
   */
  deactivate<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    id: string,
    options?: ResourceRequestOptions,
  ): ResponsePromise<PaymentLink<TMeta>> {
    return this.http.requestData<PaymentLink<TMeta>>({
      method: 'DELETE',
      path: `/v1/payment-links/${id}`,
      ...options,
    });
  }

  /**
   * Redeem a payment link, starting a payment for it.
   *
   * `POST /v1/payment-links/:token/redeem`
   *
   * @param token - Payment link token.
   * @param params - Optional payer details forwarded to the API.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The redeemed payment link.
   * @throws {FacilPayAPIError} When the link does not exist (`404`), is inactive or expired.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * await facilpay.paymentLinks.redeem('plk_tok_123', { payerEmail: 'buyer@example.com' });
   * ```
   */
  redeem<TMeta extends StringMetadata<TMeta> = Record<string, string>>(
    token: string,
    params: RedeemPaymentLinkParams = {},
    options?: ResourceRequestOptions,
  ): ResponsePromise<PaymentLink<TMeta>> {
    return this.http.requestData<PaymentLink<TMeta>>({
      method: 'POST',
      path: `/v1/payment-links/${token}/redeem`,
      body: params,
      ...options,
    });
  }

  /**
   * Retrieve the QR code for a payment link.
   *
   * `GET /v1/payment-links/:token/qr`
   *
   * @param token - Payment link token.
   * @param options - Per-request options (headers, idempotency key, signal, timeout, ...).
   * @returns The token and the URL encoded in the QR code.
   * @throws {FacilPayAPIError} When the payment link does not exist (`404`) or the API rejects the request.
   * @throws {FacilPayConnectionError} When the API cannot be reached or the request times out.
   *
   * @example
   * ```ts
   * const { url } = await facilpay.paymentLinks.getQrCode('plk_tok_123');
   * ```
   */
  getQrCode(token: string, options?: ResourceRequestOptions): ResponsePromise<QrCodeResponse> {
    return this.http.requestData<QrCodeResponse>({
      method: 'GET',
      path: `/v1/payment-links/${token}/qr`,
      ...options,
    });
  }

  /**
   * Build the hosted checkout URL for a payment link. Makes no request.
   *
   * @param token - Payment link token.
   * @returns The hosted checkout URL (`<checkoutBaseUrl>/pay/<token>`).
   * @throws Never; this method only builds a string.
   *
   * @example
   * ```ts
   * const url = facilpay.paymentLinks.getCheckoutUrl('plk_tok_123');
   * ```
   */
  getCheckoutUrl(token: string): string {
    return `${this.checkoutBaseUrl}/pay/${token}`;
  }
}
