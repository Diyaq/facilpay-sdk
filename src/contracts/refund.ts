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

import { FacilPayContractError, type FacilPayNetwork, type SubmitResult } from './payment';
import { subscribeToContractEvents } from './events';
import { ContractSigningError } from './signer';
import type { ContractSigner, SignAndSubmitOptions } from './signer';
import type { ContractEvent, ContractEventOptions } from './events';

/**
 * FacilPay refund contract bindings.
 *
 * This module lives behind the `@facilpay/sdk/contracts` entry point so that
 * REST-only consumers of `@facilpay/sdk` never pull in `@stellar/stellar-sdk`.
 *
 * Amounts are represented as `bigint` (Soroban `i128`). FacilPay tokens use
 * 7 decimals of precision, so `1_0000000n` equals `1.0` token.
 */

/** Reason codes for a refund request, matching the on-chain contract. */
export enum RefundReasonCode {
  CustomerRequest = 0,
  DuplicatePayment = 1,
  Fraudulent = 2,
  ServiceNotRendered = 3,
  Other = 4,
}

export interface RefundContractOptions extends ContractBuildOptions {
  /** Deployed refund contract id (C...). */
  contractId: string;
  /** Target network. */
  network: FacilPayNetwork;
  /** Soroban RPC endpoint. */
  rpcUrl: string;
  /** Optional network passphrase override (defaults derived from `network`). */
  networkPassphrase?: string;
}

export interface Refund {
  id: bigint;
  paymentId: bigint;
  customer: string;
  merchant: string;
  token: string;
  amount: bigint;
  reason: RefundReasonCode;
  status: string;
  createdAt: bigint;
}

export interface RequestRefundParams {
  paymentId: bigint;
  customer: string;
  amount: bigint;
  reason: RefundReasonCode;
}

export interface ApproveRefundParams {
  refundId: bigint;
  merchant: string;
}

export interface RejectRefundParams {
  refundId: bigint;
  merchant: string;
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

function decodeRefund(raw: unknown): Refund {
  const value = raw as Record<string, unknown>;
  return {
    id: BigInt(value.id as bigint),
    paymentId: BigInt(value.payment_id as bigint),
    customer: String(value.customer),
    merchant: String(value.merchant),
    token: String(value.token),
    amount: BigInt(value.amount as bigint),
    reason: Number(value.reason) as RefundReasonCode,
    status: String(value.status),
    createdAt: BigInt(value.created_at as bigint),
  };
}

/**
 * Ergonomic wrapper around the FacilPay refund contract.
 *
 * Customer/merchant-facing methods return an unsigned, assembled transaction
 * for the user's wallet to sign; read-only methods simulate and return decoded
 * values.
 */
export class RefundContract {
  readonly contractId: string;
  readonly network: FacilPayNetwork;
  readonly rpcUrl: string;
  readonly networkPassphrase: string;
  readonly fee: string;
  readonly timeoutSeconds: number;

  private readonly server: SorobanRpc.Server;
  private readonly contract: Contract;

  constructor(options: RefundContractOptions) {
    this.contractId = options.contractId;
    this.network = options.network;
    this.rpcUrl = options.rpcUrl;
    this.networkPassphrase = options.networkPassphrase ?? NETWORK_PASSPHRASES[options.network];
    this.fee = validateFee(options.fee ?? CONTRACT_BUILD_DEFAULTS.fee);
    this.timeoutSeconds = validateTimeoutSeconds(
      options.timeoutSeconds ?? CONTRACT_BUILD_DEFAULTS.timeoutSeconds,
    );
    this.server = new SorobanRpc.Server(this.rpcUrl);
    this.contract = new Contract(this.contractId);
  }

  /** Builds an unsigned transaction for a contract call. */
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

  // --- Customer/merchant-facing (unsigned) methods ---

  async request(params: RequestRefundParams, options?: BuildTransactionOptions): Promise<Transaction> {
    const tx = await this.buildUnsigned(params.customer, 'request', [
      nativeToScVal(params.paymentId, { type: 'u64' }),
      new Address(params.customer).toScVal(),
      toI128(params.amount),
      nativeToScVal(params.reason, { type: 'u32' }),
    ], options);
    return options?.prepare === false ? tx : this.prepare(tx);
  }

  async approve(params: ApproveRefundParams, options?: BuildTransactionOptions): Promise<Transaction> {
    const tx = await this.buildUnsigned(params.merchant, 'approve', [
      nativeToScVal(params.refundId, { type: 'u64' }),
      new Address(params.merchant).toScVal(),
    ], options);
    return options?.prepare === false ? tx : this.prepare(tx);
  }

  async reject(params: RejectRefundParams, options?: BuildTransactionOptions): Promise<Transaction> {
    const tx = await this.buildUnsigned(params.merchant, 'reject', [
      nativeToScVal(params.refundId, { type: 'u64' }),
      new Address(params.merchant).toScVal(),
    ], options);
    return options?.prepare === false ? tx : this.prepare(tx);
  }

  // --- Read-only methods ---

  async get(refundId: bigint, source: string): Promise<Refund> {
    const raw = await this.simulate<unknown>(source, 'get', [
      nativeToScVal(refundId, { type: 'u64' }),
    ]);
    return decodeRefund(raw);
  }

  // --- Events ---

  /**
   * Subscribes to decoded contract events via Soroban RPC `getEvents`.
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
