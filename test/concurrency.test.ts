import { describe, it, expect, vi } from 'vitest';
import { HttpClient } from '../src/core/http';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('maxConcurrency', () => {
  it('limits in-flight requests and drains the queue in FIFO order', async () => {
    let inFlight = 0;
    let maxSeen = 0;
    const gates: Array<ReturnType<typeof deferred<Response>>> = [];

    const fetchMock = vi.fn().mockImplementation(() => {
      inFlight += 1;
      maxSeen = Math.max(maxSeen, inFlight);
      const gate = deferred<Response>();
      gates.push(gate);
      return gate.promise.finally(() => {
        inFlight -= 1;
      });
    });

    const client = new HttpClient({
      baseUrl: 'https://api.facilpay.io',
      fetch: fetchMock as any,
      maxConcurrency: 2,
      maxRetries: 0,
    });

    const p1 = client.request({ method: 'GET', path: '/1' });
    const p2 = client.request({ method: 'GET', path: '/2' });
    const p3 = client.request({ method: 'GET', path: '/3' });
    const p4 = client.request({ method: 'GET', path: '/4' });

    await Promise.resolve();
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(maxSeen).toBe(2);

    gates[0]!.resolve(new Response(JSON.stringify({ ok: 1 }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await p1;
    await Promise.resolve();
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(maxSeen).toBe(2);

    gates[1]!.resolve(new Response(JSON.stringify({ ok: 2 }), { status: 200, headers: { 'content-type': 'application/json' } }));
    gates[2]!.resolve(new Response(JSON.stringify({ ok: 3 }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await p2;
    await p3;
    await Promise.resolve();
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(maxSeen).toBe(2);

    gates[3]!.resolve(new Response(JSON.stringify({ ok: 4 }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await p4;
  });

  it('removes an aborted queued request without sending it', async () => {
    const gates: Array<ReturnType<typeof deferred<Response>>> = [];
    const fetchMock = vi.fn().mockImplementation(() => {
      const gate = deferred<Response>();
      gates.push(gate);
      return gate.promise;
    });

    const client = new HttpClient({
      baseUrl: 'https://api.facilpay.io',
      fetch: fetchMock as any,
      maxConcurrency: 1,
      maxRetries: 0,
    });

    const p1 = client.request({ method: 'GET', path: '/1' });
    const controller = new AbortController();
    const p2 = client.request({ method: 'GET', path: '/2', signal: controller.signal });

    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    controller.abort();
    await expect(p2).rejects.toMatchObject({ name: 'AbortError' });

    gates[0]!.resolve(new Response(JSON.stringify({ ok: 1 }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await p1;
    await Promise.resolve();

    // Aborted queued request must not have been sent.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
