import type { SyncSession } from './sync-session.js'
import { parseTrackInput } from './track.js'
import type {
  GuestPlaybackState,
  GuestTrackInfo,
  GuestTrackInput,
  MusicController,
  SessionSnapshot,
  TrackRef,
} from './types.js'

const MAX_TEXT_LENGTH = 300

function sanitizeText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  return trimmed.slice(0, MAX_TEXT_LENGTH)
}

function toGuestTrackInfo(track: TrackRef | null): GuestTrackInfo | null {
  if (!track) return null

  const info: GuestTrackInfo = {}
  if (typeof track.isrc === 'string') info.isrc = track.isrc
  if (typeof track.sourceUrl === 'string') info.sourceUrl = track.sourceUrl
  if (typeof track.title === 'string') info.title = track.title
  if (typeof track.artist === 'string') info.artist = track.artist
  if (typeof track.artworkUrl === 'string') info.artworkUrl = track.artworkUrl
  if (typeof track.durationMs === 'number') info.durationMs = track.durationMs
  return info
}

function toGuestPlaybackState(snapshot: SessionSnapshot): GuestPlaybackState {
  return {
    track: toGuestTrackInfo(snapshot.state.track),
    playing: snapshot.state.playing,
    positionMs: snapshot.positionMs,
    status: snapshot.status,
  }
}

function sanitizeGuestTrackInput(input: GuestTrackInput): TrackRef {
  if (typeof input === 'string') {
    return parseTrackInput(input)
  }

  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new TypeError('Invalid track input')
  }

  // Explicitly copy only allowed GuestTrackInfo properties; never trust guest-supplied providerIds.
  const sanitizedInput: GuestTrackInfo = {}
  const isrc = sanitizeText(input.isrc)
  const sourceUrl = sanitizeText(input.sourceUrl)
  const title = sanitizeText(input.title)
  const artist = sanitizeText(input.artist)
  const artworkUrl = sanitizeText(input.artworkUrl)

  if (isrc) sanitizedInput.isrc = isrc
  if (sourceUrl) sanitizedInput.sourceUrl = sourceUrl
  if (title) sanitizedInput.title = title
  if (artist) sanitizedInput.artist = artist
  if (artworkUrl) sanitizedInput.artworkUrl = artworkUrl
  if (typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs > 0) {
    sanitizedInput.durationMs = Math.round(input.durationMs)
  }

  return parseTrackInput(sanitizedInput)
}

/**
 * Creates a frozen, capability-limited MusicController safe to pass to untrusted guest worlds/items.
 * Exposes only playback controls and sanitized playback state—never tokens, provider IDs, or dispose().
 */
export function createMusicController(session: SyncSession): MusicController {
  const controller: MusicController = {
    async play(track) {
      const sanitized = sanitizeGuestTrackInput(track)
      await session.play(sanitized)
    },
    async pause() {
      await session.pause()
    },
    async resume() {
      await session.resume()
    },
    async seek(positionMs) {
      if (typeof positionMs !== 'number' || !Number.isFinite(positionMs) || positionMs < 0) {
        throw new RangeError('seek(positionMs) requires a non-negative finite number')
      }
      await session.seek(positionMs)
    },
    getState() {
      return toGuestPlaybackState(session.getSnapshot())
    },
    subscribe(listener) {
      return session.subscribe((snapshot) => {
        listener(toGuestPlaybackState(snapshot))
      })
    },
  }

  return Object.freeze(controller)
}
