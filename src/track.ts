import type { ProviderId, TrackRef } from './types.js'

const ISRC_PATTERN = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/
const SPOTIFY_URI_PATTERN = /^spotify:track:([A-Za-z0-9]{22})$/i
const SPOTIFY_URL_PATTERN =
  /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z0-9-]+\/)?track\/([A-Za-z0-9]{22})(?:[/?#]|$)/i
const APPLE_SONG_URL_PATTERN =
  /^https?:\/\/music\.apple\.com\/[a-z]{2}\/song\/[^/]+\/(\d+)(?:[/?#]|$)/i
const APPLE_ALBUM_TRACK_URL_PATTERN =
  /^https?:\/\/music\.apple\.com\/[a-z]{2}\/album\/[^?#]+\?(?:[^#]*&)?i=(\d+)/i

/**
 * Normalizes and validates a 12-character ISRC string (strips hyphens/spaces, uppercases).
 * Returns `null` when the input is not a valid ISRC.
 */
export function normalizeIsrc(raw: string): string | null {
  const cleaned = raw.trim().replace(/[-\s]+/g, '').toUpperCase()
  return ISRC_PATTERN.test(cleaned) ? cleaned : null
}

/**
 * Extracts a 22-character Spotify track ID from a `spotify:track:...` URI or `open.spotify.com` URL.
 */
export function extractSpotifyTrackId(input: string): string | null {
  const trimmed = input.trim()
  const uriMatch = SPOTIFY_URI_PATTERN.exec(trimmed)
  if (uriMatch?.[1]) return uriMatch[1]

  const urlMatch = SPOTIFY_URL_PATTERN.exec(trimmed)
  return urlMatch?.[1] ?? null
}

/**
 * Extracts a numeric Apple Music song ID from an `music.apple.com` song or album-item URL.
 */
export function extractAppleMusicSongId(input: string): string | null {
  const trimmed = input.trim()
  const songMatch = APPLE_SONG_URL_PATTERN.exec(trimmed)
  if (songMatch?.[1]) return songMatch[1]

  const albumMatch = APPLE_ALBUM_TRACK_URL_PATTERN.exec(trimmed)
  return albumMatch?.[1] ?? null
}

function cleanProviderIds(
  rawIds?: Partial<Record<ProviderId, string>>,
): Partial<Record<ProviderId, string>> | undefined {
  if (!rawIds) return undefined
  const out: Partial<Record<ProviderId, string>> = {}
  for (const [key, value] of Object.entries(rawIds)) {
    if (typeof value === 'string' && value.trim().length > 0) {
      out[key as ProviderId] = value.trim()
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Normalizes a TrackRef or raw string (ISRC, Spotify URI/URL, Apple Music URL) into a canonical TrackRef.
 */
export function parseTrackInput(input: TrackRef | string): TrackRef {
  if (typeof input === 'string') {
    const trimmed = input.trim()
    const isrc = normalizeIsrc(trimmed)
    if (isrc) return { isrc }

    const spotifyId = extractSpotifyTrackId(trimmed)
    if (spotifyId) {
      return {
        sourceUrl: trimmed,
        providerIds: { spotify: spotifyId },
      }
    }

    const appleId = extractAppleMusicSongId(trimmed)
    if (appleId) {
      return {
        sourceUrl: trimmed,
        providerIds: { 'apple-music': appleId },
      }
    }

    if (/^https?:\/\//i.test(trimmed)) {
      return { sourceUrl: trimmed }
    }

    return { title: trimmed }
  }

  const normalizedIsrc = typeof input.isrc === 'string' ? normalizeIsrc(input.isrc) : null
  const sourceUrl =
    typeof input.sourceUrl === 'string' && input.sourceUrl.trim().length > 0
      ? input.sourceUrl.trim()
      : undefined
  const providerIds = cleanProviderIds(input.providerIds) ?? {}

  if (sourceUrl) {
    if (!providerIds.spotify) {
      const spotifyId = extractSpotifyTrackId(sourceUrl)
      if (spotifyId) providerIds.spotify = spotifyId
    }
    if (!providerIds['apple-music']) {
      const appleId = extractAppleMusicSongId(sourceUrl)
      if (appleId) providerIds['apple-music'] = appleId
    }
  }

  const result: TrackRef = {}
  if (normalizedIsrc) result.isrc = normalizedIsrc
  if (sourceUrl) result.sourceUrl = sourceUrl
  if (Object.keys(providerIds).length > 0) result.providerIds = providerIds
  if (typeof input.title === 'string' && input.title.trim().length > 0) {
    result.title = input.title.trim()
  }
  if (typeof input.artist === 'string' && input.artist.trim().length > 0) {
    result.artist = input.artist.trim()
  }
  if (typeof input.artworkUrl === 'string' && input.artworkUrl.trim().length > 0) {
    result.artworkUrl = input.artworkUrl.trim()
  }
  if (typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs > 0) {
    result.durationMs = Math.round(input.durationMs)
  }

  return result
}

/**
 * Returns true if the TrackRef has at least one machine-resolvable identifier.
 */
export function hasTrackIdentifier(track: TrackRef): boolean {
  if (typeof track.isrc === 'string' && normalizeIsrc(track.isrc) !== null) return true
  if (typeof track.sourceUrl === 'string' && track.sourceUrl.trim().length > 0) return true
  if (track.providerIds) {
    return Object.values(track.providerIds).some((id) => typeof id === 'string' && id.trim().length > 0)
  }
  return false
}

/**
 * Builds a deterministic cache key for a TrackRef, or `null` if no identifier is present.
 */
export function getTrackCacheKey(track: TrackRef): string | null {
  if (track.isrc) {
    const normalized = normalizeIsrc(track.isrc)
    if (normalized) return `isrc:${normalized}`
  }
  if (track.sourceUrl && track.sourceUrl.trim().length > 0) {
    return `url:${track.sourceUrl.trim()}`
  }
  if (track.providerIds) {
    const entries = Object.entries(track.providerIds)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0)
      .sort(([a], [b]) => a.localeCompare(b))
    if (entries.length > 0) {
      return entries.map(([provider, id]) => `pid:${provider}:${id.trim()}`).join('|')
    }
  }
  return null
}

/**
 * Determines whether two TrackRefs refer to the same recording.
 */
export function isSameTrack(a: TrackRef | null, b: TrackRef | null): boolean {
  if (a === b) return true
  if (!a || !b) return false

  const isrcA = a.isrc ? normalizeIsrc(a.isrc) : null
  const isrcB = b.isrc ? normalizeIsrc(b.isrc) : null
  if (isrcA && isrcB) return isrcA === isrcB

  if (a.sourceUrl && b.sourceUrl && a.sourceUrl.trim() === b.sourceUrl.trim()) {
    return true
  }

  if (a.providerIds && b.providerIds) {
    for (const [provider, idA] of Object.entries(a.providerIds)) {
      const idB = b.providerIds[provider as ProviderId]
      if (idA && idB && idA.trim() === idB.trim()) return true
    }
  }

  return false
}
