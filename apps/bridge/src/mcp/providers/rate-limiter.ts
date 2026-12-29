export type HostThrottleKey = "eastmoney" | "sina" | "tencent" | "okx" | "binance";

export const DEFAULT_HOST_INTERVAL_MS: Readonly<Record<HostThrottleKey, number>> = {
  eastmoney: 1_000,
  sina: 500,
  tencent: 200,
  okx: 150,
  binance: 150,
};

const HOST_INTERVAL_ENV_KEYS: Partial<Record<HostThrottleKey, string>> = {
  eastmoney: "ANCHOR_EASTMONEY_MIN_INTERVAL_MS",
  sina: "ANCHOR_SINA_MIN_INTERVAL_MS",
};

interface HostQueueState {
  tail: Promise<void>;
  lastGrantedAtMs: number;
}

export interface PerHostRateLimiterOptions {
  intervalsMs?: Partial<Record<HostThrottleKey, number>> | undefined;
  now?: (() => number) | undefined;
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error && reason.name === "AbortError") {
    return reason;
  }
  return new DOMException("The operation was aborted.", "AbortError");
}

function parseEnvIntervalMs(envName: string): number | undefined {
  const raw = process.env[envName];
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return undefined;
  }
  return Math.floor(parsed);
}

export function resolveHostIntervalMs(
  hostKey: HostThrottleKey,
  overrides?: Partial<Record<HostThrottleKey, number>>,
): number {
  const explicit = overrides?.[hostKey];
  if (explicit !== undefined && Number.isFinite(explicit) && explicit >= 0) {
    return explicit;
  }
  const envName = HOST_INTERVAL_ENV_KEYS[hostKey];
  if (envName !== undefined) {
    const envMs = parseEnvIntervalMs(envName);
    if (envMs !== undefined) {
      return envMs;
    }
  }
  return DEFAULT_HOST_INTERVAL_MS[hostKey];
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal.reason));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class PerHostRateLimiter {
  private readonly states = new Map<HostThrottleKey, HostQueueState>();
  private readonly intervalsMs: Partial<Record<HostThrottleKey, number>> | undefined;
  private readonly now: () => number;

  constructor(options?: PerHostRateLimiterOptions) {
    this.intervalsMs = options?.intervalsMs;
    this.now = options?.now ?? Date.now;
  }

  async acquire(
    hostKey: HostThrottleKey,
    signal?: AbortSignal,
    overrideIntervalMs?: number,
  ): Promise<void> {
    if (signal?.aborted) {
      throw createAbortError(signal.reason);
    }

    const intervalMs =
      overrideIntervalMs !== undefined &&
      Number.isFinite(overrideIntervalMs) &&
      overrideIntervalMs >= 0
        ? overrideIntervalMs
        : resolveHostIntervalMs(hostKey, this.intervalsMs);

    let state = this.states.get(hostKey);
    if (!state) {
      state = { tail: Promise.resolve(), lastGrantedAtMs: Number.NEGATIVE_INFINITY };
      this.states.set(hostKey, state);
    }
    const queueState = state;

    const runSlot = async (): Promise<void> => {
      if (signal?.aborted) {
        throw createAbortError(signal.reason);
      }
      if (intervalMs > 0 && Number.isFinite(queueState.lastGrantedAtMs)) {
        const waitMs = Math.max(0, queueState.lastGrantedAtMs + intervalMs - this.now());
        if (waitMs > 0) {
          await sleepWithAbort(waitMs, signal);
        }
      }
      if (signal?.aborted) {
        throw createAbortError(signal.reason);
      }
      queueState.lastGrantedAtMs = this.now();
    };

    const slotPromise = queueState.tail.then(runSlot);
    queueState.tail = slotPromise.catch(() => {});

    if (!signal) {
      return slotPromise;
    }

    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        reject(createAbortError(signal.reason));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      slotPromise.then(
        () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  reset(): void {
    this.states.clear();
  }
}

export const defaultRateLimiter = new PerHostRateLimiter();

export function acquireHostSlot(
  hostKey: HostThrottleKey,
  signal?: AbortSignal,
  overrideIntervalMs?: number,
): Promise<void> {
  return defaultRateLimiter.acquire(hostKey, signal, overrideIntervalMs);
}

export function resetRateLimiters(): void {
  defaultRateLimiter.reset();
}
