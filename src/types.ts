/**
 * Supported music provider identifiers.
 * Custom provider IDs are allowed via string widening.
 */
export type ProviderId = 'spotify' | 'apple-music' | 'null' | (string & {})

/**
 * Cross-service track reference keyed primarily by ISRC, source URL, or provider IDs.
 */
export interface TrackRef {
  isrc?: string
  sourceUrl?: string
  providerIds?: Partial<Record<ProviderId, string>>
  title?: string
  artist?: string
  artworkUrl?: string
  durationMs?: number
}

/**
 * Playback capability reported by a provider for the current environment and account.
 */
export type PlaybackCapability = 'full' | 'preview' | 'none'

/**
 * Result of checking whether a MusicProvider can play tracks on the current device.
 */
export interface ProviderAvailability {
  available: boolean
  authorized: boolean
  emeSupported: boolean
  playbackMode: PlaybackCapability
  reason?: string
}

/**
 * Thin playback adapter interface implemented per streaming service.
 * Credentials and tokens remain encapsulated inside the provider instance.
 */
export interface MusicProvider {
  readonly id: ProviderId
  authorize(): Promise<void>
  activate?(): Promise<void>
  isAvailable(): Promise<ProviderAvailability>
  resolve(track: TrackRef): Promise<string | null>
  play(providerTrackId: string, positionMs: number): Promise<void>
  pause(): Promise<void>
  resume?(): Promise<void>
  seek(positionMs: number): Promise<void>
  getPositionMs(): Promise<number>
  setVolume(volume: number): Promise<void>
  onError?(listener: (error: Error) => void): () => void
  dispose(): Promise<void>
}

/**
 * Room-wide synchronized playback state transmitted over Transport.
 * Position is anchored at `startedAt` (clock epoch when position was 0 ms).
 */
export interface SharedPlaybackState {
  track: TrackRef | null
  playing: boolean
  /** Shared-clock timestamp (ms) corresponding to media position 0 when playing. */
  startedAt: number
  /** Playback position (ms) when paused. */
  pausedAtMs: number
  /** Monotonic revision used for last-write-wins ordering. */
  revision: number
  /** Optional tie-breaker identifier (e.g. client ID) for equal-revision conflicts. */
  updatedBy?: string
}

/**
 * Shared clock abstraction compatible with XRift's ServerClockContextValue.
 */
export interface Clock {
  now(): number
  readonly synced?: boolean
  readonly uncertainty?: number
}

/**
 * Room state transport abstraction compatible with Socket.io, BroadcastChannel, or XRift InstanceState.
 */
export interface Transport {
  send(state: SharedPlaybackState): void
  subscribe(listener: (state: SharedPlaybackState) => void): () => void
  getInitialState?(): SharedPlaybackState | null
}

/**
 * Resolves a generic TrackRef into a provider-specific track ID.
 */
export interface TrackResolver {
  resolve(track: TrackRef, providerId: ProviderId): Promise<string | null>
}

/**
 * High-level local playback lifecycle status.
 */
export type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'fallback' | 'error'

/**
 * Reason why SyncSession switched to the fallback provider for the current track.
 */
export type FallbackReason = 'provider-unavailable' | 'track-unresolvable' | 'playback-error'

/**
 * Telemetry sample emitted on each drift check.
 */
export interface DriftMeasurement {
  expectedMs: number
  actualMs: number
  driftMs: number
  action: 'none' | 'seek' | 'ended'
  reason?: string
  timestampMs: number
}

/**
 * Host-side snapshot of the current synchronized playback session.
 */
export interface SessionSnapshot {
  state: SharedPlaybackState
  status: PlaybackStatus
  activeProviderId: ProviderId
  fallbackReason?: FallbackReason
  positionMs: number
  volume: number
  lastError?: string
}

/**
 * Sanitized track metadata exposed to untrusted guest scripts (no providerIds).
 */
export interface GuestTrackInfo {
  isrc?: string
  sourceUrl?: string
  title?: string
  artist?: string
  artworkUrl?: string
  durationMs?: number
}

/**
 * Input accepted by guest `MusicController.play(...)` (ISRC, URL/URI, or metadata object).
 */
export type GuestTrackInput = GuestTrackInfo | string

/**
 * Sanitized playback state exposed to untrusted guest scripts (no provider/token info).
 */
export interface GuestPlaybackState {
  track: GuestTrackInfo | null
  playing: boolean
  positionMs: number
  status: PlaybackStatus
}

/**
 * Minimal control facade passed to worlds and items (guests).
 */
export interface MusicController {
  readonly play: (track: GuestTrackInput) => Promise<void>
  readonly pause: () => Promise<void>
  readonly resume: () => Promise<void>
  readonly seek: (positionMs: number) => Promise<void>
  readonly getState: () => GuestPlaybackState
  readonly subscribe: (listener: (state: GuestPlaybackState) => void) => () => void
}
