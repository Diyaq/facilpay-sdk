import { describe, it, expect, vi, beforeEach } from 'vitest';

const builderCalls: any[] = [];

vi.mock('@stellar/stellar-sdk', () => {
  class FakeBuilder {
    opts: any;
    timeoutVal: any;
    constructor(_account: any, opts: any) {
      this.opts = opts;
      builderCalls.push(this);
    }
    addOperation() { return this; }
    setTimeout(v: number) { this.timeoutVal = v; return this; }
    build() { return { fee: this.opts.fee, timeoutSeconds: this.timeoutVal, _built: true }; }
  }
  class FakeAccount {
    constructor(public address: string, public seq: string) {}
  }
  return {
    Account: FakeAccount,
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
        isSimulationError: () => false,
        isSimulationSuccess: () => true,
      },
      Server: class {
        getAccount = vi.fn().mockResolvedValue({ sequenceNumber: '1' });
        simulateTransaction = vi.fn();
        sendTransaction = vi.fn();
        getTransaction = vi.fn();
        getEvents = vi.fn();
      },
      assembleTransaction: (_tx: any, _sim: any) => ({ build: () => ({ assembled: true }) }),
    },
    Transaction: class {},
    TransactionBuilder: FakeBuilder,
    Operation: { invokeContractFunction: (x: any) => x },
    nativeToScVal: (v: unknown) => v,
    scValToNative: (v: unknown) => v,
    xdr: {},
  };
});

import { PaymentContract } from '../../src/contracts/payment';
import { RefundContract } from '../../src/contracts/refund';
import { EscrowContract } from '../../src/contracts/escrow';

const base = {
  contractId: 'CABC',
  network: 'testnet' as const,
  rpcUrl: 'https://example.com',
};

describe('contract build options', () => {
  beforeEach(() => {
    builderCalls.length = 0;
  });

  it('uses defaults for payment contract', async () => {
    const c = new PaymentContract(base);
    const tx: any = await c.createPayment({
      customer: 'GCU',
      merchant: 'GME',
      token: 'CTOK',
      amount: 1n,
    });
    expect(tx.fee).toBe('100');
    expect(tx.timeoutSeconds).toBe(30);
  });

  it('accepts constructor and per-call overrides for payment contract', async () => {
    const c = new PaymentContract({ ...base, fee: '500', timeoutSeconds: 60 });
    const tx: any = await c.createPayment(
      { customer: 'GCU', merchant: 'GME', token: 'CTOK', amount: 1n },
      { fee: '700', timeoutSeconds: 90 },
    );
    expect(tx.fee).toBe('700');
    expect(tx.timeoutSeconds).toBe(90);
  });

  it('rejects invalid fee and timeoutSeconds', () => {
    expect(() => new PaymentContract({ ...base, fee: '0' })).toThrow(/fee/);
    expect(() => new PaymentContract({ ...base, fee: '-1' })).toThrow(/fee/);
    expect(() => new PaymentContract({ ...base, timeoutSeconds: 0 })).toThrow(/timeoutSeconds/);
    expect(() => new PaymentContract({ ...base, timeoutSeconds: -5 })).toThrow(/timeoutSeconds/);
  });

  it('uses defaults and overrides for refund contract', async () => {
    const c = new RefundContract(base);
    const tx: any = await c.request({
      paymentId: 1n,
      customer: 'GCU',
      amount: 1n,
      reason: 0,
    });
    expect(tx.fee).toBe('100');
    expect(tx.timeoutSeconds).toBe(30);

    const tx2: any = await c.request(
      { paymentId: 1n, customer: 'GCU', amount: 1n, reason: 0 },
      { fee: '250', timeoutSeconds: 45 },
    );
    expect(tx2.fee).toBe('250');
    expect(tx2.timeoutSeconds).toBe(45);
  });

  it('uses defaults and overrides for escrow contract build', async () => {
    const server = {
      getAccount: vi.fn().mockResolvedValue({ sequenceNumber: () => '1' }),
      simulateTransaction: vi.fn().mockResolvedValue({ result: { retval: {} } }),
      sendTransaction: vi.fn().mockResolvedValue({ hash: 'h', status: 'PENDING' }),
    } as any;
    const c = new EscrowContract({ ...base, server, fee: '333', timeoutSeconds: 55 });
    // call private build via create path would require full simulation; instead test build directly
    const tx: any = await (c as any).build('release', [], 'GCU', { fee: '444', timeoutSeconds: 66 });
    expect(tx.fee).toBe('444');
    expect(tx.timeoutSeconds).toBe(66);

    const tx2: any = await (c as any).build('release', [], 'GCU');
    expect(tx2.fee).toBe('333');
    expect(tx2.timeoutSeconds).toBe(55);
  });
});
