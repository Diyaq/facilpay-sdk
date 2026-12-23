import { Account, Keypair, StrKey, nativeToScVal } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';

import { AdminContract, FacilPayContractError } from '../../src/contracts';

describe('AdminContract', () => {
  const adminAddress = Keypair.random().publicKey();
  const merchant = Keypair.random().publicKey();
  const contractId = StrKey.encodeContract(Buffer.alloc(32));

  function createContract() {
    const server = {
      getAccount: vi.fn().mockResolvedValue(new Account(adminAddress, '1')),
      simulateTransaction: vi.fn(),
    };
    const contract = new AdminContract({
      contractId,
      adminAddress,
      network: 'testnet',
      rpcUrl: 'https://soroban-testnet.stellar.org',
      server,
    });
    return { contract, server };
  }

  it('exports the binding and builds unsigned admin transactions', async () => {
    const { contract, server } = createContract();

    await expect(contract.setFee(250)).resolves.toMatchObject({
      source: adminAddress,
    });
    await expect(contract.pause()).resolves.toBeDefined();
    await expect(contract.unpause(adminAddress)).resolves.toBeDefined();
    await expect(contract.setMerchantVolumeLimit(merchant, 5_000_000n)).resolves.toBeDefined();
    expect(server.getAccount).toHaveBeenCalledTimes(4);
  });

  it('rejects admin writes from a non-admin signer before contacting RPC', async () => {
    const { contract, server } = createContract();
    const otherSigner = Keypair.random().publicKey();

    await expect(contract.setFee(250, otherSigner)).rejects.toMatchObject({
      name: 'FacilPayContractError',
      message: 'Signer is not the admin',
    } satisfies Partial<FacilPayContractError>);
    await expect(contract.pause(otherSigner)).rejects.toThrow('Signer is not the admin');
    await expect(contract.unpause(otherSigner)).rejects.toThrow('Signer is not the admin');
    await expect(
      contract.setMerchantVolumeLimit(merchant, 5_000_000n, otherSigner),
    ).rejects.toThrow('Signer is not the admin');
    expect(server.getAccount).not.toHaveBeenCalled();
  });

  it('decodes configuration and merchant volume limits from simulations', async () => {
    const { contract, server } = createContract();
    server.simulateTransaction
      .mockResolvedValueOnce({
        transactionData: {},
        result: { retval: nativeToScVal({ fee: 250 }) },
      })
      .mockResolvedValueOnce({
        transactionData: {},
        result: { retval: nativeToScVal(5_000_000n, { type: 'i128' }) },
      });

    await expect(contract.getConfig()).resolves.toEqual({ fee: 250n });
    await expect(contract.getMerchantVolumeLimit(merchant)).resolves.toBe(5_000_000n);
    expect(server.simulateTransaction).toHaveBeenCalledTimes(2);
  });
});
