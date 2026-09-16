import { RequestError } from "./signature.js";

interface Bucket {
  tokens: number;
  updatedAt: number;
  lastSeenAt: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds?: number;
}

export interface SourceRateLimiter {
  take(source: string, nowSeconds: number): RateLimitResult;
  activeSources(nowSeconds: number): number;
}

export class RateLimitError extends RequestError {
  constructor(public readonly retryAfterSeconds: number) {
    super(429, "来源请求频率超过限制");
  }
}

export class TokenBucketRateLimiter implements SourceRateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly requestsPerMinute: number,
    private readonly maxSources: number,
  ) {}

  take(source: string, nowSeconds: number): RateLimitResult {
    if (this.requestsPerMinute === 0) return { allowed: true };
    this.prune(nowSeconds);

    let bucket = this.buckets.get(source);
    if (!bucket) {
      this.ensureCapacity();
      bucket = {
        tokens: this.requestsPerMinute,
        updatedAt: nowSeconds,
        lastSeenAt: nowSeconds,
      };
      this.buckets.set(source, bucket);
    }

    const refillPerSecond = this.requestsPerMinute / 60;
    const elapsed = Math.max(0, nowSeconds - bucket.updatedAt);
    bucket.tokens = Math.min(this.requestsPerMinute, bucket.tokens + elapsed * refillPerSecond);
    bucket.updatedAt = nowSeconds;
    bucket.lastSeenAt = nowSeconds;

    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { allowed: true };
    }
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((1 - bucket.tokens) / refillPerSecond)),
    };
  }

  activeSources(nowSeconds: number): number {
    if (this.requestsPerMinute === 0) return 0;
    this.prune(nowSeconds);
    return this.buckets.size;
  }

  private prune(nowSeconds: number): void {
    for (const [source, bucket] of this.buckets) {
      if (nowSeconds - bucket.lastSeenAt >= 60) this.buckets.delete(source);
    }
  }

  private ensureCapacity(): void {
    while (this.buckets.size >= this.maxSources) {
      let oldestSource: string | undefined;
      let oldestSeenAt = Number.POSITIVE_INFINITY;
      for (const [source, bucket] of this.buckets) {
        if (bucket.lastSeenAt < oldestSeenAt) {
          oldestSource = source;
          oldestSeenAt = bucket.lastSeenAt;
        }
      }
      if (oldestSource === undefined) return;
      this.buckets.delete(oldestSource);
    }
  }
}
