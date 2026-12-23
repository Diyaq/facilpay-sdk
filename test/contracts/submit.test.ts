import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@stellar/stellar-sdk', () => {
  class TransactionBuilder {
    static fromXDR() {
      return { _tx: true };
    }
  }
  return {
    Account: class {},
    Address: class { toScVal() { return {}; } },
    Contract: class { call() { return {}; } },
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
      },
      Server: class {},
    },
    Transaction: class {},
    TransactionBuilder,
    nativeToScVal: (v: unknown) => v,
    scValToNative: (v: unknown) => v,
    xdr: {},
  };
});

import { submitSignedTransaction, FacilPayContractError } from '../../src/contracts/payment';

const NOT_FOUND = 'NOT_FOUND';
const SUCCESS = 'SUCCESS';
const FAILED = 'FAILED';

function makeServer(overrides: Partial<{ sendTransaction: any; getTransaction: any }> = {}) {
  return {
    sendTransaction: vi.fn().mockResolvedValue({ status: 'PENDING', hash: 'txhash123' }),
    getTransaction: vi.fn().mockResolvedValue({ status: SUCCESS, returnValue: undefined }),
    ...overrides,
  } as any;
}

describe('submitSignedTransaction', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns result on success', async () => {
    const server = makeServer({
      getTransaction: vi
        .fn()
        .mockResolvedValueOnce({ status: NOT_FOUND })
        .mockResolvedValueOnce({ status: SUCCESS, returnValue: 'ok' }),
    });

    const promise = submitSignedTransaction(server, 'signed-xdr', 'Test SDF Network ; September 2015', {
      timeoutMs: 5000,
      pollIntervalMs: 100,
    });
    await vi.advanceTimersByTimeAsync(100);
    const result = await promise;

    expect(result).toEqual({ hash: 'txhash123', status: 'SUCCESS', result: 'ok' });
    expect(server.sendTransaction).toHaveBeenCalledTimes(1);
    expect(server.getTransaction).toHaveBeenCalledTimes(2);
  });

  it('throws on failed transaction', async () => {
    const server = makeServer({
      getTransaction: vi.fn().mockResolvedValue({ status: FAILED, resultXdr: 'bad' }),
    });

    await expect(
      submitSignedTransaction(server, 'signed-xdr', 'pass', { timeoutMs: 5000, pollIntervalMs: 100 }),
    ).rejects.toBeInstanceOf(FacilPayContractError);
  });

  it('times out and includes the transaction hash', async () => {
    const server = makeServer({
      getTransaction: vi.fn().mockResolvedValue({ status: NOT_FOUND }),
    });

    const promise = submitSignedTransaction(server, 'signed-xdr', 'pass', {
      timeoutMs: 500,
      pollIntervalMs: 100,
    });
    const assertion = expect(promise).rejects.toMatchObject({
      name: 'FacilPayContractError',
      message: expect.stringContaining('txhash123'),
    });
    await vi.advanceTimersByTimeAsync(600);
    await assertion;
  });

  it('aborts polling immediately', async () => {
    const server = makeServer({
      getTransaction: vi.fn().mockResolvedValue({ status: NOT_FOUND }),
    });
    const controller = new AbortController();

    const promise = submitSignedTransaction(server, 'signed-xdr', 'pass', {
      timeoutMs: 5000,
      pollIntervalMs: 1000,
      signal: controller.signal,
    });
    // let the first getTransaction happen
    await Promise.resolve();
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });
});
