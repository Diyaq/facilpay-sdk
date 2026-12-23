/**
 * Storage used by {@link createWebhookHandler} to drop duplicate deliveries.
 *
 * Implement it on top of your database or cache (for example a unique insert
 * in Postgres, or `SET key value NX EX ttl` in Redis) so that every instance of
 * your app shares the same view of which events were already handled.
 */
export interface WebhookEventStore {
  /**
   * Atomically claim an event ID. Resolve `true` when this call claimed it and
   * the event should be processed, or `false` when it was already claimed by an
   * earlier (or concurrent) delivery and must be skipped.
   */
  claim(eventId: string): Promise<boolean>;
  /**
   * Release a claim so a later retry of the same event is processed again.
   * Called when your handler throws.
   */
  release(eventId: string): Promise<void>;
}

export interface MemoryWebhookEventStoreOptions {
  /**
   * How long a claimed event ID is remembered, in seconds. Defaults to 24 hours,
   * which comfortably covers the API's retry window.
   */
  ttl?: number;
  /**
   * Clock in milliseconds. Defaults to `Date.now`. Exposed for deterministic tests.
   */
  now?: () => number;
}

const DEFAULT_MEMORY_STORE_TTL_SECONDS = 24 * 60 * 60;

/**
 * An in-memory {@link WebhookEventStore} whose claims expire after `ttl` seconds.
 *
 * **Single-process only.** Claims live in this process's memory: they are lost
 * on restart and are not shared between several instances, workers or
 * serverless invocations. Use a store backed by your database or cache in
 * production deployments with more than one process.
 */
export class MemoryWebhookEventStore implements WebhookEventStore {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly claims = new Map<string, number>();

  constructor(options: MemoryWebhookEventStoreOptions = {}) {
    const ttl = options.ttl ?? DEFAULT_MEMORY_STORE_TTL_SECONDS;
    if (!Number.isFinite(ttl) || ttl <= 0) {
      throw new RangeError('MemoryWebhookEventStore ttl must be a positive number of seconds.');
    }
    this.ttlMs = ttl * 1000;
    this.now = options.now ?? Date.now;
  }

  async claim(eventId: string): Promise<boolean> {
    const now = this.now();
    this.prune(now);
    if (this.claims.has(eventId)) {
      return false;
    }
    // Check and set happen in the same tick, so concurrent claims cannot both win.
    this.claims.set(eventId, now + this.ttlMs);
    return true;
  }

  async release(eventId: string): Promise<void> {
    this.claims.delete(eventId);
  }

  private prune(now: number): void {
    for (const [id, expiresAt] of this.claims) {
      if (expiresAt <= now) {
        this.claims.delete(id);
      }
    }
  }
}
