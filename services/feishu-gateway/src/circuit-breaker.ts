interface CircuitState {
  consecutiveFailures: number;
  openUntil: number;
  probeInFlight: boolean;
}

export class CircuitOpenError extends Error {
  readonly status = 502;

  constructor(public readonly retryAfterSeconds: number) {
    super("飞书路由暂时不可用");
  }
}

export class FeishuCircuitBreaker {
  private readonly states = new Map<string, CircuitState>();

  constructor(
    private readonly failureThreshold: number,
    private readonly cooldownSeconds: number,
  ) {}

  async execute<T>(routeKey: string, nowSeconds: number, task: () => Promise<T>): Promise<T> {
    if (this.failureThreshold === 0) return task();

    let state = this.states.get(routeKey);
    if (!state) {
      state = { consecutiveFailures: 0, openUntil: 0, probeInFlight: false };
      this.states.set(routeKey, state);
    }

    if (state.openUntil > nowSeconds) {
      throw new CircuitOpenError(Math.max(1, state.openUntil - nowSeconds));
    }
    if (state.probeInFlight) throw new CircuitOpenError(1);

    const isProbe = state.openUntil > 0;
    if (isProbe) state.probeInFlight = true;

    try {
      const result = await task();
      this.states.delete(routeKey);
      return result;
    } catch (error) {
      state.probeInFlight = false;
      state.consecutiveFailures += 1;
      if (isProbe || state.consecutiveFailures >= this.failureThreshold) {
        state.openUntil = nowSeconds + this.cooldownSeconds;
      } else {
        state.openUntil = 0;
      }
      this.states.set(routeKey, state);
      throw error;
    }
  }

  openRoutes(nowSeconds: number): number {
    let count = 0;
    for (const state of this.states.values()) {
      if (state.openUntil > nowSeconds || state.probeInFlight) count += 1;
    }
    return count;
  }
}
