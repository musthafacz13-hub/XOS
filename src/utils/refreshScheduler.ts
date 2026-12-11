export interface ThrottledRefreshOptions {
  cooldownMs?: number;
  now?: () => number;
  isOnline?: () => boolean;
  isVisible?: () => boolean;
  onRefresh: () => Promise<unknown> | unknown;
}

export const DEFAULT_REFRESH_COOLDOWN_MS = 15_000;

/**
 * Creates a throttled background refresh trigger for `online` and `visibilitychange` events.
 * Respects a cooldown window and prevents concurrent duplicate runs without blocking UI rendering.
 */
export function createThrottledRefreshTrigger(options: ThrottledRefreshOptions) {
  const cooldownMs = Math.max(0, options.cooldownMs ?? DEFAULT_REFRESH_COOLDOWN_MS);
  const now = options.now ?? (() => Date.now());
  const isOnline =
    options.isOnline ??
    (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  const isVisible =
    options.isVisible ??
    (() => (typeof document === 'undefined' ? true : document.visibilityState === 'visible'));

  let lastAttemptAt = -Infinity;
  let inFlight: Promise<boolean> | null = null;

  const trigger = async (reason: 'online' | 'visibility' | 'manual' = 'manual'): Promise<boolean> => {
    if (reason === 'visibility' && !isVisible()) {
      return false;
    }
    if (!isOnline()) {
      return false;
    }
    if (inFlight) {
      return inFlight;
    }
    const currentNow = now();
    if (reason !== 'manual' && currentNow - lastAttemptAt < cooldownMs) {
      return false;
    }

    lastAttemptAt = currentNow;
    const run = Promise.resolve()
      .then(() => options.onRefresh())
      .then(
        () => true,
        () => false
      )
      .finally(() => {
        if (inFlight === run) {
          inFlight = null;
        }
      });

    inFlight = run;
    return run;
  };

  return {
    trigger,
    reset() {
      lastAttemptAt = -Infinity;
    }
  };
}
