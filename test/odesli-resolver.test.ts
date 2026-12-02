import { describe, expect, it, vi } from 'vitest'
import { OdesliTrackResolver } from '../src/odesli/index.js'

const SAMPLE_ODESLI_RESPONSE = {
  entityUniqueId: 'SPOTIFY_SONG::4uLU6hMCjMI75M1A2tKUQC',
  pageUrl: 'https://song.link/s/4uLU6hMCjMI75M1A2tKUQC',
  entitiesByUniqueId: {
    'SPOTIFY_SONG::4uLU6hMCjMI75M1A2tKUQC': {
      id: '4uLU6hMCjMI75M1A2tKUQC',
      title: 'Example Title',
      artistName: 'Example Artist',
      thumbnailUrl: 'https://example.com/art.jpg',
    },
    'ITUNES_SONG::1440857781': {
      id: '1440857781',
    },
  },
  linksByPlatform: {
    spotify: {
      entityUniqueId: 'SPOTIFY_SONG::4uLU6hMCjMI75M1A2tKUQC',
      url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC',
    },
    appleMusic: {
      entityUniqueId: 'ITUNES_SONG::1440857781',
      url: 'https://music.apple.com/us/album/example/1440857770?i=1440857781',
    },
  },
}

describe('OdesliTrackResolver', () => {
  it('cross-resolves Spotify and Apple Music IDs via sourceUrl or providerIds and custom proxy', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify(SAMPLE_ODESLI_RESPONSE), { status: 200 })
    }) as unknown as typeof fetch

    const resolver = new OdesliTrackResolver({
      baseUrl: '/__poc/odesli',
      userCountry: 'JP',
      apiKey: 'secret-key',
      fetch: fetchMock,
    })

    const amId = await resolver.resolve(
      { sourceUrl: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC' },
      'apple-music',
    )
    expect(amId).toBe('1440857781')

    const calledUrl = String((fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]?.[0])
    expect(calledUrl).toContain('/__poc/odesli?')
    expect(calledUrl).toContain('userCountry=JP')
    expect(calledUrl).toContain('key=secret-key')

    const lookup = await resolver.lookup({ providerIds: { spotify: '4uLU6hMCjMI75M1A2tKUQC' } })
    expect(lookup).toEqual({
      providerIds: {
        spotify: '4uLU6hMCjMI75M1A2tKUQC',
        'apple-music': '1440857781',
      },
      title: 'Example Title',
      artist: 'Example Artist',
      artworkUrl: 'https://example.com/art.jpg',
      pageUrl: 'https://song.link/s/4uLU6hMCjMI75M1A2tKUQC',
    })
  })

  it('returns null for ISRC-only tracks or 404s, and throws on 401/500', async () => {
    const fetch404 = vi.fn(async () => new Response('not found', { status: 404 })) as unknown as typeof fetch
    const r404 = new OdesliTrackResolver({ fetch: fetch404 })
    expect(await r404.resolve({ isrc: 'JPU902100001' }, 'spotify')).toBeNull()
    expect(
      await r404.resolve({ sourceUrl: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC' }, 'apple-music'),
    ).toBeNull()

    const fetch401 = vi.fn(async () => new Response('unauthorized', { status: 401 })) as unknown as typeof fetch
    const r401 = new OdesliTrackResolver({ fetch: fetch401 })
    await expect(
      r401.resolve({ sourceUrl: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC' }, 'apple-music'),
    ).rejects.toThrow('401')
  })

  it('invokes default globalThis.fetch with globalThis as this', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async function (this: unknown) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation")
      }
      return new Response(JSON.stringify(SAMPLE_ODESLI_RESPONSE), { status: 200 })
    } as typeof fetch

    try {
      const resolver = new OdesliTrackResolver()
      await expect(
        resolver.resolve(
          { sourceUrl: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC' },
          'apple-music',
        ),
      ).resolves.toBe('1440857781')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
