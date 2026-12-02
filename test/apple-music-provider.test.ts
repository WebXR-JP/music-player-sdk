import { describe, expect, it, vi } from 'vitest'
import { AppleMusicProvider } from '../src/apple-music/index.js'
import type { MusicKitInstance, MusicKitNamespace } from '../src/apple-music/types.js'

function createMockMusicKit(isAuthorized = true) {
  const instance: MusicKitInstance = {
    isAuthorized,
    musicUserToken: isAuthorized ? 'user-token-xyz' : undefined,
    storefrontId: 'jp',
    volume: 1,
    currentPlaybackTime: 0,
    authorize: vi.fn(async () => {
      instance.isAuthorized = true
      instance.musicUserToken = 'user-token-xyz'
      return 'user-token-xyz'
    }),
    setQueue: vi.fn(async (opts) => {
      ;(instance as { currentPlaybackTime: number }).currentPlaybackTime = opts.startTime ?? 0
    }),
    play: vi.fn(async () => {}),
    pause: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    seekToTime: vi.fn(async (sec: number) => {
      ;(instance as { currentPlaybackTime: number }).currentPlaybackTime = sec
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }

  const namespace: MusicKitNamespace = {
    configure: vi.fn(async () => instance),
    getInstance: () => instance,
  }

  return { instance, namespace }
}

describe('AppleMusicProvider', () => {
  it('configures MusicKit JS v3, resolves catalog ISRC, plays at startTime, and converts ms/sec', async () => {
    const mock = createMockMusicKit(true)
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/v1/catalog/jp/songs?filter[isrc]=JPU902100001')) {
        return new Response(JSON.stringify({ data: [{ id: '1440857781' }] }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const provider = new AppleMusicProvider({
      getDeveloperToken: async () => 'dev-jwt-token',
      loadSdk: async () => mock.namespace,
      probeEme: async () => ({
        widevine: true,
        fairplay: false,
        playready: false,
        anySupported: true,
        secureContext: true,
      }),
      fetch: fetchMock,
    })

    const avail = await provider.isAvailable()
    expect(avail).toEqual({
      available: true,
      authorized: true,
      emeSupported: true,
      playbackMode: 'full',
    })

    const songId = await provider.resolve({ isrc: 'jp-u90-21-00001' })
    expect(songId).toBe('1440857781')

    await provider.play(songId!, 15_500)
    expect(mock.instance.setQueue).toHaveBeenCalledWith({
      song: '1440857781',
      startTime: 15.5,
      startPlaying: true,
    })
    expect(await provider.getPositionMs()).toBe(15_500)

    await provider.seek(42_250)
    expect(mock.instance.seekToTime).toHaveBeenCalledWith(42.25)
    expect(await provider.getPositionMs()).toBe(42_250)

    await provider.setVolume(0.35)
    expect(mock.instance.volume).toBe(0.35)

    await provider.pause()
    await provider.resume()
    expect(mock.instance.pause).toHaveBeenCalledTimes(1)
    expect(mock.instance.play).toHaveBeenCalledTimes(1)

    await provider.dispose()
    expect(mock.instance.stop).toHaveBeenCalledTimes(1)
  })

  it('reports unauthorized and missing-EME states accurately', async () => {
    const unauthorized = createMockMusicKit(false)
    const p1 = new AppleMusicProvider({
      getDeveloperToken: async () => 'dev-jwt',
      loadSdk: async () => unauthorized.namespace,
      probeEme: async () => ({
        widevine: false,
        fairplay: true,
        playready: false,
        anySupported: true,
        secureContext: true,
      }),
    })
    expect((await p1.isAvailable()).authorized).toBe(false)
    await p1.authorize()
    expect((await p1.isAvailable()).available).toBe(true)

    const noEme = createMockMusicKit(true)
    const p2 = new AppleMusicProvider({
      getDeveloperToken: async () => 'dev-jwt',
      loadSdk: async () => noEme.namespace,
      probeEme: async () => ({
        widevine: false,
        fairplay: false,
        playready: false,
        anySupported: false,
        secureContext: true,
      }),
    })
    const avail2 = await p2.isAvailable()
    expect(avail2.available).toBe(false)
    expect(avail2.playbackMode).toBe('preview')
  })

  it('invokes default globalThis.fetch with globalThis as this', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async function (this: unknown) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation")
      }
      return new Response(JSON.stringify({ data: [{ id: '1440857781' }] }), { status: 200 })
    } as typeof fetch

    try {
      const provider = new AppleMusicProvider({
        getDeveloperToken: async () => 'dev-jwt',
      })
      await expect(provider.resolve({ isrc: 'JPU902100001' })).resolves.toBe('1440857781')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
