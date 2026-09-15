export type DeliveryOutcome = "delivered" | "duplicate";

export class IdempotencyStore {
  private readonly successful = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(
    private readonly ttlSeconds: number,
    private readonly maxEntries: number,
  ) {}

  private prune(nowSeconds: number): void {
    for (const [key, deliveredAt] of this.successful) {
      if (nowSeconds - deliveredAt >= this.ttlSeconds) this.successful.delete(key);
    }
  }

  private enforceCapacity(): void {
    while (this.successful.size > this.maxEntries) {
      const oldest = this.successful.keys().next().value as string | undefined;
      if (!oldest) return;
      this.successful.delete(oldest);
    }
  }

  async deliver(key: string, nowSeconds: number, task: () => Promise<void>): Promise<DeliveryOutcome> {
    this.prune(nowSeconds);
    if (this.successful.has(key)) return "duplicate";

    const existing = this.inFlight.get(key);
    if (existing) {
      await existing;
      return "duplicate";
    }

    const pending = task();
    this.inFlight.set(key, pending);
    try {
      await pending;
      this.successful.set(key, nowSeconds);
      this.enforceCapacity();
      return "delivered";
    } finally {
      this.inFlight.delete(key);
    }
  }
}
