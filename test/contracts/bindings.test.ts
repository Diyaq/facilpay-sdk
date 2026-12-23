import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Account,
  Address,
  Keypair,
  Networks,
  SorobanRpc,
  StrKey,
  nativeToScVal,
  scValToNative,
  xdr,
  type Operation,
  type Transaction,
} from '@stellar/stellar-sdk';
import {
  FACILPAY_CONTRACT_ERRORS,
  FacilPayContractError,
  PaymentContract,
} from '../../src/contracts/payment';
import { EscrowContract } from '../../src/contracts/escrow';
import { RefundContract, RefundReasonCode } from '../../src/contracts/refund';

/**
 * Offline tests for the payment, escrow and refund contract bindings.
 *
 * `SorobanRpc.Server` is replaced with a mock whose methods are shared
 * `vi.fn()`s, so no request ever leaves the process. Transactions are built
 * with the real Stellar SDK and decoded back, so the tests check the exact
 * function name and the order, ScVal type and value of every argument.
 */

const rpc = vi.hoisted(() => ({
  urls: [] as string[],
  getAccount: vi.fn(),
  simulateTransaction: vi.fn(),
  sendTransaction: vi.fn(),
  getTransaction: vi.fn(),
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();

  class MockServer {
    getAccount = rpc.getAccount;
    simulateTransaction = rpc.simulateTransaction;
    sendTransaction = rpc.sendTransaction;
    getTransaction = rpc.getTransaction;

    constructor(url: string) {
      rpc.urls.push(url);
    }
  }

  return {
    ...actual,
    SorobanRpc: {
      ...actual.SorobanRpc,
      Server: MockServer,
      // The real implementation needs a full simulation footprint; the
      // bindings only need it to hand back the transaction they built.
      assembleTransaction: vi.fn((tx: unknown) => ({ build: () => tx })),
    },
  };
});

// i128 / u64 values that do not fit in a JS number.
const MAX_I128 = 2n ** 127n - 1n;
const NEGATIVE_I128 = -(2n ** 100n) - 7n;
const MAX_U64 = 2n ** 64n - 1n;
const LARGE_U64 = 2n ** 53n + 1n;

const customerKp = Keypair.random();
const merchantKp = Keypair.random();
const CUSTOMER = customerKp.publicKey();
const MERCHANT = merchantKp.publicKey();
const ARBITER = Keypair.random().publicKey();
const PAYMENT_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 1));
const ESCROW_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 2));
const REFUND_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 3));
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 4));
const RPC_URL = 'https://rpc.example.invalid';

interface DecodedArg {
  type: string;
  value: unknown;
}

function decodeInvocation(tx: Transaction): { contractId: string; method: string; args: DecodedArg[] } {
  expect(tx.operations).toHaveLength(1);
  const op = tx.operations[0] as Operation.InvokeHostFunction;
  expect(op.type).toBe('invokeHostFunction');
  const call = op.func.invokeContract();
  return {
    contractId: Address.fromScAddress(call.contractAddress()).toString(),
    method: call.functionName().toString(),
    args: call.args().map((arg) => ({ type: arg.switch().name, value: scValToNative(arg) as unknown })),
  };
}

function address(value: string): DecodedArg {
  return { type: 'scvAddress', value };
}
function i128(value: bigint): DecodedArg {
  return { type: 'scvI128', value };
}
function u64(value: bigint): DecodedArg {
  return { type: 'scvU64', value };
}
function u32(value: number): DecodedArg {
  return { type: 'scvU32', value };
}
function str(value: string): DecodedArg {
  return { type: 'scvString', value };
}

function simulationSuccess(retval?: xdr.ScVal) {
  return {
    id: '1',
    latestLedger: 1,
    events: [],
    _parsed: true,
    transactionData: {},
    minResourceFee: '100',
    cost: { cpuInsns: '0', memBytes: '0' },
    ...(retval ? { result: { auth: [], retval } } : {}),
  };
}

function simulationError(error: string) {
  return { id: '1', latestLedger: 1, events: [], _parsed: true, error };
}

function simulatedTx(index = 0): Transaction {
  const call = rpc.simulateTransaction.mock.calls[index];
  if (!call) throw new Error(`simulateTransaction was not called ${index + 1} time(s)`);
  return call[0] as Transaction;
}

function sentTx(index = 0): Transaction {
  const call = rpc.sendTransaction.mock.calls[index];
  if (!call) throw new Error(`sendTransaction was not called ${index + 1} time(s)`);
  return call[0] as Transaction;
}

async function contractError(promise: Promise<unknown>): Promise<FacilPayContractError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(FacilPayContractError);
    return err as FacilPayContractError;
  }
  throw new Error('Expected the call to reject with a FacilPayContractError');
}

beforeEach(() => {
  rpc.urls.length = 0;
  rpc.getAccount.mockReset();
  rpc.simulateTransaction.mockReset();
  rpc.sendTransaction.mockReset();
  rpc.getTransaction.mockReset();
  vi.mocked(SorobanRpc.assembleTransaction).mockClear();
  rpc.getAccount.mockImplementation(async (id: string) => new Account(id, '100'));
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// PaymentContract
// ---------------------------------------------------------------------------

function paymentScVal(id: bigint, amount: bigint, createdAt: bigint, expiresAt: bigint): xdr.ScVal {
  return nativeToScVal(
    {
      id,
      customer: CUSTOMER,
      merchant: MERCHANT,
      token: TOKEN,
      amount,
      status: 'Pending',
      created_at: createdAt,
      expires_at: expiresAt,
    },
    {
      type: {
        id: ['symbol', 'u64'],
        customer: ['symbol', 'address'],
        merchant: ['symbol', 'address'],
        token: ['symbol', 'address'],
        amount: ['symbol', 'i128'],
        status: ['symbol', 'symbol'],
        created_at: ['symbol', 'u64'],
        expires_at: ['symbol', 'u64'],
      },
    },
  );
}

describe('PaymentContract', () => {
  const newContract = (network: 'testnet' | 'mainnet' = 'testnet') =>
    new PaymentContract({ contractId: PAYMENT_CONTRACT_ID, network, rpcUrl: RPC_URL });

  it('creates its RPC server from rpcUrl and derives the network passphrase', async () => {
    const contract = newContract('mainnet');
    expect(rpc.urls).toEqual([RPC_URL]);
    expect(contract.networkPassphrase).toBe(Networks.PUBLIC);
    expect(newContract('testnet').networkPassphrase).toBe(Networks.TESTNET);

    const tx = await contract.cancelPayment({ paymentId: 1n, caller: CUSTOMER });
    expect(tx.networkPassphrase).toBe(Networks.PUBLIC);
  });

  describe('write methods', () => {
    it('createPayment calls create_payment with (customer, merchant, token, amount: i128, expiresAt: u64)', async () => {
      const tx = await newContract().createPayment({
        customer: CUSTOMER,
        merchant: MERCHANT,
        token: TOKEN,
        amount: MAX_I128,
        expiresAt: MAX_U64,
      });

      expect(rpc.getAccount).toHaveBeenCalledWith(CUSTOMER);
      expect(tx.source).toBe(CUSTOMER);
      expect(tx.networkPassphrase).toBe(Networks.TESTNET);
      expect(tx.signatures).toHaveLength(0);
      expect(decodeInvocation(tx)).toEqual({
        contractId: PAYMENT_CONTRACT_ID,
        method: 'create_payment',
        args: [address(CUSTOMER), address(MERCHANT), address(TOKEN), i128(MAX_I128), u64(MAX_U64)],
      });
    });

    it('createPayment defaults expiresAt to 0 (u64)', async () => {
      const tx = await newContract().createPayment({
        customer: CUSTOMER,
        merchant: MERCHANT,
        token: TOKEN,
        amount: 10n,
      });

      expect(decodeInvocation(tx).args[4]).toEqual(u64(0n));
    });

    it('payInstallment calls pay_installment with (paymentId: u64, payer, amount: i128)', async () => {
      const tx = await newContract().payInstallment({
        paymentId: LARGE_U64,
        payer: CUSTOMER,
        amount: NEGATIVE_I128,
      });

      expect(rpc.getAccount).toHaveBeenCalledWith(CUSTOMER);
      expect(tx.source).toBe(CUSTOMER);
      expect(decodeInvocation(tx)).toEqual({
        contractId: PAYMENT_CONTRACT_ID,
        method: 'pay_installment',
        args: [u64(LARGE_U64), address(CUSTOMER), i128(NEGATIVE_I128)],
      });
    });

    it('cancelPayment calls cancel_payment with (paymentId: u64, caller)', async () => {
      const tx = await newContract().cancelPayment({ paymentId: 42n, caller: MERCHANT });

      expect(rpc.getAccount).toHaveBeenCalledWith(MERCHANT);
      expect(tx.source).toBe(MERCHANT);
      expect(decodeInvocation(tx)).toEqual({
        contractId: PAYMENT_CONTRACT_ID,
        method: 'cancel_payment',
        args: [u64(42n), address(MERCHANT)],
      });
    });
  });

  describe('read methods', () => {
    it('getPayment simulates get_payment(u64) and decodes i128/u64 fields to bigint without precision loss', async () => {
      rpc.simulateTransaction.mockResolvedValue(
        simulationSuccess(paymentScVal(MAX_U64, MAX_I128, LARGE_U64, MAX_U64)),
      );

      const payment = await newContract().getPayment(MAX_U64, CUSTOMER);

      expect(rpc.getAccount).not.toHaveBeenCalled();
      expect(simulatedTx().source).toBe(CUSTOMER);
      expect(decodeInvocation(simulatedTx())).toEqual({
        contractId: PAYMENT_CONTRACT_ID,
        method: 'get_payment',
        args: [u64(MAX_U64)],
      });
      expect(payment).toEqual({
        id: MAX_U64,
        customer: CUSTOMER,
        merchant: MERCHANT,
        token: TOKEN,
        amount: MAX_I128,
        status: 'Pending',
        createdAt: LARGE_U64,
        expiresAt: MAX_U64,
      });
      expect(typeof payment.amount).toBe('bigint');
      expect(typeof payment.id).toBe('bigint');
    });

    it('getPayment keeps negative i128 amounts exact', async () => {
      rpc.simulateTransaction.mockResolvedValue(simulationSuccess(paymentScVal(1n, NEGATIVE_I128, 0n, 0n)));

      const payment = await newContract().getPayment(1n, CUSTOMER);

      expect(payment.amount).toBe(NEGATIVE_I128);
    });

    it('getPaymentsByCustomer simulates get_payments_by_customer(address) and decodes every payment', async () => {
      rpc.simulateTransaction.mockResolvedValue(
        simulationSuccess(
          xdr.ScVal.scvVec([paymentScVal(1n, MAX_I128, 1n, 2n), paymentScVal(LARGE_U64, 5n, 3n, 4n)]),
        ),
      );

      const payments = await newContract().getPaymentsByCustomer(CUSTOMER, MERCHANT);

      expect(simulatedTx().source).toBe(MERCHANT);
      expect(decodeInvocation(simulatedTx())).toMatchObject({
        method: 'get_payments_by_customer',
        args: [address(CUSTOMER)],
      });
      expect(payments.map((p) => [p.id, p.amount])).toEqual([
        [1n, MAX_I128],
        [LARGE_U64, 5n],
      ]);
    });

    it('getPaymentsByMerchant simulates get_payments_by_merchant(address)', async () => {
      rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVec([paymentScVal(9n, 9n, 9n, 9n)])));

      const payments = await newContract().getPaymentsByMerchant(MERCHANT, CUSTOMER);

      expect(decodeInvocation(simulatedTx())).toMatchObject({
        method: 'get_payments_by_merchant',
        args: [address(MERCHANT)],
      });
      expect(payments).toHaveLength(1);
      expect(payments[0]?.id).toBe(9n);
    });

    it('list reads return an empty array when the simulation has no return value', async () => {
      rpc.simulateTransaction.mockResolvedValue(simulationSuccess());

      await expect(newContract().getPaymentsByCustomer(CUSTOMER, CUSTOMER)).resolves.toEqual([]);
    });

    it('getAllowedTokens simulates get_allowed_tokens() with no arguments', async () => {
      rpc.simulateTransaction.mockResolvedValue(
        simulationSuccess(xdr.ScVal.scvVec([new Address(TOKEN).toScVal()])),
      );

      const tokens = await newContract().getAllowedTokens(CUSTOMER);

      expect(decodeInvocation(simulatedTx())).toMatchObject({ method: 'get_allowed_tokens', args: [] });
      expect(tokens).toEqual([TOKEN]);
    });

    it('isPaymentExpired simulates is_payment_expired(u64)', async () => {
      rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvBool(true)));

      await expect(newContract().isPaymentExpired(LARGE_U64, CUSTOMER)).resolves.toBe(true);
      expect(decodeInvocation(simulatedTx())).toMatchObject({
        method: 'is_payment_expired',
        args: [u64(LARGE_U64)],
      });
    });
  });

  describe('errors', () => {
    it.each(Object.entries(FACILPAY_CONTRACT_ERRORS))(
      'maps simulation error code %s to a FacilPayContractError named %s',
      async (code, name) => {
        const raw = `HostError: Error(Contract, #${code})`;
        rpc.simulateTransaction.mockResolvedValue(simulationError(raw));

        const err = await contractError(newContract().getPayment(1n, CUSTOMER));

        expect(err.code).toBe(Number(code));
        expect(err.name).toBe(name);
        expect(err.message).toBe(raw);
      },
    );

    it('leaves the code undefined when the simulation error has no contract code', async () => {
      rpc.simulateTransaction.mockResolvedValue(simulationError('host invocation failed'));

      const err = await contractError(newContract().isPaymentExpired(1n, CUSTOMER));

      expect(err.code).toBeUndefined();
      expect(err.name).toBe('FacilPayContractError');
      expect(err.message).toBe('host invocation failed');
    });

    it('maps a submission error to a FacilPayContractError', async () => {
      const contract = newContract();
      const tx = await contract.cancelPayment({ paymentId: 1n, caller: CUSTOMER });
      tx.sign(customerKp);
      rpc.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: 'h1', errorResult: 'Error(Contract, #7)' });

      const err = await contractError(contract.submit(tx.toXDR()));

      expect(err.code).toBe(7);
      expect(err.name).toBe('InsufficientBalance');
      expect(err.message).toBe(JSON.stringify('Error(Contract, #7)'));
      expect(rpc.getTransaction).not.toHaveBeenCalled();
    });

    it('maps a failed transaction to a FacilPayContractError', async () => {
      const contract = newContract();
      const tx = await contract.cancelPayment({ paymentId: 1n, caller: CUSTOMER });
      tx.sign(customerKp);
      rpc.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'h2' });
      rpc.getTransaction.mockResolvedValue({
        status: SorobanRpc.Api.GetTransactionStatus.FAILED,
        resultXdr: 'Error(Contract, #3)',
      });

      const err = await contractError(contract.submit(tx.toXDR()));

      expect(err.code).toBe(3);
      expect(err.name).toBe('PaymentAlreadyCompleted');
      expect(err.message).toBe(JSON.stringify('Error(Contract, #3)'));
    });
  });

  it('submit sends the signed transaction, polls until it lands and decodes the return value', async () => {
    vi.useFakeTimers();
    const contract = newContract();
    const tx = await contract.cancelPayment({ paymentId: 1n, caller: CUSTOMER });
    tx.sign(customerKp);
    const signedXdr = tx.toXDR();
    rpc.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'h3' });
    rpc.getTransaction
      .mockResolvedValueOnce({ status: SorobanRpc.Api.GetTransactionStatus.NOT_FOUND })
      .mockResolvedValueOnce({
        status: SorobanRpc.Api.GetTransactionStatus.SUCCESS,
        returnValue: nativeToScVal(MAX_U64, { type: 'u64' }),
      });

    const pending = contract.submit(signedXdr);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;

    expect(sentTx().toXDR()).toBe(signedXdr);
    expect(rpc.getTransaction).toHaveBeenCalledTimes(2);
    expect(rpc.getTransaction).toHaveBeenCalledWith('h3');
    expect(result).toEqual({ hash: 'h3', status: 'SUCCESS', result: MAX_U64 });
  });
});

// ---------------------------------------------------------------------------
// EscrowContract
// ---------------------------------------------------------------------------

describe('EscrowContract', () => {
  const newContract = (network?: 'testnet' | 'mainnet') =>
    new EscrowContract({ contractId: ESCROW_CONTRACT_ID, rpcUrl: RPC_URL, network });

  beforeEach(() => {
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess());
    rpc.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'escrow-hash' });
  });

  it('defaults to the testnet RPC endpoint and passphrase', async () => {
    const contract = new EscrowContract({ contractId: ESCROW_CONTRACT_ID });
    expect(rpc.urls).toEqual(['https://soroban-testnet.stellar.org']);

    await contract.release({ escrowId: 'esc_1', signer: CUSTOMER }, customerKp);

    expect(sentTx().networkPassphrase).toBe(Networks.TESTNET);
  });

  it('uses an injected server and the mainnet passphrase', async () => {
    const server = {
      getAccount: vi.fn(async (id: string) => new Account(id, '7')),
      simulateTransaction: vi.fn(async () => simulationSuccess()),
      sendTransaction: vi.fn(async () => ({ status: 'PENDING', hash: 'injected' })),
    };
    const contract = new EscrowContract({ contractId: ESCROW_CONTRACT_ID, network: 'mainnet', server: server as never });

    const result = await contract.dispute({ escrowId: 'esc_1', signer: CUSTOMER }, customerKp);

    expect(rpc.urls).toEqual([]);
    expect(server.sendTransaction).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ hash: 'injected', status: 'PENDING' });
    const sent = server.sendTransaction.mock.calls[0] as unknown as [Transaction];
    expect(sent[0].networkPassphrase).toBe(Networks.PUBLIC);
  });

  it('create simulates, signs and submits create(depositor, beneficiary, arbiter, amount: i128, token, deadline: u64)', async () => {
    const result = await newContract().create(
      {
        depositor: CUSTOMER,
        beneficiary: MERCHANT,
        arbiter: ARBITER,
        amount: MAX_I128,
        token: TOKEN,
        deadline: 1_700_000_000,
      },
      customerKp,
    );

    expect(rpc.getAccount).toHaveBeenCalledWith(CUSTOMER);
    expect(rpc.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(SorobanRpc.assembleTransaction).toHaveBeenCalledWith(simulatedTx(), simulationSuccess());
    expect(rpc.sendTransaction).toHaveBeenCalledTimes(1);

    const tx = sentTx();
    expect(tx.source).toBe(CUSTOMER);
    expect(tx.signatures).toHaveLength(1);
    expect(decodeInvocation(tx)).toEqual({
      contractId: ESCROW_CONTRACT_ID,
      method: 'create',
      args: [
        address(CUSTOMER),
        address(MERCHANT),
        address(ARBITER),
        i128(MAX_I128),
        address(TOKEN),
        u64(1_700_000_000n),
      ],
    });
    expect(result).toEqual({ hash: 'escrow-hash', status: 'PENDING' });
  });

  it('create defaults the deadline to 0 (u64)', async () => {
    await newContract().create(
      { depositor: CUSTOMER, beneficiary: MERCHANT, arbiter: ARBITER, amount: 1n, token: TOKEN },
      customerKp,
    );

    expect(decodeInvocation(sentTx()).args[5]).toEqual(u64(0n));
  });

  it.each(['release', 'refund', 'dispute'] as const)(
    '%s calls the contract function with (escrowId: string, signer)',
    async (method) => {
      await newContract()[method]({ escrowId: 'esc_123', signer: MERCHANT }, merchantKp);

      expect(rpc.getAccount).toHaveBeenCalledWith(MERCHANT);
      const tx = sentTx();
      expect(tx.source).toBe(MERCHANT);
      expect(tx.signatures).toHaveLength(1);
      expect(decodeInvocation(tx)).toEqual({
        contractId: ESCROW_CONTRACT_ID,
        method,
        args: [str('esc_123'), address(MERCHANT)],
      });
    },
  );

  describe('errors', () => {
    it.each([
      [1, 'Escrow not found'],
      [2, 'Escrow already settled'],
      [3, 'Unauthorized signer'],
      [4, 'Invalid escrow state'],
      [5, 'Escrow deadline not reached'],
    ])('maps simulation error code %i to "%s"', async (code, message) => {
      rpc.simulateTransaction.mockResolvedValue(simulationError(`HostError: Error(Contract, #${code})`));

      const err = await contractError(
        newContract().release({ escrowId: 'esc_1', signer: CUSTOMER }, customerKp),
      );

      // FacilPayContractError takes (message, code); checking both fields
      // catches the arguments being passed the other way round.
      expect(err.code).toBe(code);
      expect(err.message).toBe(message);
      expect(rpc.sendTransaction).not.toHaveBeenCalled();
    });

    it('keeps the raw message and code -1 when the simulation error has no contract code', async () => {
      rpc.simulateTransaction.mockResolvedValue(simulationError('host invocation failed'));

      const err = await contractError(
        newContract().refund({ escrowId: 'esc_1', signer: CUSTOMER }, customerKp),
      );

      expect(err.code).toBe(-1);
      expect(err.message).toBe('host invocation failed');
    });

    it('maps a submission error to code -1 with a readable message', async () => {
      rpc.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: 'bad' });

      const err = await contractError(
        newContract().create(
          { depositor: CUSTOMER, beneficiary: MERCHANT, arbiter: ARBITER, amount: 1n, token: TOKEN },
          customerKp,
        ),
      );

      expect(err.code).toBe(-1);
      expect(err.message).toBe('Transaction submission failed');
    });
  });
});

// ---------------------------------------------------------------------------
// RefundContract
// ---------------------------------------------------------------------------

const REFUND_REASONS = [
  ['CustomerRequest', RefundReasonCode.CustomerRequest, 0],
  ['DuplicatePayment', RefundReasonCode.DuplicatePayment, 1],
  ['Fraudulent', RefundReasonCode.Fraudulent, 2],
  ['ServiceNotRendered', RefundReasonCode.ServiceNotRendered, 3],
  ['Other', RefundReasonCode.Other, 4],
] as const;

function refundScVal(reason: number, amount: bigint): xdr.ScVal {
  return nativeToScVal(
    {
      id: MAX_U64,
      payment_id: LARGE_U64,
      customer: CUSTOMER,
      merchant: MERCHANT,
      token: TOKEN,
      amount,
      reason,
      status: 'Requested',
      created_at: LARGE_U64,
    },
    {
      type: {
        id: ['symbol', 'u64'],
        payment_id: ['symbol', 'u64'],
        customer: ['symbol', 'address'],
        merchant: ['symbol', 'address'],
        token: ['symbol', 'address'],
        amount: ['symbol', 'i128'],
        reason: ['symbol', 'u32'],
        status: ['symbol', 'symbol'],
        created_at: ['symbol', 'u64'],
      },
    },
  );
}

describe('RefundContract', () => {
  const newContract = (network: 'testnet' | 'mainnet' = 'testnet') =>
    new RefundContract({ contractId: REFUND_CONTRACT_ID, network, rpcUrl: RPC_URL });

  it('creates its RPC server from rpcUrl and derives the network passphrase', () => {
    expect(newContract('mainnet').networkPassphrase).toBe(Networks.PUBLIC);
    expect(newContract('testnet').networkPassphrase).toBe(Networks.TESTNET);
    expect(rpc.urls).toEqual([RPC_URL, RPC_URL]);
  });

  it('RefundReasonCode has exactly the on-chain reason codes', () => {
    const numeric = Object.entries(RefundReasonCode).filter(([, value]) => typeof value === 'number');
    expect(Object.fromEntries(numeric)).toEqual(
      Object.fromEntries(REFUND_REASONS.map(([name, , code]) => [name, code])),
    );
  });

  it.each(REFUND_REASONS)(
    'request encodes reason %s as u32 %i in (paymentId: u64, customer, amount: i128, reason: u32)',
    async (_name, reason, code) => {
      const tx = await newContract().request({
        paymentId: MAX_U64,
        customer: CUSTOMER,
        amount: MAX_I128,
        reason,
      });

      expect(rpc.getAccount).toHaveBeenCalledWith(CUSTOMER);
      expect(tx.source).toBe(CUSTOMER);
      expect(decodeInvocation(tx)).toEqual({
        contractId: REFUND_CONTRACT_ID,
        method: 'request',
        args: [u64(MAX_U64), address(CUSTOMER), i128(MAX_I128), u32(code)],
      });
    },
  );

  it.each(['approve', 'reject'] as const)(
    '%s calls the contract function with (refundId: u64, merchant)',
    async (method) => {
      const tx = await newContract()[method]({ refundId: LARGE_U64, merchant: MERCHANT });

      expect(rpc.getAccount).toHaveBeenCalledWith(MERCHANT);
      expect(tx.source).toBe(MERCHANT);
      expect(decodeInvocation(tx)).toEqual({
        contractId: REFUND_CONTRACT_ID,
        method,
        args: [u64(LARGE_U64), address(MERCHANT)],
      });
    },
  );

  it.each(REFUND_REASONS)(
    'get decodes reason %s and keeps i128/u64 fields exact',
    async (_name, reason, code) => {
      rpc.simulateTransaction.mockResolvedValue(simulationSuccess(refundScVal(code, NEGATIVE_I128)));

      const refund = await newContract().get(MAX_U64, MERCHANT);

      expect(simulatedTx().source).toBe(MERCHANT);
      expect(decodeInvocation(simulatedTx())).toEqual({
        contractId: REFUND_CONTRACT_ID,
        method: 'get',
        args: [u64(MAX_U64)],
      });
      expect(refund).toEqual({
        id: MAX_U64,
        paymentId: LARGE_U64,
        customer: CUSTOMER,
        merchant: MERCHANT,
        token: TOKEN,
        amount: NEGATIVE_I128,
        reason,
        status: 'Requested',
        createdAt: LARGE_U64,
      });
    },
  );

  describe('errors', () => {
    it('maps a simulation error to a FacilPayContractError with the contract code', async () => {
      const raw = 'HostError: Error(Contract, #9)';
      rpc.simulateTransaction.mockResolvedValue(simulationError(raw));

      const err = await contractError(newContract().get(1n, MERCHANT));

      expect(err.code).toBe(9);
      expect(err.name).toBe('RefundNotAllowed');
      expect(err.message).toBe(raw);
    });

    it('maps a submission error to a FacilPayContractError', async () => {
      const contract = newContract();
      const tx = await contract.approve({ refundId: 1n, merchant: MERCHANT });
      tx.sign(merchantKp);
      rpc.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: 'h', errorResult: 'Error(Contract, #1)' });

      const err = await contractError(contract.submit(tx.toXDR()));

      expect(err.code).toBe(1);
      expect(err.name).toBe('Unauthorized');
      expect(err.message).toBe(JSON.stringify('Error(Contract, #1)'));
    });

    it('maps a failed transaction to a FacilPayContractError', async () => {
      const contract = newContract();
      const tx = await contract.reject({ refundId: 1n, merchant: MERCHANT });
      tx.sign(merchantKp);
      rpc.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'h' });
      rpc.getTransaction.mockResolvedValue({
        status: SorobanRpc.Api.GetTransactionStatus.FAILED,
        resultXdr: 'Error(Contract, #8)',
      });

      const err = await contractError(contract.submit(tx.toXDR()));

      expect(err.code).toBe(8);
      expect(err.name).toBe('InvalidStatus');
    });
  });

  it('submit returns the hash and decoded return value on success', async () => {
    const contract = newContract();
    const tx = await contract.approve({ refundId: 1n, merchant: MERCHANT });
    tx.sign(merchantKp);
    rpc.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'refund-hash' });
    rpc.getTransaction.mockResolvedValue({
      status: SorobanRpc.Api.GetTransactionStatus.SUCCESS,
      returnValue: nativeToScVal(NEGATIVE_I128, { type: 'i128' }),
    });

    await expect(contract.submit(tx.toXDR())).resolves.toEqual({
      hash: 'refund-hash',
      status: 'SUCCESS',
      result: NEGATIVE_I128,
    });
    expect(sentTx().toXDR()).toBe(tx.toXDR());
  });
});
