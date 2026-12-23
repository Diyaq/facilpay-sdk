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

export type { ContractEvent, ContractEventOptions, ContractEventsOptions } from './events';
import { ContractSigningError } from './signer';
import type { ContractSigner, SignAndSubmitOptions } from './signer';
export { subscribeToContractEvents } from './events';
import { subscribeToContractEvents } from './events';
import type { ContractEvent, ContractEventOptions } from './events';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ergonomic wrapper around the FacilPay payment contract./**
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
    const match = /Error\((?:Contract, )?#?(\d+)\)/.exec(raw);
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
  events(options: ContractEventOptions): AsyncGenerator<ContractEvent, void, unknown> {
    return subscribeToContractEvents(this.server, this.contractId, options);
  }

  // --- Submission ---

  /**
   * Signs an unsigned transaction with a wallet signer and submits it.
   */
  async signAndSubmit(
    tx: Transaction | string,
    signer: ContractSigner,
    options?: SignAndSubmitOptions,
  ): Promise<SubmitResult> {
    const xdr = typeof tx === 'string' ? tx : tx.toXDR();
    const networkPassphrase = options?.networkPassphrase ?? this.networkPassphrase;
    let signedXdr: string;
    try {
      signedXdr = await signer.signTransaction(xdr, { networkPassphrase });
    } catch (err) {
      throw new ContractSigningError('Wallet failed to sign the transaction', { cause: err });
    }
    return this.submit(signedXdr);
  }


  /**
   * Submits a signed transaction and polls until it succeeds or fails.
   * Returns the decoded result and the transaction hash.
   */
  async submit(signedXdr: string, options?: SubmitOptions): Promise<SubmitResult> {
    return submitSignedTransaction(this.server, signedXdr, this.networkPassphrase, options);
  }
}
