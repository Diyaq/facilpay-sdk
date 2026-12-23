import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  SorobanRpc,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { FacilPayContractError, FACILPAY_CONTRACT_ERRORS } from './payment';
import type { FacilPayNetwork, SubmitResult } from './payment';
import { subscribeToContractEvents } from './events';
import { ContractSigningError } from './signer';
import type { ContractSigner, SignAndSubmitOptions } from './signer';
import type { ContractEvent, ContractEventOptions } from './events';

export interface EscrowContractOptions extends ContractBuildOptions {
  contractId: string;
  network?: FacilPayNetwork;
  rpcUrl?: string;
  server?: SorobanRpc.Server;
  /** Optional network passphrase override (defaults derived from `network`). */
  networkPassphrase?: string;
}

export interface CreateEscrowParams {
  depositor: string;
  beneficiary: string;
  arbiter: string;
  amount: bigint;
  token: string;
  deadline?: number;
}

export interface Escrow {
  depositor: string;
  beneficiary: string;
  arbiter: string;
  amount: bigint;
  token: string;
  status: 'created' | 'released' | 'refunded' | 'disputed';
  deadline?: number;
}

export interface EscrowActionParams {
  escrowId: string;
  signer: string;
}

export interface GetEscrowParams {
  escrowId: string;
}

const NETWORK_PASSPHRASES: Record<FacilPayNetwork, string> = {
  mainnet: Networks.PUBLIC,
  testnet: Networks.TESTNET,
  futurenet: Networks.FUTURENET,
  local: Networks.STANDALONE,
};

const ESCROW_ERRORS: Record<number, string> = {
  1: 'Escrow not found',
  2: 'Escrow already settled',
  3: 'Unauthorized signer',
  4: 'Invalid escrow state',
  5: 'Escrow deadline not reached',
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class EscrowContract {
  readonly contractId: string;
  readonly network: FacilPayNetwork;
  readonly networkPassphrase: string;

  private readonly server: SorobanRpc.Server;
  private readonly contract: Contract;

  constructor(options: EscrowContractOptions) {
    this.contractId = options.contractId;
    this.network = options.network ?? 'testnet';
    this.networkPassphrase = options.networkPassphrase ?? NETWORK_PASSPHRASES[this.network];
    this.server = options.server ?? new SorobanRpc.Server(options.rpcUrl ?? 'https://soroban-testnet.stellar.org');
    this.contract = new Contract(this.contractId);
  }

  private toError(raw: string): FacilPayContractError {
    const match = /Error\((?:Contract, )?(\d+)\)/.exec(raw);
    const code = match ? Number(match[1]) : undefined;
    const message = code !== undefined ? (ESCROW_ERRORS[code] ?? FACILPAY_CONTRACT_ERRORS[code] ?? raw) : raw;
    return new FacilPayContractError(message, code);
  }

  private async buildUnsigned(source: string, method: string, args: xdr.ScVal[]): Promise<Transaction> {
    const account = await this.server.getAccount(source);
    return new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();
  }

  private async simulate(tx: Transaction): Promise<SorobanRpc.Api.SimulateTransactionResponse> {
    const simulation = await this.server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(simulation)) {
      throw this.toError(simulation.error);
    }
    return simulation;
  }

  private async simulateRead<T>(source: string, method: string, args: xdr.ScVal[]): Promise<T> {
    const account = new Account(source, '0');
    const tx = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const response = await this.server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(response)) {
      throw this.toError(response.error);
    }
    const retval = (response as SorobanRpc.Api.SimulateTransactionSuccessResponse).result?.retval;
    return (retval ? scValToNative(retval) : undefined) as T;
  }

  // --- Unsigned transaction builders (wallet flow) ---

  async buildCreate(params: CreateEscrowParams): Promise<Transaction> {
    return this.buildUnsigned(params.depositor, 'create', [
      new Address(params.depositor).toScVal(),
      new Address(params.beneficiary).toScVal(),
      new Address(params.arbiter).toScVal(),
      nativeToScVal(params.amount, { type: 'i128' }),
      new Address(params.token).toScVal(),
      nativeToScVal(params.deadline ?? 0, { type: 'u64' }),
    ]);
  }

  async buildRelease(params: EscrowActionParams): Promise<Transaction> {
    return this.buildUnsigned(params.signer, 'release', [
      nativeToScVal(params.escrowId, { type: 'string' }),
      new Address(params.signer).toScVal(),
    ]);
  }

  async buildRefund(params: EscrowActionParams): Promise<Transaction> {
    return this.buildUnsigned(params.signer, 'refund', [
      nativeToScVal(params.escrowId, { type: 'string' }),
      new Address(params.signer).toScVal(),
    ]);
  }

  async buildDispute(params: EscrowActionParams): Promise<Transaction> {
    return this.buildUnsigned(params.signer, 'dispute', [
      nativeToScVal(params.escrowId, { type: 'string' }),
      new Address(params.signer).toScVal(),
    ]);
  }

  // --- Keypair convenience methods (server-side / tests) ---

  async create(params: CreateEscrowParams, signer: Keypair): Promise<SubmitResult> {
    const tx = await this.buildCreate(params);
    const prepared = await this.simulate(tx);
    const assembled = SorobanRpc.assembleTransaction(tx, prepared).build();
    assembled.sign(signer);
    return this.submit(assembled.toXDR());
  }

  async release(params: EscrowActionParams, signer: Keypair): Promise<SubmitResult> {
    return this.invokeWithKeypair(await this.buildRelease(params), signer);
  }

  async refund(params: EscrowActionParams, signer: Keypair): Promise<SubmitResult> {
    return this.invokeWithKeypair(await this.buildRefund(params), signer);
  }

  async dispute(params: EscrowActionParams, signer: Keypair): Promise<SubmitResult> {
    return this.invokeWithKeypair(await this.buildDispute(params), signer);
  }

  private async invokeWithKeypair(tx: Transaction, signer: Keypair): Promise<SubmitResult> {
    const prepared = await this.simulate(tx);
    const assembled = SorobanRpc.assembleTransaction(tx, prepared).build();
    assembled.sign(signer);
    return this.submit(assembled.toXDR());
  }

  // --- Events ---

  /**
   * Subscribes to decoded contract events via Soroban RPC `getEvents`.
   */
  events(options: ContractEventOptions): AsyncGenerator<ContractEvent, void, unknown> {
    return subscribeToContractEvents(this.server, this.contractId, options);
  }

  // --- Read-only ---

  async get(params: GetEscrowParams): Promise<Escrow> {
    // Use contract id as simulation source for read calls.
    const raw = await this.simulateRead<Record<string, unknown>>(this.contractId, 'get', [
      nativeToScVal(params.escrowId, { type: 'string' }),
    ]);
    return {
      depositor: String(raw.depositor),
      beneficiary: String(raw.beneficiary),
      arbiter: String(raw.arbiter),
      amount: BigInt(raw.amount as bigint),
      token: String(raw.token),
      status: raw.status as Escrow['status'],
      deadline: raw.deadline !== undefined ? Number(raw.deadline) : undefined,
    };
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
  async submit(signedXdr: string): Promise<SubmitResult> {
    const tx = TransactionBuilder.fromXDR(signedXdr, this.networkPassphrase) as Transaction;
    const sent = await this.server.sendTransaction(tx);

    if (sent.status === 'ERROR') {
      throw this.toError(JSON.stringify(sent.errorResult ?? sent.status));
    }

    let response = await this.server.getTransaction(sent.hash);
    while (response.status === SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
      await sleep(1000);
      response = await this.server.getTransaction(sent.hash);
    }

    if (response.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
      throw this.toError(JSON.stringify((response as any).resultXdr ?? response.status));
    }

    const success = response as SorobanRpc.Api.GetSuccessfulTransactionResponse;
    const retval = success.returnValue;
    return {
      hash: sent.hash,
      status: 'SUCCESS',
      result: retval ? scValToNative(retval) : undefined,
    };
  }
}
