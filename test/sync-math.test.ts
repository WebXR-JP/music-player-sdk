import { describe, expect, it } from 'vitest'
import {
  computeExpectedPositionMs,
  decideSyncAction,
  INITIAL_SHARED_STATE,
  shouldAcceptRemoteState,
} from '../src/sync-math.js'
import type { SharedPlaybackState } from '../src/types.js'

describe('computeExpectedPositionMs', () => {
  it('returns 0 when track is null', () => {
    expect(computeExpectedPositionMs(INITIAL_SHARED_STATE, 10_000)).toBe(0)
  })

  it('returns pausedAtMs when paused', () => {
    const state: SharedPlaybackState = {
      track: { isrc: 'JPU902100001' },
      playing: false,
      startedAt: 1_000,
      pausedAtMs: 42_500,
      revision: 1,
    }
    expect(computeExpectedPositionMs(state, 99_000)).toBe(42_500)
  })

  it('computes elapsed position when playing and clamps negative/duration bounds', () => {
    const state: SharedPlaybackState = {
      track: { isrc: 'JPU902100001', durationMs: 180_000 },
      playing: true,
      startedAt: 10_000,
      pausedAtMs: 0,
      revision: 1,
    }

    expect(computeExpectedPositionMs(state, 9_500)).toBe(0)
    expect(computeExpectedPositionMs(state, 25_000)).toBe(15_000)
    expect(computeExpectedPositionMs(state, 500_000)).toBe(180_000)
  })
})

describe('decideSyncAction', () => {
  it('returns none when within threshold', () => {
    const decision = decideSyncAction({
      expectedMs: 10_200,
      actualMs: 10_000,
      driftThresholdMs: 500,
      clockTrustworthy: true,
      cooldownElapsed: true,
    })
    expect(decision).toEqual({
      type: 'none',
      driftMs: 200,
      reason: 'within-threshold',
    })
  })

  it('suppresses seeks when clock is untrustworthy', () => {
    const decision = decideSyncAction({
      expectedMs: 20_000,
      actualMs: 10_000,
      driftThresholdMs: 500,
      clockTrustworthy: false,
      cooldownElapsed: true,
    })
    expect(decision).toEqual({
      type: 'none',
      driftMs: 10_000,
      reason: 'untrusted-clock',
    })
  })

  it('suppresses seeks during cooldown', () => {
    const decision = decideSyncAction({
      expectedMs: 20_000,
      actualMs: 10_000,
      driftThresholdMs: 500,
      clockTrustworthy: true,
      cooldownElapsed: false,
    })
    expect(decision).toEqual({
      type: 'none',
      driftMs: 10_000,
      reason: 'cooldown',
    })
  })

  it('triggers seek with optional compensation clamped to duration', () => {
    const decision = decideSyncAction({
      expectedMs: 50_000,
      actualMs: 48_000,
      driftThresholdMs: 750,
      clockTrustworthy: true,
      cooldownElapsed: true,
      durationMs: 60_000,
      seekCompensationMs: 150,
    })
    expect(decision).toEqual({
      type: 'seek',
      targetMs: 50_150,
      driftMs: 2_000,
    })
  })

  it('detects track completion when expected and actual reach duration', () => {
    const decision = decideSyncAction({
      expectedMs: 180_000,
      actualMs: 179_850,
      driftThresholdMs: 750,
      clockTrustworthy: true,
      cooldownElapsed: true,
      durationMs: 180_000,
    })
    expect(decision).toEqual({
      type: 'ended',
      driftMs: 150,
    })
  })
})

describe('shouldAcceptRemoteState', () => {
  const base: SharedPlaybackState = {
    track: { isrc: 'JPU902100001' },
    playing: true,
    startedAt: 1000,
    pausedAtMs: 0,
    revision: 5,
    updatedBy: 'peer-a',
  }

  it('accepts strictly higher revisions and rejects lower revisions', () => {
    expect(shouldAcceptRemoteState(base, { ...base, revision: 6, updatedBy: 'peer-a' })).toBe(true)
    expect(shouldAcceptRemoteState(base, { ...base, revision: 4, updatedBy: 'peer-z' })).toBe(false)
  })

  it('ignores same-revision echoes and resolves equal-revision ties deterministically by updatedBy', () => {
    expect(shouldAcceptRemoteState(base, { ...base })).toBe(false)
    expect(shouldAcceptRemoteState(base, { ...base, updatedBy: 'peer-b' })).toBe(true)
    expect(shouldAcceptRemoteState(base, { ...base, updatedBy: 'peer-0' })).toBe(false)
  })
})
