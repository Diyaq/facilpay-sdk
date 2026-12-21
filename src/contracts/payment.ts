import {
  Account,
  Address,
  Contract,
  Networks,
  SorobanRpc,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

/**
 * FacilPay payment contract bindings.
 *
 * This module lives behind the `@facilpay/sdk/contracts` entry point so that
 * REST-only consumers of `@facilpay/sdk` never pull in `@stellar/stellar-sdk`.
 *
 * Amounts are represented as `bigint` (Soroban `i128`). FacilPay tokens use
 * 7 decimals of precision, so `1_0000000n` equals `1.0` token.
 */

export type FacilPayNetwork = 'mainnet' | 'testnet' | 'futurenet' | 'local';

export interface ContractBuildOptions {
  /** Transaction fee in stroops. Defaults to '100'. */
  fee?: string;
  /** Transaction timeout in seconds. Defaults to 30. */
  timeoutSeconds?: number;
}

export interface BuildTransactionOptions extends ContractBuildOptions {
  /** When false, skip simulation and return the unprepared transaction. Defaults to true. */
  prepare?: boolean;
}

export interface PaymentContractOptions extends ContractBuildOptions {
  /** Deployed payment contract id (C...). */
  contractId: string;
  /** Target network. */
  network: FacilPayNetwork;
  /** Soroban RPC endpoint. */
  rpcUrl: string;
  /** Optional network passphrase override (defaults derived from `network`). */
  networkPassphrase?: string;
}

export interface Payment {
  id: bigint;
  customer: string;
  merchant: string;
  token: string;
  amount: bigint;
  status: string;
  createdAt: bigint;
  expiresAt: bigint;
}

export interface CreatePaymentParams {
  customer: string;
  merchant: string;
  token: string;
  amount: bigint;
  expiresAt?: bigint;
}

export interface PayInstallmentParams {
  paymentId: bigint;
  payer: string;
  amount: bigint;
}

export interface CancelPaymentParams {
  paymentId: bigint;
  caller: string;
}

export interface SubmitResult {
  hash: string;
  status: 'SUCCESS' | 'FAILED';
  result?: unknown;
}

export interface SubmitOptions {
  /** Maximum time to wait for the transaction to leave NOT_FOUND. Defaults to 60000ms. */
  timeoutMs?: number;
  /** Delay between getTransaction polls. Defaults to 1000ms. */
  pollIntervalMs?: number;
  /** Abort signal to stop polling immediately. */
  signal?: AbortSignal;
}

/** Options for subscribing to contract events. */
export interface ContractEventsOptions {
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

/** Contract error codes mapped to readable names. */
export const FACILPAY_CONTRACT_ERRORS: Record<number, string> = {
  1: 'Unauthorized',
  2: 'PaymentNotFound',
  3: 'PaymentAlreadyCompleted',
  4: 'PaymentExpired',
  5: 'InvalidAmount',
  6: 'TokenNotAllowed',
  7: 'InsufficientBalance',
  8: 'InvalidStatus',
  9: 'RefundNotAllowed',
  10: 'InstallmentNotDue',
};

/** Error thrown for contract failures, with a readable name. */
export class FacilPayContractError extends Error {
  readonly code?: number;
  override readonly name: string;

  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
    this.name =
      code !== undefined
        ? (FACILPAY_CONTRACT_ERRORS[code] ?? 'FacilPayContractError')
        : 'FacilPayContractError';
  }
}

const NETWORK_PASSPHRASES: Record<FacilPayNetwork, string> = {
  mainnet: Networks.PUBLIC,
  testnet: Networks.TESTNET,
  futurenet: Networks.FUTURENET,
  local: Networks.STANDALONE,
};

function toI128(value: bigint): xdr.ScVal {
  return nativeToScVal(value, { type: 'i128' });
}

function decodePayment(raw: unknown): Payment {
  const value = raw as Record<string, unknown>;
  return {
    id: BigInt(value.id as bigint),
    customer: String(value.customer),
    merchant: String(value.merchant),
    token: String(value.token),
    amount: BigInt(value.amount as bigint),
    status: String(value.status),
    createdAt: BigInt(value.created_at as bigint),
    expiresAt: BigInt(value.expires_at as bigint),
  };
}

function decodeEvent(raw: SorobanRpc.Api.EventResponse): ContractEvent {
  return {
    id: raw.id,
    ledger: raw.ledger,
    contractId: raw.contractId,
    topics: (raw.topic ?? []).map((t) => scValToNative(t)),
    value: scValToNative(raw.value),
    inSuccessfulContractCall: raw.inSuccessfulContractCall,
  };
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

function toContractError(raw: string): FacilPayContractError {
  const match = /Error\((?:Contract, )?(\d+)\)/.exec(raw);
  const code = match ? Number(match[1]) : undefined;
  return new FacilPayContractError(raw, code);
}

function assertPositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new FacilPayContractError(`${name} must be a positive number`);
  }
}

const DEFAULT_FEE = '100';
const DEFAULT_TIMEOUT_SECONDS = 30;

export function validateFee(fee: string): string {
  if (typeof fee !== 'string' || !/^[1-9]\d*$/.test(fee)) {
    throw new FacilPayContractError('fee must be a positive integer string (stroops)');
  }
  return fee;
}

export function validateTimeoutSeconds(timeoutSeconds: number): number {
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new FacilPayContractError('timeoutSeconds must be a positive integer');
  }
  return timeoutSeconds;
}

export function resolveBuildOptions(
  defaults: { fee: string; timeoutSeconds: number },
  overrides?: ContractBuildOptions,
): { fee: string; timeoutSeconds: number } {
  const fee = overrides?.fee ?? defaults.fee;
  const timeoutSeconds = overrides?.timeoutSeconds ?? defaults.timeoutSeconds;
  return {
    fee: validateFee(fee),
    timeoutSeconds: validateTimeoutSeconds(timeoutSeconds),
  };
}

export const CONTRACT_BUILD_DEFAULTS = {
  fee: DEFAULT_FEE,
  timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
} as const;


/**
 * Submits a signed transaction and polls until it succeeds, fails, times out,
 * or is aborted. Shared by PaymentContract and RefundContract.
 */
export async function submitSignedTransaction(
  server: SorobanRpc.Server,
  signedXdr: string,
  networkPassphrase: string,
  options: SubmitOptions = {},
): Promise<SubmitResult> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const { signal } = options;

  assertPositive('timeoutMs', timeoutMs);
  assertPositive('pollIntervalMs', pollIntervalMs);
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const tx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase) as Transaction;
  const sent = await server.sendTransaction(tx);

  if (sent.status === 'ERROR') {
    throw toContractError(JSON.stringify((sent as { errorResult?: unknown }).errorResult ?? sent.status));
  }

  const deadline = Date.now() + timeoutMs;
  let response = await server.getTransaction(sent.hash);
  while (response.status === SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new FacilPayContractError(
        `Transaction ${sent.hash} was not confirmed within ${timeoutMs}ms`,
      );
    }
    await sleep(Math.min(pollIntervalMs, remaining), signal);
    response = await server.getTransaction(sent.hash);
  }

  if (response.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
    throw toContractError(
      JSON.stringify((response as { resultXdr?: unknown }).resultXdr ?? response.status),
    );
  }

  const success = response as SorobanRpc.Api.GetSuccessfulTransactionResponse;
  const retval = success.returnValue;
  return {
    hash: sent.hash,
    status: 'SUCCESS',
    result: retval ? scValToNative(retval) : undefined,
  };
}


/**
 * Shared helper that polls Soroban RPC `getEvents` and yields decoded events.
 *
 * Usable by the payment, escrow and refund contract bindings. Handles cursor
 * pagination, exponential backoff between polls, and `AbortSignal` cancellation.
 */
export async function* streamContractEvents(
  server: SorobanRpc.Server,
  contractId: string,
  options: ContractEventsOptions,
): AsyncGenerator<ContractEvent, void, unknown> {
  const { startLedger, topics, signal } = options;
  const baseInterval = options.pollIntervalMs ?? 1000;
  const maxInterval = options.maxPollIntervalMs ?? 30000;

  let cursor: string | undefined;
  let backoff = baseInterval;

  while (!signal?.aborted) {
    let response: SorobanRpc.Api.GetEventsResponse;
    try {
      response = await server.getEvents({
        startLedger: cursor ? undefined : startLedger,
        cursor,
        filters: [
          {
            type: 'contract',
            contractIds: [contractId],
            ...(topics && topics.length > 0
              ? { topics: [topics.map((t) => nativeToScVal(t, { type: 'symbol' }).toXDR('base64'))] }
              : {}),
          },
        ],
        limit: 100,
      });
      backoff = baseInterval;
    } catch (err) {
      if (signal?.aborted) return;
      await sleep(backoff, signal);
      backoff = Math.min(backoff * 2, maxInterval);
      continue;
    }

    for (const event of response.events ?? []) {
      if (signal?.aborted) return;
      yield decodeEvent(event);
    }

    if (response.cursor) {
      cursor = response.cursor;
    }

    if (signal?.aborted) return;
    await sleep(baseInterval, signal);
  }
}

/**
 * Ergonomic wrapper around the FacilPay payment contract.
 *
 * Customer-facing methods return an unsigned, assembled transaction for the
 * user's wallet to sign; read-only methods simulate and return decoded values.
 */
export class PaymentContract {
  readonly contractId: string;
  readonly network: FacilPayNetwork;
  readonly rpcUrl: string;
  readonly networkPassphrase: string;
  readonly fee: string;
  readonly timeoutSeconds: number;

  private readonly server: SorobanRpc.Server;
  private readonly contract: Contract;

  constructor(options: PaymentContractOptions) {
    this.contractId = options.contractId;
    this.network = options.network;
    this.rpcUrl = options.rpcUrl;
    this.networkPassphrase = options.networkPassphrase ?? NETWORK_PASSPHRASES[options.network];
    this.fee = validateFee(options.fee ?? DEFAULT_FEE);
    this.timeoutSeconds = validateTimeoutSeconds(options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS);
    this.server = new SorobanRpc.Server(this.rpcUrl);
    this.contract = new Contract(this.contractId);
  }

  /** Builds an unsigned transaction for a customer-facing contract call. */
  private async buildUnsigned(
    source: string,
    method: string,
    args: xdr.ScVal[],
    options?: ContractBuildOptions,
  ): Promise<Transaction> {
    const { fee, timeoutSeconds } = resolveBuildOptions(
      { fee: this.fee, timeoutSeconds: this.timeoutSeconds },
      options,
    );
    const account = await this.server.getAccount(source);
    return new TransactionBuilder(account, {
      fee,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(timeoutSeconds)
      .build();
  }

  /** Simulates a read-only contract call and returns the decoded value. */
  private async simulate<T>(source: string, method: string, args: xdr.ScVal[]): Promise<T> {
    const account = new Account(source, '0');
    const tx = new TransactionBuilder(account, {
      fee: this.fee,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(this.timeoutSeconds)
      .build();

    const response = await this.server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(response)) {
      throw this.toError(response.error);
    }
    const retval = (response as SorobanRpc.Api.SimulateTransactionSuccessResponse).result?.retval;
    return (retval ? scValToNative(retval) : undefined) as T;
  }

  /**
   * Simulates a built transaction and returns the assembled, ready-to-sign transaction.
   */
  async prepare(tx: Transaction): Promise<Transaction> {
    const response = await this.server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(response)) {
      throw this.toError(response.error);
    }
    return SorobanRpc.assembleTransaction(tx, response).build();
  }

  private toError(raw: string): FacilPayContractError {
    const match = /Error\((?:Contract, )?(\d+)\)/.exec(raw);
    const code = match ? Number(match[1]) : undefined;
    return new FacilPayContractError(raw, code);
  }

  // --- Customer-facing (unsigned) methods ---

  async createPayment(params: CreatePaymentParams, options?: BuildTransactionOptions): Promise<Transaction> {
    const tx = await this.buildUnsigned(params.customer, 'create_payment', [
      new Address(params.customer).toScVal(),
      new Address(params.merchant).toScVal(),
      new Address(params.token).toScVal(),
      toI128(params.amount),
      nativeToScVal(params.expiresAt ?? 0n, { type: 'u64' }),
    ], options);
    return options?.prepare === false ? tx : this.prepare(tx);
  }

  async payInstallment(params: PayInstallmentParams, options?: BuildTransactionOptions): Promise<Transaction> {
    const tx = await this.buildUnsigned(params.payer, 'pay_installment', [
      nativeToScVal(params.paymentId, { type: 'u64' }),
      new Address(params.payer).toScVal(),
      toI128(params.amount),
    ], options);
    return options?.prepare === false ? tx : this.prepare(tx);
  }

  async cancelPayment(params: CancelPaymentParams, options?: BuildTransactionOptions): Promise<Transaction> {
    const tx = await this.buildUnsigned(params.caller, 'cancel_payment', [
      nativeToScVal(params.paymentId, { type: 'u64' }),
      new Address(params.caller).toScVal(),
    ], options);
    return options?.prepare === false ? tx : this.prepare(tx);
  }

  // --- Read-only methods ---

  async getPayment(paymentId: bigint, source: string): Promise<Payment> {
    const raw = await this.simulate<unknown>(source, 'get_payment', [
      nativeToScVal(paymentId, { type: 'u64' }),
    ]);
    return decodePayment(raw);
  }

  async getPaymentsByCustomer(customer: string, source: string): Promise<Payment[]> {
    const raw = await this.simulate<unknown[]>(source, 'get_payments_by_customer', [
      new Address(customer).toScVal(),
    ]);
    return (raw ?? []).map(decodePayment);
  }

  async getPaymentsByMerchant(merchant: string, source: string): Promise<Payment[]> {
    const raw = await this.simulate<unknown[]>(source, 'get_payments_by_merchant', [
      new Address(merchant).toScVal(),
    ]);
    return (raw ?? []).map(decodePayment);
  }

  async getAllowedTokens(source: string): Promise<string[]> {
    const raw = await this.simulate<unknown[]>(source, 'get_allowed_tokens', []);
    return (raw ?? []).map((token) => String(token));
  }

  async isPaymentExpired(paymentId: bigint, source: string): Promise<boolean> {
    return this.simulate<boolean>(source, 'is_payment_expired', [
      nativeToScVal(paymentId, { type: 'u64' }),
    ]);
  }

  // --- Events ---

  /**
   * Subscribes to decoded contract events via Soroban RPC `getEvents`.
   *
   * Returns an async iterator that polls with cursor handling and backoff.
   * Pass an `AbortSignal` to stop the subscription.
   */
  events(options: ContractEventsOptions): AsyncGenerator<ContractEvent, void, unknown> {
    return streamContractEvents(this.server, this.contractId, options);
  }

  // --- Submission ---

  /**
   * Submits a signed transaction and polls until it succeeds, fails, times out,
   * or is aborted.
   */
  async submit(signedXdr: string, options?: SubmitOptions): Promise<SubmitResult> {
    return submitSignedTransaction(this.server, signedXdr, this.networkPassphrase, options);
  }
}
