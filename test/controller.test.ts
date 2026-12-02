import { describe, expect, it } from 'vitest'
import { createMusicController } from '../src/controller.js'
import { SyncSession } from '../src/sync-session.js'
import { createMemoryTransport } from '../src/transport.js'
import type { MusicProvider, ProviderAvailability, TrackRef } from '../src/types.js'

const stubProvider: MusicProvider = {
  id: 'spotify',
  async authorize() {},
  async isAvailable(): Promise<ProviderAvailability> {
    return { available: true, authorized: true, emeSupported: true, playbackMode: 'full' }
  },
  async resolve(track: TrackRef) {
    return track.isrc ? 'secret-spotify-id' : null
  },
  async play() {},
  async pause() {},
  async resume() {},
  async seek() {},
  async getPositionMs() {
    return 0
  },
  async setVolume() {},
  async dispose() {},
}

describe('createMusicController (host-guest isolation)', () => {
  it('exposes only frozen playback controls and strips provider IDs/tokens', async () => {
    const session = new SyncSession({
      provider: stubProvider,
      transport: createMemoryTransport(),
      clock: { now: () => 10_000, synced: true, uncertainty: 0 },
      driftCheckIntervalMs: 0,
      clientId: 'secret-host-id',
    })

    const controller = createMusicController(session)

    expect(Object.isFrozen(controller)).toBe(true)
    expect(Object.keys(controller).sort()).toEqual([
      'getState',
      'pause',
      'play',
      'resume',
      'seek',
      'subscribe',
    ])
    expect((controller as unknown as Record<string, unknown>).session).toBeUndefined()
    expect((controller as unknown as Record<string, unknown>).dispose).toBeUndefined()

    const seenStates: unknown[] = []
    const unsub = controller.subscribe((s) => seenStates.push(s))

    // Guest passes injected providerIds, which must be ignored
    await controller.play({
      isrc: 'jp-u90-21-00001',
      title: 'Guest Song',
      providerIds: { spotify: 'injected-id' },
    } as unknown as { isrc: string; title: string })

    const guestState = controller.getState()
    expect(guestState).toEqual({
      track: {
        isrc: 'JPU902100001',
        title: 'Guest Song',
      },
      playing: true,
      positionMs: 0,
      status: 'playing',
    })
    expect((guestState.track as Record<string, unknown>).providerIds).toBeUndefined()
    expect((guestState as unknown as Record<string, unknown>).activeProviderId).toBeUndefined()
    expect(seenStates.length).toBeGreaterThan(0)

    await expect(controller.seek(-10)).rejects.toThrow(RangeError)
    await expect(controller.seek(Number.NaN)).rejects.toThrow(RangeError)

    await controller.seek(5_000)
    await controller.pause()
    expect(controller.getState().playing).toBe(false)
    await controller.resume()
    expect(controller.getState().playing).toBe(true)

    unsub()
    await session.dispose()
  })
})
