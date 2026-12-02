import type { SharedPlaybackState } from './types.js'

/**
 * Default initial room playback state (revision 0, stopped, no track).
 */
export const INITIAL_SHARED_STATE: SharedPlaybackState = {
  track: null,
  playing: false,
  startedAt: 0,
  pausedAtMs: 0,
  revision: 0,
}

/**
 * Computes the expected playback position (ms) from a SharedPlaybackState and current shared-clock time.
 */
export function computeExpectedPositionMs(state: SharedPlaybackState, nowMs: number): number {
  if (!state.track) return 0

  const raw = state.playing ? nowMs - state.startedAt : state.pausedAtMs
  const nonNegative = Number.isFinite(raw) ? Math.max(0, raw) : 0
  const duration = state.track.durationMs
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
    return Math.min(nonNegative, duration)
  }
  return nonNegative
}

export type SyncDecision =
  | {
      type: 'none'
      driftMs: number
      reason: 'within-threshold' | 'untrusted-clock' | 'cooldown'
    }
  | {
      type: 'seek'
      targetMs: number
      driftMs: number
    }
  | {
      type: 'ended'
      driftMs: number
    }

export interface DecideSyncActionParams {
  expectedMs: number
  actualMs: number
  driftThresholdMs: number
  clockTrustworthy: boolean
  cooldownElapsed: boolean
  durationMs?: number
  seekCompensationMs?: number
}

/**
 * Decides whether local playback should stay untouched, seek to catch up, or transition to ended.
 */
export function decideSyncAction(params: DecideSyncActionParams): SyncDecision {
  const {
    expectedMs,
    actualMs,
    driftThresholdMs,
    clockTrustworthy,
    cooldownElapsed,
    durationMs,
    seekCompensationMs = 0,
  } = params

  const driftMs = expectedMs - actualMs

  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
    if (expectedMs >= durationMs && actualMs >= durationMs - 250) {
      return { type: 'ended', driftMs }
    }
  }

  if (!clockTrustworthy) {
    return { type: 'none', driftMs, reason: 'untrusted-clock' }
  }

  if (Math.abs(driftMs) < driftThresholdMs) {
    return { type: 'none', driftMs, reason: 'within-threshold' }
  }

  if (!cooldownElapsed) {
    return { type: 'none', driftMs, reason: 'cooldown' }
  }

  const targetMs = Math.max(0, expectedMs + seekCompensationMs)
  const clampedTarget =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? Math.min(targetMs, durationMs)
      : targetMs

  return { type: 'seek', targetMs: clampedTarget, driftMs }
}

/**
 * Last-write-wins conflict resolution for SharedPlaybackState updates.
 * Uses `revision` first and lexicographic `updatedBy` as deterministic tie-breaker.
 */
export function shouldAcceptRemoteState(
  current: SharedPlaybackState,
  incoming: SharedPlaybackState,
): boolean {
  if (incoming.revision > current.revision) return true
  if (incoming.revision < current.revision) return false

  if (
    typeof incoming.updatedBy === 'string' &&
    typeof current.updatedBy === 'string' &&
    incoming.updatedBy !== current.updatedBy
  ) {
    return incoming.updatedBy > current.updatedBy
  }

  return false
}
