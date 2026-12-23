import { describe, expect, it, vi } from 'vitest';
import { Transaction } from '@stellar/stellar-sdk';
import { EscrowContract } from './escrow';

function makeServer() {
  return {
    getAccount: vi.fn().mockResolvedValue({ accountId: () => 'G'.padEnd(56, 'A'), sequenceNumber: () => '1', sequence: '1', incrementSequenceNumber: vi.fn() }),
    simulateTransaction: vi.fn(),
    sendTransaction: vi.fn(),
    getTransaction: vi.fn(),
  } as any;
}

const opts = {
  contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  network: 'testnet' as const,
  rpcUrl: 'https://soroban-testnet.stellar.org',
};

const depositor = 'GAJ7KJ3Q6L6Q2W7Y4N6R2ZQ4Y2V6K3M7N5P4Q8R2S6T1U9V3W5X7Y1Z2';
const beneficiary = 'GBJ7KJ3Q6L6Q2W7Y4N6R2ZQ4Y2V6K3M7N5P4Q8R2S6T1U9V3W5X7Y1Z3';
const arbiter = 'GCJ7KJ3Q6L6Q2W7Y4N6R2ZQ4Y2V6K3M7N5P4Q8R2S6T1U9V3W5X7Y1Z4';
const token = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';

describe('EscrowContract builders', () => {
  it('buildCreate returns an unsigned transaction', async () => {
    const server = makeServer();
    const c = new EscrowContract({ ...opts, server });
    const tx = await c.buildCreate({ depositor, beneficiary, arbiter, amount: 10n, token, deadline: 99 });
    expect(tx).toBeInstanceOf(Transaction);
    expect(tx.operations).toHaveLength(1);
    expect((tx.operations[0] as any).func).toBeDefined();
  });

  it('buildRelease returns an unsigned transaction', async () => {
    const server = makeServer();
    const c = new EscrowContract({ ...opts, server });
    const tx = await c.buildRelease({ escrowId: 'escrow-1', signer: depositor });
    expect(tx).toBeInstanceOf(Transaction);
    expect(tx.operations).toHaveLength(1);
  });

  it('buildRefund returns an unsigned transaction', async () => {
    const server = makeServer();
    const c = new EscrowContract({ ...opts, server });
    const tx = await c.buildRefund({ escrowId: 'escrow-1', signer: depositor });
    expect(tx).toBeInstanceOf(Transaction);
    expect(tx.operations).toHaveLength(1);
  });

  it('buildDispute returns an unsigned transaction', async () => {
    const server = makeServer();
    const c = new EscrowContract({ ...opts, server });
    const tx = await c.buildDispute({ escrowId: 'escrow-1', signer: depositor });
    expect(tx).toBeInstanceOf(Transaction);
    expect(tx.operations).toHaveLength(1);
  });
});
