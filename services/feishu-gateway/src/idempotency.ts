import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type DeliveryOutcome = "delivered" | "duplicate";

export interface IdempotencyStore {
  deliver(
    key: string,
    nowSeconds: number,
    task: () => Promise<void>,
    ttlSeconds?: number,
  ): Promise<DeliveryOutcome>;
  close?(): void;
}

abstract class CoordinatedIdempotencyStore implements IdempotencyStore {
  private readonly inFlight = new Map<string, Promise<void>>();

  protected constructor(protected readonly ttlSeconds: number) {}

  protected abstract prune(nowSeconds: number): void;
  protected abstract wasDelivered(key: string, nowSeconds: number): boolean;
  protected abstract recordSuccess(key: string, nowSeconds: number, ttlSeconds: number): void;

  async deliver(
    key: string,
    nowSeconds: number,
    task: () => Promise<void>,
    ttlSeconds = this.ttlSeconds,
  ): Promise<DeliveryOutcome> {
    this.prune(nowSeconds);
    if (this.wasDelivered(key, nowSeconds)) return "duplicate";

    const existing = this.inFlight.get(key);
    if (existing) {
      await existing;
      return "duplicate";
    }

    const pending = task();
    this.inFlight.set(key, pending);
    try {
      await pending;
      this.recordSuccess(key, nowSeconds, ttlSeconds);
      return "delivered";
    } finally {
      this.inFlight.delete(key);
    }
  }
}

export class MemoryIdempotencyStore extends CoordinatedIdempotencyStore {
  private readonly successful = new Map<string, number>();

  constructor(
    ttlSeconds: number,
    private readonly maxEntries: number,
  ) {
    super(ttlSeconds);
  }

  protected prune(nowSeconds: number): void {
    for (const [key, expiresAt] of this.successful) {
      if (expiresAt <= nowSeconds) this.successful.delete(key);
    }
  }

  protected wasDelivered(key: string): boolean {
    return this.successful.has(key);
  }

  protected recordSuccess(key: string, nowSeconds: number, ttlSeconds: number): void {
    this.successful.set(key, nowSeconds + ttlSeconds);
    while (this.successful.size > this.maxEntries) {
      const oldest = this.successful.keys().next().value as string | undefined;
      if (!oldest) return;
      this.successful.delete(oldest);
    }
  }
}

export class SqliteIdempotencyStore extends CoordinatedIdempotencyStore {
  private readonly database: DatabaseSync;

  constructor(
    dataDir: string,
    ttlSeconds: number,
    private readonly maxEntries: number,
  ) {
    super(ttlSeconds);
    const absoluteDataDir = resolve(dataDir);
    mkdirSync(absoluteDataDir, { recursive: true, mode: 0o700 });
    this.database = new DatabaseSync(resolve(absoluteDataDir, "reminder.db"));
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA synchronous = NORMAL");
    this.database.exec("PRAGMA busy_timeout = 5000");
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS alert_idempotency (
        key TEXT PRIMARY KEY,
        delivered_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_alert_idempotency_expires_at
        ON alert_idempotency (expires_at);
    `);
  }

  protected prune(nowSeconds: number): void {
    this.database.prepare("DELETE FROM alert_idempotency WHERE expires_at <= ?").run(nowSeconds);
  }

  protected wasDelivered(key: string, nowSeconds: number): boolean {
    return this.database
      .prepare("SELECT 1 AS found FROM alert_idempotency WHERE key = ? AND expires_at > ? LIMIT 1")
      .get(key, nowSeconds) !== undefined;
  }

  protected recordSuccess(key: string, nowSeconds: number, ttlSeconds: number): void {
    this.database.prepare(`
      INSERT INTO alert_idempotency (key, delivered_at, expires_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        delivered_at = excluded.delivered_at,
        expires_at = excluded.expires_at
    `).run(key, nowSeconds, nowSeconds + ttlSeconds);

    const row = this.database.prepare("SELECT COUNT(*) AS count FROM alert_idempotency").get() as { count: number };
    const overflow = row.count - this.maxEntries;
    if (overflow > 0) {
      this.database.prepare(`
        DELETE FROM alert_idempotency
        WHERE key IN (
          SELECT key FROM alert_idempotency
          ORDER BY delivered_at ASC, key ASC
          LIMIT ?
        )
      `).run(overflow);
    }
  }

  close(): void {
    this.database.close();
  }
}
