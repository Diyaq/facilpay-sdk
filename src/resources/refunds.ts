import type { HttpClient, ResponsePromise } from '../core/http';
import type { PagePromise } from '../core/pagination';
import type { Refund } from '../types';
import type { ResourceRequestOptions } from './request-options';

export interface RefundListParams {
  paymentId?: string;
  status?: string;
  createdFrom?: string;
  createdTo?: string;
  limit?: number;
  startingAfter?: string;
}

export class RefundsResource {
  constructor(private readonly http: HttpClient) {}

  list(params?: RefundListParams, options?: ResourceRequestOptions): PagePromise<Refund> {
    return this.http.getPage<Refund, RefundListParams>('/v1/refunds', params, options);
  }

  retrieve(id: string, options?: ResourceRequestOptions): ResponsePromise<Refund> {
    return this.http.get<Refund>(`/v1/refunds/${id}`, options);
  }
}
