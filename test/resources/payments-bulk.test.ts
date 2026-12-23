import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Payments } from '../../src/resources/payments';

function makePayment(index: number) {
  return { amount: 10 + index, currency: 'USD' };
}

describe('Payments.createBulk', () => {
  let post: ReturnType<typeof vi.fn>;
  let payments: Payments;

  beforeEach(() => {
    post = vi.fn();
    payments = new Payments({ post } as any);
  });

  it('returns empty result without a request for empty input', async () => {
    const result = await payments.createBulk([]);
    expect(result).toEqual({ successes: [], failures: [] });
    expect(post).not.toHaveBeenCalled();
  });

  it('splits exact multiples and merges results with original indexes', async () => {
    post
      .mockResolvedValueOnce({
        successes: [{ index: 0, success: true, payment: { id: 'p1' } }],
        failures: [],
      })
      .mockResolvedValueOnce({
        successes: [{ index: 0, success: true, payment: { id: 'p2' } }],
        failures: [],
      });

    const result = await payments.createBulk([makePayment(0), makePayment(1)], { batchSize: 1 });

    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][1]).toEqual({ payments: [makePayment(0)] });
    expect(post.mock.calls[1][1]).toEqual({ payments: [makePayment(1)] });
    expect(result.successes.map((s) => s.index)).toEqual([0, 1]);
    expect(result.successes[0].payment).toEqual({ id: 'p1' });
    expect(result.successes[1].payment).toEqual({ id: 'p2' });
  });

  it('handles a remainder batch and derives idempotency keys', async () => {
    post
      .mockResolvedValueOnce({ successes: [{ index: 0, success: true, payment: { id: 'p1' } }, { index: 1, success: true, payment: { id: 'p2' } }], failures: [] })
      .mockResolvedValueOnce({ successes: [{ index: 0, success: true, payment: { id: 'p3' } }], failures: [] });

    const result = await payments.createBulk([makePayment(0), makePayment(1), makePayment(2)], {
      batchSize: 2,
      idempotencyKey: 'bulk-key',
    } as any);

    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][2].idempotencyKey).toBe('bulk-key-0');
    expect(post.mock.calls[1][2].idempotencyKey).toBe('bulk-key-1');
    expect(result.successes.map((s) => s.index)).toEqual([0, 1, 2]);
  });

  it('keeps completed batch results when a later batch fails', async () => {
    post
      .mockResolvedValueOnce({ successes: [{ index: 0, success: true, payment: { id: 'p1' } }], failures: [] })
      .mockRejectedValueOnce(new Error('network down'));

    const result = await payments.createBulk([makePayment(0), makePayment(1), makePayment(2)], { batchSize: 1 });

    expect(post).toHaveBeenCalledTimes(2);
    expect(result.successes).toEqual([{ index: 0, success: true, payment: { id: 'p1' } }]);
    expect(result.failures).toEqual([
      { index: 1, success: false, error: 'network down' },
    ]);
  });
});
