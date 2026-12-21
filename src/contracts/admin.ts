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

import { FacilPayContractError, type FacilPayNetwork } from './payment';

export interface AdminContractOptions {
  /** Deployed admin contract id (C...). */
  contractId: string;
  /** Admin address expected to authorize configuration changes. */
  adminAddress: string;
  /** Target network. */
  network: FacilPayNetwork;
  /** Soroban RPC endpoint. */
  rpcUrl: string;
  /** Optional network passphrase override (defaults derived from `network`). */
  networkPassphrase?: string;
  /** Optional RPC server override, useful for custom transports and tests. */
  server?: Pick<SorobanRpc.Server, 'getAccount' | 'simulateTransaction'>;
}

export type AdminConfig = Record<string, unknown>;

const NETWORK_PASSPHRASES: Record<FacilPayNetwork, string> = {
  mainnet: Networks.PUBLIC,
  testnet: Networks.TESTNET,
  futurenet: Networks.FUTURENET,
  local: Networks.STANDALONE,
};

/**
 * Bindings for the FacilPay admin contract.
 *
 * Admin writes return unsigned transactions for an admin wallet to sign.
 */
export class AdminContract {
  readonly contractId: string;
  readonly adminAddress: string;
  readonly network: FacilPayNetwork;
  readonly rpcUrl: string;
  readonly networkPassphrase: string;

  private readonly server: Pick<SorobanRpc.Server, 'getAccount' | 'simulateTransaction'>;
  private readonly contract: Contract;

  constructor(options: AdminContractOptions) {
    this.contractId = options.contractId;
    this.adminAddress = options.adminAddress;
    this.network = options.network;
    this.rpcUrl = options.rpcUrl;
    this.networkPassphrase = options.networkPassphrase ?? NETWORK_PASSPHRASES[options.network];
    this.server = options.server ?? new SorobanRpc.Server(this.rpcUrl);
    this.contract = new Contract(this.contractId);
  }

  private assertAdmin(signer: string): void {
    if (signer !== this.adminAddress) {
      throw new FacilPayContractError('Signer is not the admin');
    }
  }

  private async buildUnsigned(
    signer: string,
    method: string,
    args: xdr.ScVal[],
  ): Promise<Transaction> {
    const account = await this.server.getAccount(signer);
    return new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();
  }

  private async simulate<T>(source: string, method: string, args: xdr.ScVal[]): Promise<T> {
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
      const unauthorized = /Unauthorized|Error\((?:Contract,\s*)?3\)/i.test(response.error);
      throw new FacilPayContractError(unauthorized ? 'Signer is not the admin' : response.error);
    }

    const retval = (response as SorobanRpc.Api.SimulateTransactionSuccessResponse).result?.retval;
    if (!retval) {
      throw new FacilPayContractError('Admin contract returned no value');
    }
    return scValToNative(retval) as T;
  }

  /** Reads the admin contract configuration. */
  async getConfig(source: string = this.adminAddress): Promise<AdminConfig> {
    const result = await this.simulate<unknown>(source, 'get_config', []);
    if (typeof result !== 'object' || result === null || Array.isArray(result)) {
      throw new FacilPayContractError('Admin contract returned an invalid configuration');
    }
    return result as AdminConfig;
  }

  /** Builds an unsigned transaction to update the contract fee. */
  async setFee(fee: number, signer: string = this.adminAddress): Promise<Transaction> {
    this.assertAdmin(signer);
    return this.buildUnsigned(signer, 'set_fee', [
      new Address(signer).toScVal(),
      nativeToScVal(fee, { type: 'u32' }),
    ]);
  }

  /** Builds an unsigned transaction to pause the contract. */
  async pause(signer: string = this.adminAddress): Promise<Transaction> {
    this.assertAdmin(signer);
    return this.buildUnsigned(signer, 'pause', [new Address(signer).toScVal()]);
  }

  /** Builds an unsigned transaction to unpause the contract. */
  async unpause(signer: string = this.adminAddress): Promise<Transaction> {
    this.assertAdmin(signer);
    return this.buildUnsigned(signer, 'unpause', [new Address(signer).toScVal()]);
  }

  /** Builds an unsigned transaction to set a merchant's volume limit. */
  async setMerchantVolumeLimit(
    merchant: string,
    limit: bigint,
    signer: string = this.adminAddress,
  ): Promise<Transaction> {
    this.assertAdmin(signer);
    return this.buildUnsigned(signer, 'set_merchant_volume_limit', [
      new Address(signer).toScVal(),
      new Address(merchant).toScVal(),
      nativeToScVal(limit, { type: 'i128' }),
    ]);
  }

  /** Reads a merchant's configured volume limit. */
  async getMerchantVolumeLimit(
    merchant: string,
    source: string = this.adminAddress,
  ): Promise<bigint> {
    const result = await this.simulate<unknown>(source, 'get_merchant_volume_limit', [
      new Address(merchant).toScVal(),
    ]);
    if (typeof result !== 'bigint') {
      throw new FacilPayContractError('Admin contract returned an invalid merchant volume limit');
    }
    return result;
  }
}
