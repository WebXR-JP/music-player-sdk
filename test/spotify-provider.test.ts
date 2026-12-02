import { describe, expect, it, vi } from 'vitest'
import {
  buildSpotifyAuthorizeUrl,
  exchangeSpotifyAuthCode,
  generatePkcePair,
  refreshSpotifyAccessToken,
  SpotifyProvider,
} from '../src/spotify/index.js'
import type {
  SpotifyPlayerEventMap,
  SpotifyPlayerInstance,
  SpotifySdkNamespace,
} from '../src/spotify/types.js'

function createMockSpotifyPlayer() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  let currentPosition = 0

  const player: SpotifyPlayerInstance = {
    connect: vi.fn(async () => true),
    disconnect: vi.fn(),
    addListener(event, listener) {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(listener as (payload: unknown) => void)
      return true
    },
    removeListener(event, listener) {
      if (!listener) {
        listeners.delete(event)
      } else {
        listeners.get(event)?.delete(listener as (payload: unknown) => void)
      }
      return true
    },
    getCurrentState: vi.fn(async () => ({
      paused: false,
      position: currentPosition,
      duration: 200_000,
    })),
    setVolume: vi.fn(async () => {}),
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    seek: vi.fn(async (ms: number) => {
      currentPosition = ms
    }),
    activateElement: vi.fn(async () => {}),
  }

  const emit = <K extends keyof SpotifyPlayerEventMap>(event: K, payload: SpotifyPlayerEventMap[K]) => {
    for (const l of listeners.get(event) ?? []) {
      l(payload)
    }
  }

  return {
    player,
    emit,
    setPosition(ms: number) {
      currentPosition = ms
    },
    sdk: {
      Player: vi.fn(() => player),
    } as unknown as SpotifySdkNamespace,
  }
}

describe('SpotifyProvider', () => {
  it('checks availability, resolves ISRC, plays on device, seeks, and disposes', async () => {
    const mock = createMockSpotifyPlayer()
    ;(mock.player.connect as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      queueMicrotask(() => mock.emit('ready', { device_id: 'dev-123' }))
      return true
    })

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/me')) {
        return new Response(JSON.stringify({ product: 'premium' }), { status: 200 })
      }
      if (url.includes('/search?q=isrc%3AJPU902100001')) {
        return new Response(
          JSON.stringify({ tracks: { items: [{ id: '4uLU6hMCjMI75M1A2tKUQC' }] } }),
          { status: 200 },
        )
      }
      if (url.includes('/me/player/play?device_id=dev-123')) {
        return new Response(null, { status: 204 })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const provider = new SpotifyProvider({
      getAccessToken: async () => 'token-abc',
      loadSdk: async () => mock.sdk,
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

    await provider.activate()
    expect(mock.player.activateElement).toHaveBeenCalledTimes(1)

    const id = await provider.resolve({ isrc: 'jp-u90-21-00001' })
    expect(id).toBe('4uLU6hMCjMI75M1A2tKUQC')

    await provider.play(id!, 12_345)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.spotify.com/v1/me/player/play?device_id=dev-123',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          uris: ['spotify:track:4uLU6hMCjMI75M1A2tKUQC'],
          position_ms: 12_345,
        }),
      }),
    )

    mock.setPosition(44_000)
    expect(await provider.getPositionMs()).toBe(44_000)

    await provider.seek(50_000)
    expect(mock.player.seek).toHaveBeenCalledWith(50_000)

    await provider.setVolume(0.42)
    expect(mock.player.setVolume).toHaveBeenCalledWith(0.42)

    await provider.pause()
    await provider.resume()
    expect(mock.player.pause).toHaveBeenCalledTimes(1)
    expect(mock.player.resume).toHaveBeenCalledTimes(1)

    await provider.dispose()
    expect(mock.player.disconnect).toHaveBeenCalledTimes(1)
  })

  it('rejects immediately on authentication_error and enforces connectTimeoutMs', async () => {
    const authMock = createMockSpotifyPlayer()
    ;(authMock.player.connect as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      queueMicrotask(() => authMock.emit('authentication_error', { message: 'bad token' }))
      return true
    })

    const providerAuthFail = new SpotifyProvider({
      getAccessToken: async () => 'bad',
      loadSdk: async () => authMock.sdk,
      connectTimeoutMs: 5000,
    })

    await expect(providerAuthFail.authorize()).rejects.toThrow('bad token')

    const hangMock = createMockSpotifyPlayer()
    ;(hangMock.player.connect as ReturnType<typeof vi.fn>).mockImplementation(async () => true)

    const providerHang = new SpotifyProvider({
      getAccessToken: async () => 'token',
      loadSdk: async () => hangMock.sdk,
      connectTimeoutMs: 30,
    })

    await expect(providerHang.authorize()).rejects.toThrow('timed out')
  })

  it('reports non-premium accounts as unavailable', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ product: 'free' }), { status: 200 })
    }) as unknown as typeof fetch

    const provider = new SpotifyProvider({
      getAccessToken: async () => 'token',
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
    expect(avail.available).toBe(false)
    expect(avail.authorized).toBe(true)
    expect(avail.reason).toContain('free')
  })

  it('retries PUT /me/player/play on 404 after transferring playback, guards pause(), and emits autoplay_failed', async () => {
    const mock = createMockSpotifyPlayer()
    ;(mock.player.connect as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      queueMicrotask(() => mock.emit('ready', { device_id: 'dev-retry' }))
      return true
    })

    let playAttempts = 0
    const calledEndpoints: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      calledEndpoints.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.includes('/me/player/play')) {
        playAttempts += 1
        if (playAttempts === 1) {
          return new Response('Device not found', { status: 404 })
        }
        return new Response(null, { status: 204 })
      }
      if (url.endsWith('/me/player')) {
        return new Response(null, { status: 204 })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const provider = new SpotifyProvider({
      getAccessToken: async () => 'token-retry',
      loadSdk: async () => mock.sdk,
      fetch: fetchMock,
      playRetryDelaysMs: [1, 1],
    })

    const errors: string[] = []
    provider.onError((err) => errors.push(err.message))

    // pause() when getCurrentState() returns null must not call player.pause()
    await provider.connect()
    ;(mock.player.getCurrentState as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null)
    await provider.pause()
    expect(mock.player.pause).not.toHaveBeenCalled()

    await provider.play('4uLU6hMCjMI75M1A2tKUQC', 0)
    expect(playAttempts).toBe(2)
    expect(calledEndpoints).toEqual([
      'PUT https://api.spotify.com/v1/me/player/play?device_id=dev-retry',
      'PUT https://api.spotify.com/v1/me/player',
      'PUT https://api.spotify.com/v1/me/player/play?device_id=dev-retry',
    ])

    mock.emit('autoplay_failed', {})
    expect(errors).toEqual(['Spotify autoplay failed: user gesture (activateElement) required'])
  })

  it('invokes default globalThis.fetch with globalThis as this (never Illegal invocation)', async () => {
    const originalFetch = globalThis.fetch
    const mock = createMockSpotifyPlayer()
    ;(mock.player.connect as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      queueMicrotask(() => mock.emit('ready', { device_id: 'dev-this' }))
      return true
    })

    globalThis.fetch = async function (this: unknown) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation")
      }
      return new Response(null, { status: 204 })
    } as typeof fetch

    try {
      const provider = new SpotifyProvider({
        getAccessToken: async () => 'token',
        loadSdk: async () => mock.sdk,
      })
      await expect(provider.play('4uLU6hMCjMI75M1A2tKUQC', 0)).resolves.toBeUndefined()
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('Spotify PKCE helpers', () => {
  it('generates PKCE pairs, authorize URLs, and exchanges/refreshes tokens', async () => {
    const { verifier, challenge } = await generatePkcePair()
    expect(verifier.length).toBe(64)
    expect(challenge.length).toBeGreaterThan(20)
    expect(challenge).not.toContain('=')

    const authUrl = buildSpotifyAuthorizeUrl({
      clientId: 'cid-1',
      redirectUri: 'https://localhost:5173/callback',
      codeChallenge: challenge,
      state: 'xyz',
    })
    const parsed = new URL(authUrl)
    expect(parsed.searchParams.get('client_id')).toBe('cid-1')
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256')
    expect(parsed.searchParams.get('state')).toBe('xyz')

    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          access_token: 'new-access',
          token_type: 'Bearer',
          scope: 'streaming',
          expires_in: 3600,
          refresh_token: 'new-refresh',
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const tokenRes = await exchangeSpotifyAuthCode({
      clientId: 'cid-1',
      code: 'auth-code',
      redirectUri: 'https://localhost:5173/callback',
      codeVerifier: verifier,
      fetch: fetchMock,
    })
    expect(tokenRes.access_token).toBe('new-access')

    const refreshed = await refreshSpotifyAccessToken({
      clientId: 'cid-1',
      refreshToken: 'new-refresh',
      fetch: fetchMock,
    })
    expect(refreshed.access_token).toBe('new-access')
  })
})
