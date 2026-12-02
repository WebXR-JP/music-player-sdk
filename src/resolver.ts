import { createSystemClock } from './clock.js'
import { getTrackCacheKey } from './track.js'
import type { Clock, MusicProvider, ProviderId, TrackRef, TrackResolver } from './types.js'

export interface CachingTrackResolverOptions {
  /** Time-to-live for cached entries in milliseconds. Omit for no expiration. */
  ttlMs?: number
  /** Whether `null` (not found) results should also be cached. Defaults to `false`. */
  cacheNegativeResults?: boolean
  /** Clock used for TTL calculations. Defaults to system clock. */
  clock?: Clock
}

interface CacheEntry {
  value: string | null
  expiresAt: number | null
}

/**
 * Wraps a TrackResolver with in-memory caching and concurrent in-flight request deduplication.
 */
export class CachingTrackResolver implements TrackResolver {
  private readonly inner: TrackResolver
  private readonly ttlMs: number | undefined
  private readonly cacheNegativeResults: boolean
  private readonly clock: Clock
  private readonly cache = new Map<string, CacheEntry>()
  private readonly inFlight = new Map<string, Promise<string | null>>()

  constructor(inner: TrackResolver, options: CachingTrackResolverOptions = {}) {
    this.inner = inner
    this.ttlMs = options.ttlMs
    this.cacheNegativeResults = options.cacheNegativeResults ?? false
    this.clock = options.clock ?? createSystemClock()
  }

  async resolve(track: TrackRef, providerId: ProviderId): Promise<string | null> {
    const trackKey = getTrackCacheKey(track)
    if (!trackKey) {
      return this.inner.resolve(track, providerId)
    }

    const cacheKey = `${providerId}::${trackKey}`
    const now = this.clock.now()
    const cached = this.cache.get(cacheKey)
    if (cached) {
      if (cached.expiresAt === null || cached.expiresAt > now) {
        return cached.value
      }
      this.cache.delete(cacheKey)
    }

    const pending = this.inFlight.get(cacheKey)
    if (pending) return pending

    const lookup = this.inner
      .resolve(track, providerId)
      .then((result) => {
        if (result !== null || this.cacheNegativeResults) {
          this.cache.set(cacheKey, {
            value: result,
            expiresAt: this.ttlMs !== undefined ? this.clock.now() + this.ttlMs : null,
          })
        }
        return result
      })
      .finally(() => {
        this.inFlight.delete(cacheKey)
      })

    this.inFlight.set(cacheKey, lookup)
    return lookup
  }

  clear(): void {
    this.cache.clear()
  }
}

export interface CompositeTrackResolverOptions {
  /** Called if a child resolver throws, allowing the composite to fall through to the next resolver. */
  onError?: (error: unknown, resolverIndex: number, providerId: ProviderId) => void
}

/**
 * Tries multiple TrackResolvers in order and returns the first non-null match.
 */
export class CompositeTrackResolver implements TrackResolver {
  private readonly resolvers: readonly TrackResolver[]
  private readonly onError: CompositeTrackResolverOptions['onError']

  constructor(resolvers: readonly TrackResolver[], options: CompositeTrackResolverOptions = {}) {
    this.resolvers = resolvers
    this.onError = options.onError
  }

  async resolve(track: TrackRef, providerId: ProviderId): Promise<string | null> {
    for (let i = 0; i < this.resolvers.length; i++) {
      const resolver = this.resolvers[i]
      if (!resolver) continue
      try {
        const resolved = await resolver.resolve(track, providerId)
        if (resolved) return resolved
      } catch (error) {
        this.onError?.(error, i, providerId)
      }
    }
    return null
  }
}

/**
 * Adapts a provider's built-in `resolve(track)` method into a TrackResolver for that provider's ID.
 */
export function createProviderNativeResolver(
  provider: Pick<MusicProvider, 'id' | 'resolve'>,
): TrackResolver {
  return {
    async resolve(track, providerId) {
      if (providerId !== provider.id) return null
      return provider.resolve(track)
    },
  }
}
