import { describe, expect, it, vi } from 'vitest';
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { ContractSigningError, keypairSigner } from './signer';
import { EscrowContract } from './escrow';

function makeServer() {
  return {
    getAccount: vi.fn().mockResolvedValue({
      accountId: () => 'G'.padEnd(56, 'A'),
      sequenceNumber: () => '1',
      sequence: '1',
      incrementSequenceNumber: vi.fn(),
    }),
    simulateTransaction: vi.fn(),
    sendTransaction: vi.fn(),
    getTransaction: vi.fn(),
  } as any;
}

const contractOpts = {
  contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  network: 'testnet' as const,
  rpcUrl: 'https://soroban-testnet.stellar.org',
};

describe('keypairSigner', () => {
  it('signs an XDR and returns signed XDR', async () => {
    const kp = Keypair.random();
    const source = new Account(kp.publicKey(), '1');
    const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
      .setTimeout(30)
      .build();

    const signer = keypairSigner(kp);
    const signed = await signer.signTransaction(tx.toXDR(), { networkPassphrase: Networks.TESTNET });
    expect(typeof signed).toBe('string');
    expect(signed).not.toBe(tx.toXDR());
  });
});

describe('signAndSubmit', () => {
  it('submits after a successful wallet signature', async () => {
    const server = makeServer();
    const c = new EscrowContract({ ...contractOpts, server });
    const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '1'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
      .setTimeout(30)
      .build();

    const signer = { signTransaction: vi.fn().mockResolvedValue(tx.toXDR()) };
    const submitSpy = vi.spyOn(c, 'submit').mockResolvedValue({ hash: 'abc', status: 'SUCCESS' });

    const result = await c.signAndSubmit(tx, signer);
    expect(signer.signTransaction).toHaveBeenCalledWith(tx.toXDR(), { networkPassphrase: c.networkPassphrase });
    expect(submitSpy).toHaveBeenCalledWith(tx.toXDR());
    expect(result.hash).toBe('abc');
  });

  it('surfaces a rejected signature with the original error as cause', async () => {
    const server = makeServer();
    const c = new EscrowContract({ ...contractOpts, server });
    const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '1'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
      .setTimeout(30)
      .build();

    const original = new Error('User declined');
    const signer = { signTransaction: vi.fn().mockRejectedValue(original) };

    await expect(c.signAndSubmit(tx, signer)).rejects.toMatchObject({
      name: 'ContractSigningError',
      cause: original,
    });
  });
});
