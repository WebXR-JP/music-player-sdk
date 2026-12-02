import { bindFetch } from '../internal/fetch.js'
import { extractAppleMusicSongId, extractSpotifyTrackId } from '../track.js'
import type { ProviderId, TrackRef, TrackResolver } from '../types.js'

export const DEFAULT_ODESLI_BASE_URL = 'https://api.song.link/v1-alpha.1/links'

export interface OdesliTrackResolverOptions {
  /** Base endpoint URL (override with a backend proxy path such as `'/__poc/odesli'`). */
  baseUrl?: string
  /** Optional Odesli API key passed via the `key` query parameter. */
  apiKey?: string
  /** Optional custom request headers (e.g. proxy Authorization header). */
  headers?: Record<string, string>
  /** ISO 3166-1 alpha-2 country code (e.g. `'JP'`, `'US'`). */
  userCountry?: string
  /** Optional custom fetch implementation (useful for testing). */
  fetch?: typeof fetch
}

export interface OdesliLookupResult {
  providerIds: Partial<Record<ProviderId, string>>
  title?: string
  artist?: string
  artworkUrl?: string
  pageUrl?: string
}

interface OdesliEntity {
  id?: string
  title?: string
  artistName?: string
  thumbnailUrl?: string
}

interface OdesliPlatformLink {
  entityUniqueId?: string
  url?: string
}

interface OdesliApiResponse {
  entityUniqueId?: string
  pageUrl?: string
  entitiesByUniqueId?: Record<string, OdesliEntity>
  linksByPlatform?: Record<string, OdesliPlatformLink>
}

const PLATFORM_MAP: ReadonlyArray<{ odesliKey: string; providerId: ProviderId }> = [
  { odesliKey: 'spotify', providerId: 'spotify' },
  { odesliKey: 'appleMusic', providerId: 'apple-music' },
]

function extractIdFromPlatformLink(
  providerId: ProviderId,
  link: OdesliPlatformLink,
  entity: OdesliEntity | undefined,
): string | null {
  if (entity?.id && entity.id.trim().length > 0) {
    return entity.id.trim()
  }
  if (!link.url) return null
  if (providerId === 'spotify') return extractSpotifyTrackId(link.url)
  if (providerId === 'apple-music') return extractAppleMusicSongId(link.url)
  return null
}

/**
 * Cross-service TrackResolver backed by the Odesli / song.link API (or a compatible host proxy).
 * Resolves between Spotify and Apple Music when a sourceUrl or at least one providerId is known.
 */
export class OdesliTrackResolver implements TrackResolver {
  private readonly baseUrl: string
  private readonly apiKey: string | undefined
  private readonly headers: Record<string, string> | undefined
  private readonly userCountry: string | undefined
  private readonly fetchFn: typeof fetch

  constructor(options: OdesliTrackResolverOptions = {}) {
    this.baseUrl = options.baseUrl ?? DEFAULT_ODESLI_BASE_URL
    this.apiKey = options.apiKey
    this.headers = options.headers
    this.userCountry = options.userCountry
    this.fetchFn = bindFetch(options.fetch)
  }

  async resolve(track: TrackRef, providerId: ProviderId): Promise<string | null> {
    const direct = track.providerIds?.[providerId]
    if (direct) return direct

    const result = await this.lookup(track)
    return result?.providerIds[providerId] ?? null
  }

  async lookup(track: TrackRef): Promise<OdesliLookupResult | null> {
    const params = this.buildQueryParams(track)
    if (!params) return null

    if (this.userCountry) {
      params.set('userCountry', this.userCountry)
    }
    if (this.apiKey) {
      params.set('key', this.apiKey)
    }

    const separator = this.baseUrl.includes('?') ? '&' : '?'
    const requestUrl = `${this.baseUrl}${separator}${params.toString()}`
    const response = await this.fetchFn(requestUrl, {
      ...(this.headers ? { headers: this.headers } : {}),
    })

    if (response.status === 404) {
      return null
    }

    if (!response.ok) {
      throw new Error(`Odesli lookup failed (${response.status} ${response.statusText})`)
    }

    const payload = (await response.json()) as OdesliApiResponse
    const providerIds: Partial<Record<ProviderId, string>> = {}

    for (const { odesliKey, providerId } of PLATFORM_MAP) {
      const link = payload.linksByPlatform?.[odesliKey]
      if (!link) continue
      const entity = link.entityUniqueId ? payload.entitiesByUniqueId?.[link.entityUniqueId] : undefined
      const id = extractIdFromPlatformLink(providerId, link, entity)
      if (id) {
        providerIds[providerId] = id
      }
    }

    const primaryEntity = payload.entityUniqueId
      ? payload.entitiesByUniqueId?.[payload.entityUniqueId]
      : undefined

    const result: OdesliLookupResult = { providerIds }
    if (primaryEntity?.title) result.title = primaryEntity.title
    if (primaryEntity?.artistName) result.artist = primaryEntity.artistName
    if (primaryEntity?.thumbnailUrl) result.artworkUrl = primaryEntity.thumbnailUrl
    if (payload.pageUrl) result.pageUrl = payload.pageUrl
    return result
  }

  private buildQueryParams(track: TrackRef): URLSearchParams | null {
    if (track.sourceUrl && track.sourceUrl.trim().length > 0) {
      return new URLSearchParams({ url: track.sourceUrl.trim() })
    }

    if (track.providerIds?.spotify) {
      return new URLSearchParams({
        platform: 'spotify',
        type: 'song',
        id: track.providerIds.spotify,
      })
    }

    if (track.providerIds?.['apple-music']) {
      return new URLSearchParams({
        platform: 'appleMusic',
        type: 'song',
        id: track.providerIds['apple-music'],
      })
    }

    return null
  }
}
