import { describe, it, expect, vi, beforeEach } from 'vitest';

const assembleMock = vi.fn();

vi.mock('@stellar/stellar-sdk', () => {
  class FakeBuilder {
    opts: any;
    constructor(_account: any, opts: any) { this.opts = opts; }
    addOperation() { return this; }
    setTimeout() { return this; }
    build() { return { built: true, fee: this.opts.fee }; }
  }
  return {
    Account: class { constructor(_a: string, _s: string) {} },
    Address: class { constructor(public v: string) {} toScVal() { return this.v; } },
    Contract: class { call() { return { call: true }; } },
    Networks: {
      PUBLIC: 'Public Global Stellar Network ; September 2015',
      TESTNET: 'Test SDF Network ; September 2015',
      FUTURENET: 'Test SDF Future Network ; October 2022',
      STANDALONE: 'Standalone Network ; February 2017',
    },
    SorobanRpc: {
      Api: {
        GetTransactionStatus: { NOT_FOUND: 'NOT_FOUND', FAILED: 'FAILED', SUCCESS: 'SUCCESS' },
        isSimulationError: (r: any) => !!r.error,
        isSimulationSuccess: (r: any) => !r.error,
      },
      Server: class {
        getAccount = vi.fn().mockResolvedValue({ sequenceNumber: '1' });
        simulateTransaction = vi.fn().mockResolvedValue({ result: { retval: 'sim' }, transactionData: { soroban: true } });
        sendTransaction = vi.fn();
        getTransaction = vi.fn();
        getEvents = vi.fn();
      },
      assembleTransaction: (...args: any[]) => assembleMock(...args),
    },
    Transaction: class {},
    TransactionBuilder: FakeBuilder,
    nativeToScVal: (v: unknown) => v,
    scValToNative: (v: unknown) => v,
    xdr: {},
  };
});

import { PaymentContract, FacilPayContractError } from '../../src/contracts/payment';
import { RefundContract } from '../../src/contracts/refund';

const base = { contractId: 'CABC', network: 'testnet' as const, rpcUrl: 'https://example.com' };

describe('prepared transactions', () => {
  beforeEach(() => {
    assembleMock.mockReset();
    assembleMock.mockImplementation((tx: any, sim: any) => ({
      build: () => ({ prepared: true, tx, sim }),
    }));
  });

  it('returns a prepared transaction by default for payment builders', async () => {
    const c = new PaymentContract(base);
    const tx: any = await c.createPayment({ customer: 'GCU', merchant: 'GME', token: 'CTOK', amount: 1n });
    expect(tx.prepared).toBe(true);
    expect(tx.sim.transactionData).toEqual({ soroban: true });
    expect(assembleMock).toHaveBeenCalledTimes(1);
  });

  it('can skip preparation', async () => {
    const c = new PaymentContract(base);
    const tx: any = await c.createPayment(
      { customer: 'GCU', merchant: 'GME', token: 'CTOK', amount: 1n },
      { prepare: false },
    );
    expect(tx.prepared).toBeUndefined();
    expect(tx.built).toBe(true);
    expect(assembleMock).not.toHaveBeenCalled();
  });

  it('throws FacilPayContractError with code on simulation failure', async () => {
    const c = new PaymentContract(base);
    (c as any).server.simulateTransaction.mockResolvedValueOnce({ error: 'HostError: Error(Contract, 2)' });
    await expect(
      c.createPayment({ customer: 'GCU', merchant: 'GME', token: 'CTOK', amount: 1n }),
    ).rejects.toMatchObject({ name: 'PaymentNotFound', code: 2 });
  });

  it('prepares refund builder transactions by default', async () => {
    const c = new RefundContract(base);
    const tx: any = await c.request({ paymentId: 1n, customer: 'GCU', amount: 1n, reason: 0 });
    expect(tx.prepared).toBe(true);
    expect(assembleMock).toHaveBeenCalledTimes(1);
  });
});
