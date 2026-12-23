import { describe, expect, it, vi } from 'vitest';
import { Stellar } from './stellar';

function makeHttp(pages: Record<number, any[]>) {
  return {
    get: vi.fn(async (_path: string, opts?: any) => {
      const page = opts?.params?.page ?? 1;
      return pages[page] ?? [];
    }),
  } as any;
}

describe('stellar.transactions auto-pagination', () => {
  it('await returns the first page array (backward compatible)', async () => {
    const http = makeHttp({ 1: [{ id: 't1' }, { id: 't2' }] });
    const stellar = new Stellar(http);
    const res = await stellar.transactions({ status: 'pending' });
    expect(res).toEqual([{ id: 't1' }, { id: 't2' }]);
  });

  it('iterates across all pages with for await and stops at a short last page', async () => {
    const http = makeHttp({
      1: [{ id: 't1' }, { id: 't2' }],
      2: [{ id: 't3' }],
    });
    const stellar = new Stellar(http);
    const items: any[] = [];
    for await (const tx of stellar.transactions({ limit: 2, status: 'ok' })) {
      items.push(tx);
    }
    expect(items.map((t) => t.id)).toEqual(['t1', 't2', 't3']);
    // filters/limit/page applied to every page
    expect(http.get).toHaveBeenCalledTimes(2);
    expect(http.get.mock.calls[0][1].params).toEqual(expect.objectContaining({ page: 1, limit: 2, status: 'ok' }));
    expect(http.get.mock.calls[1][1].params).toEqual(expect.objectContaining({ page: 2, limit: 2, status: 'ok' }));
  });

  it('handles an empty result', async () => {
    const http = makeHttp({ 1: [] });
    const stellar = new Stellar(http);
    const items: any[] = [];
    for await (const tx of stellar.transactions({ limit: 2 })) items.push(tx);
    expect(items).toEqual([]);
    expect(http.get).toHaveBeenCalledTimes(1);
  });

  it('handles an exact multiple of limit then an empty/short final page', async () => {
    const http = makeHttp({
      1: [{ id: 't1' }, { id: 't2' }],
      2: [{ id: 't3' }, { id: 't4' }],
      3: [],
    });
    const stellar = new Stellar(http);
    const items: any[] = [];
    for await (const tx of stellar.transactions({ limit: 2 })) items.push(tx);
    expect(items.map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4']);
    expect(http.get).toHaveBeenCalledTimes(3);
  });

  it('passes testMode and signal on every page', async () => {
    const http = makeHttp({ 1: [{ id: 't1' }], 2: [] });
    const stellar = new Stellar(http);
    const signal = new AbortController().signal;
    for await (const _ of stellar.transactions({ limit: 1 }, { testMode: true, signal })) {
      // consume
    }
    expect(http.get.mock.calls[0][1].headers['x-test-mode']).toBe('true');
    expect(http.get.mock.calls[0][1].signal).toBe(signal);
  });
});
