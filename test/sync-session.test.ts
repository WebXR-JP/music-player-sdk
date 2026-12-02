import { describe, expect, it, vi } from 'vitest'
import { SyncSession } from '../src/sync-session.js'
import { createMemoryTransport } from '../src/transport.js'
import type {
  Clock,
  MusicProvider,
  ProviderAvailability,
  ProviderId,
  SharedPlaybackState,
  TrackRef,
  Transport,
} from '../src/types.js'

class MockMusicProvider implements MusicProvider {
  readonly id: ProviderId
  available = true
  authorized = true
  resolvedIds = new Map<string, string>()
  positionMs = 0
  playing = false
  volume = 1
  playCalls: Array<{ id: string; positionMs: number }> = []
  pauseCalls = 0
  resumeCalls = 0
  seekCalls: number[] = []
  disposeCalls = 0
  playError: Error | null = null
  resolveDelayMs = 0

  constructor(id: ProviderId) {
    this.id = id
  }

  async authorize(): Promise<void> {}

  async isAvailable(): Promise<ProviderAvailability> {
    return {
      available: this.available,
      authorized: this.authorized,
      emeSupported: this.available,
      playbackMode: this.available ? 'full' : 'none',
      ...(this.available ? {} : { reason: `${this.id} unavailable` }),
    }
  }

  async resolve(track: TrackRef): Promise<string | null> {
    if (this.resolveDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.resolveDelayMs))
    }
    const key = track.isrc ?? track.sourceUrl ?? ''
    return this.resolvedIds.get(key) ?? null
  }

  async play(providerTrackId: string, positionMs: number): Promise<void> {
    if (this.playError) throw this.playError
    this.playCalls.push({ id: providerTrackId, positionMs })
    this.playing = true
    this.positionMs = positionMs
  }

  async pause(): Promise<void> {
    this.pauseCalls += 1
    this.playing = false
  }

  async resume(): Promise<void> {
    this.resumeCalls += 1
    this.playing = true
  }

  async seek(positionMs: number): Promise<void> {
    this.seekCalls.push(positionMs)
    this.positionMs = positionMs
  }

  async getPositionMs(): Promise<number> {
    return this.positionMs
  }

  async setVolume(volume: number): Promise<void> {
    this.volume = volume
  }

  async dispose(): Promise<void> {
    this.disposeCalls += 1
  }
}

function createSharedBus(): { createEndpoint: () => Transport } {
  const endpoints = new Set<(state: SharedPlaybackState) => void>()
  let latest: SharedPlaybackState | null = null

  return {
    createEndpoint() {
      const listeners = new Set<(state: SharedPlaybackState) => void>()
      const dispatch = (state: SharedPlaybackState) => {
        for (const l of listeners) l(state)
      }
      endpoints.add(dispatch)

      return {
        send(state) {
          latest = state
          for (const ep of endpoints) {
            if (ep !== dispatch) ep(state)
          }
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        getInitialState() {
          return latest
        },
      }
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('SyncSession', () => {
  it('synchronizes two peers across Spotify and Apple Music providers', async () => {
    let now = 10_000
    const clock: Clock = { now: () => now, synced: true, uncertainty: 20 }
    const bus = createSharedBus()

    const spotify = new MockMusicProvider('spotify')
    spotify.resolvedIds.set('JPU902100001', 'sp-track-1')

    const appleMusic = new MockMusicProvider('apple-music')
    appleMusic.resolvedIds.set('JPU902100001', 'am-song-9')

    const sessionA = new SyncSession({
      provider: spotify,
      transport: bus.createEndpoint(),
      clock,
      clientId: 'peer-a',
      driftCheckIntervalMs: 0,
      initialVolume: 0.65,
    })

    const sessionB = new SyncSession({
      provider: appleMusic,
      transport: bus.createEndpoint(),
      clock,
      clientId: 'peer-b',
      driftCheckIntervalMs: 0,
      initialVolume: 0.3,
    })

    await sessionA.play({ isrc: 'JPU902100001', title: 'Test Song' })
    await flush()

    expect(spotify.playCalls).toEqual([{ id: 'sp-track-1', positionMs: 0 }])
    expect(appleMusic.playCalls).toEqual([{ id: 'am-song-9', positionMs: 0 }])
    expect(spotify.volume).toBe(0.65)
    expect(appleMusic.volume).toBe(0.3)

    // Advance shared clock by 12s and pause on peer A
    now = 22_000
    await sessionA.pause()
    await flush()

    expect(spotify.pauseCalls).toBe(1)
    expect(appleMusic.pauseCalls).toBe(1)
    expect(sessionB.getSnapshot().state.pausedAtMs).toBe(12_000)

    // Resume on peer B
    now = 25_000
    await sessionB.resume()
    await flush()

    expect(spotify.resumeCalls).toBe(1)
    expect(appleMusic.resumeCalls).toBe(1)
    expect(sessionA.getSnapshot().status).toBe('playing')

    // Seek while playing updates existing loaded track without reloading
    await sessionA.seek(45_000)
    await flush()
    expect(spotify.playCalls).toHaveLength(1)
    expect(appleMusic.playCalls).toHaveLength(1)
    expect(appleMusic.seekCalls).toContain(45_000)

    // Explicit play() on the same track starts fresh playback
    await sessionA.play({ isrc: 'JPU902100001', title: 'Test Song' }, 0)
    await flush()
    expect(spotify.playCalls).toHaveLength(2)
    expect(spotify.playCalls[1]).toEqual({ id: 'sp-track-1', positionMs: 0 })

    await sessionA.dispose()
    await sessionB.dispose()
  })

  it('catches up late joiners using getInitialState()', async () => {
    let now = 50_000
    const clock: Clock = { now: () => now, synced: true, uncertainty: 10 }
    const transport = createMemoryTransport({
      track: { isrc: 'JPU902100001', durationMs: 200_000 },
      playing: true,
      startedAt: 20_000,
      pausedAtMs: 0,
      revision: 4,
      updatedBy: 'host',
    })

    const provider = new MockMusicProvider('spotify')
    provider.resolvedIds.set('JPU902100001', 'sp-late')

    const session = new SyncSession({
      provider,
      transport,
      clock,
      driftCheckIntervalMs: 0,
    })

    await flush()
    expect(provider.playCalls).toEqual([{ id: 'sp-late', positionMs: 30_000 }])
    expect(session.getSnapshot().status).toBe('playing')

    await session.dispose()
  })

  it('corrects drift with cooldown and clock-trustworthiness guards', async () => {
    let now = 10_000
    let synced = true
    let uncertainty = 50
    const clock: Clock = {
      now: () => now,
      get synced() {
        return synced
      },
      get uncertainty() {
        return uncertainty
      },
    }

    const provider = new MockMusicProvider('spotify')
    provider.resolvedIds.set('JPU902100001', 'sp-1')

    const session = new SyncSession({
      provider,
      transport: createMemoryTransport(),
      clock,
      driftCheckIntervalMs: 0,
      driftThresholdMs: 750,
      seekCooldownMs: 4000,
    })

    const driftEvents: string[] = []
    session.onDrift((d) => driftEvents.push(`${d.action}:${d.reason ?? 'ok'}`))

    await session.play({ isrc: 'JPU902100001' })

    // Drift 200ms -> within threshold
    now = 11_000
    provider.positionMs = 800
    await session.checkDriftNow()
    expect(provider.seekCalls).toHaveLength(0)

    // Drift 1500ms, untrusted clock -> suppressed
    synced = false
    now = 15_000
    provider.positionMs = 3_500
    await session.checkDriftNow()
    expect(provider.seekCalls).toHaveLength(0)

    // Clock trustworthy, cooldown already elapsed since initial play (now=15000 >= 10000 + 4000) -> seek
    synced = true
    uncertainty = 100
    const measurement = await session.checkDriftNow()
    expect(measurement?.action).toBe('seek')
    expect(provider.seekCalls).toEqual([5_000])

    // Immediate next check -> cooldown suppresses second seek
    now = 16_000
    provider.positionMs = 4_000
    await session.checkDriftNow()
    expect(provider.seekCalls).toHaveLength(1)

    expect(driftEvents).toEqual([
      'none:within-threshold',
      'none:untrusted-clock',
      'seek:ok',
      'none:cooldown',
    ])

    await session.dispose()
  })

  it('falls back to NullProvider on unavailable/unresolvable/error and recovers on setProvider()', async () => {
    let now = 1_000
    const clock: Clock = { now: () => now, synced: true, uncertainty: 0 }
    const primary = new MockMusicProvider('spotify')
    primary.available = false

    const session = new SyncSession({
      provider: primary,
      transport: createMemoryTransport(),
      clock,
      driftCheckIntervalMs: 0,
      initialVolume: 0.55,
    })

    await session.play({ isrc: 'JPU902100001', title: 'Fallback Song' })
    expect(session.getSnapshot().status).toBe('fallback')
    expect(session.getSnapshot().activeProviderId).toBe('null')
    expect(session.getSnapshot().fallbackReason).toBe('provider-unavailable')

    // Track advances virtually on NullProvider
    now = 6_000
    expect(session.getSnapshot().positionMs).toBe(5_000)

    // Host logs in and swaps in an available provider
    const loggedIn = new MockMusicProvider('spotify')
    loggedIn.resolvedIds.set('JPU902100001', 'sp-live')
    await session.setProvider(loggedIn)

    expect(session.getSnapshot().status).toBe('playing')
    expect(session.getSnapshot().activeProviderId).toBe('spotify')
    expect(loggedIn.playCalls).toEqual([{ id: 'sp-live', positionMs: 5_000 }])
    expect(loggedIn.volume).toBe(0.55)

    // Playback error also falls back gracefully
    loggedIn.playError = new Error('DRM failure')
    await session.play({ isrc: 'USRC17607839' })
    expect(session.getSnapshot().status).toBe('fallback')
    expect(session.getSnapshot().fallbackReason).toBe('track-unresolvable')

    loggedIn.resolvedIds.set('GBAYE0601498', 'sp-2')
    const pauseCallsBefore = loggedIn.pauseCalls
    await session.play({ isrc: 'GBAYE0601498' })
    expect(session.getSnapshot().status).toBe('fallback')
    expect(session.getSnapshot().fallbackReason).toBe('playback-error')
    expect(session.getSnapshot().lastError).toBe('DRM failure')
    // Must not pause primary provider if play() threw before loading the track
    expect(loggedIn.pauseCalls).toBe(pauseCallsBefore)

    // Retrying play() on the same track after recovery leaves fallback and plays on primary
    loggedIn.playError = null
    await session.play({ isrc: 'GBAYE0601498' })
    expect(session.getSnapshot().status).toBe('playing')
    expect(session.getSnapshot().activeProviderId).toBe('spotify')

    await session.dispose()

    // Fresh session: play() error on initial load must not call pause() on unloaded primary
    const freshPrimary = new MockMusicProvider('spotify')
    freshPrimary.resolvedIds.set('GBAYE0601498', 'sp-err')
    freshPrimary.playError = new Error('Initial 404')
    const freshSession = new SyncSession({
      provider: freshPrimary,
      transport: createMemoryTransport(),
      clock,
      driftCheckIntervalMs: 0,
    })
    await freshSession.play({ isrc: 'GBAYE0601498' })
    expect(freshSession.getSnapshot().status).toBe('fallback')
    expect(freshSession.getSnapshot().lastError).toBe('Initial 404')
    expect(freshPrimary.pauseCalls).toBe(0)
    await freshSession.dispose()
  })

  it('supersedes slow in-flight track loads when a newer play arrives', async () => {
    const provider = new MockMusicProvider('spotify')
    provider.resolvedIds.set('JPU902100001', 'sp-slow')
    provider.resolvedIds.set('USRC17607839', 'sp-fast')

    let resolveSlow!: (v: string | null) => void
    const originalResolve = provider.resolve.bind(provider)
    provider.resolve = vi.fn(async (track: TrackRef) => {
      if (track.isrc === 'JPU902100001') {
        return new Promise<string | null>((res) => {
          resolveSlow = res
        })
      }
      return originalResolve(track)
    })

    const session = new SyncSession({
      provider,
      transport: createMemoryTransport(),
      driftCheckIntervalMs: 0,
    })

    const firstPlay = session.play({ isrc: 'JPU902100001' })
    await flush()
    const secondPlay = session.play({ isrc: 'USRC17607839' })

    resolveSlow('sp-slow')
    await Promise.all([firstPlay, secondPlay])

    expect(provider.playCalls).toEqual([{ id: 'sp-fast', positionMs: 0 }])
    expect(session.getSnapshot().state.track?.isrc).toBe('USRC17607839')

    await session.dispose()
  })
})
