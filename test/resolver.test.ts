import { describe, expect, it, vi } from 'vitest'
import {
  CachingTrackResolver,
  CompositeTrackResolver,
  createProviderNativeResolver,
} from '../src/resolver.js'
import type { TrackResolver } from '../src/types.js'

describe('CachingTrackResolver', () => {
  it('caches positive results and deduplicates concurrent in-flight lookups', async () => {
    let resolveFn!: (v: string | null) => void
    const innerSpy = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolveFn = resolve
        }),
    )
    const inner: TrackResolver = { resolve: innerSpy }
    const cached = new CachingTrackResolver(inner)

    const p1 = cached.resolve({ isrc: 'JPU902100001' }, 'spotify')
    const p2 = cached.resolve({ isrc: 'jp-u90-21-00001' }, 'spotify')
    expect(innerSpy).toHaveBeenCalledTimes(1)

    resolveFn('track-123')
    expect(await p1).toBe('track-123')
    expect(await p2).toBe('track-123')

    expect(await cached.resolve({ isrc: 'JPU902100001' }, 'spotify')).toBe('track-123')
    expect(innerSpy).toHaveBeenCalledTimes(1)
  })

  it('respects cacheNegativeResults and ttlMs', async () => {
    let now = 1_000
    const innerSpy = vi
      .fn<TrackResolver['resolve']>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('found-1')
      .mockResolvedValueOnce('found-2')

    const resolver = new CachingTrackResolver(
      { resolve: innerSpy },
      {
        ttlMs: 500,
        cacheNegativeResults: false,
        clock: { now: () => now },
      },
    )

    expect(await resolver.resolve({ isrc: 'JPU902100001' }, 'spotify')).toBeNull()
    expect(await resolver.resolve({ isrc: 'JPU902100001' }, 'spotify')).toBe('found-1')
    expect(innerSpy).toHaveBeenCalledTimes(2)

    now = 1_200
    expect(await resolver.resolve({ isrc: 'JPU902100001' }, 'spotify')).toBe('found-1')
    expect(innerSpy).toHaveBeenCalledTimes(2)

    now = 1_600
    expect(await resolver.resolve({ isrc: 'JPU902100001' }, 'spotify')).toBe('found-2')
    expect(innerSpy).toHaveBeenCalledTimes(3)
  })
})

describe('CompositeTrackResolver & createProviderNativeResolver', () => {
  it('falls through on null and errors to subsequent resolvers', async () => {
    const errors: unknown[] = []
    const composite = new CompositeTrackResolver(
      [
        {
          async resolve() {
            throw new Error('network error')
          },
        },
        {
          async resolve() {
            return null
          },
        },
        createProviderNativeResolver({
          id: 'apple-music',
          async resolve(track) {
            return track.isrc ? 'am-999' : null
          },
        }),
      ],
      {
        onError: (err) => errors.push(err),
      },
    )

    const resolved = await composite.resolve({ isrc: 'JPU902100001' }, 'apple-music')
    expect(resolved).toBe('am-999')
    expect(errors).toHaveLength(1)
  })
})
