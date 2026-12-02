import type { Clock } from './types.js'

/**
 * Default maximum clock uncertainty (ms) considered reliable enough for media sync.
 * Matches XRift's `SERVER_CLOCK_ACCURACY_THRESHOLD.media` (300 ms).
 */
export const DEFAULT_MAX_CLOCK_UNCERTAINTY_MS = 300

/**
 * Creates a Clock backed by local `Date.now()` (suitable for single-device tests/demos).
 */
export function createSystemClock(): Clock {
  return {
    now: () => Date.now(),
    synced: true,
    uncertainty: 0,
  }
}

/**
 * Wraps a getter returning the current Clock snapshot so hosts (such as XRift React contexts
 * that replace the clock object reference on resync) can be read dynamically without recreating SyncSession.
 */
export function createDynamicClock(getClock: () => Clock): Clock {
  return {
    now: () => getClock().now(),
    get synced() {
      return getClock().synced
    },
    get uncertainty() {
      return getClock().uncertainty
    },
  }
}

/**
 * Returns whether `clock` is synchronized and within the allowed uncertainty threshold.
 */
export function isClockTrustworthy(
  clock: Clock,
  maxUncertaintyMs = DEFAULT_MAX_CLOCK_UNCERTAINTY_MS,
): boolean {
  if (clock.synced === false) return false
  if (typeof clock.uncertainty === 'number') {
    if (!Number.isFinite(clock.uncertainty) || clock.uncertainty > maxUncertaintyMs) {
      return false
    }
  }
  return true
}
