import { createSystemClock } from './clock.js'
import { getTrackCacheKey } from './track.js'
import type { Clock, MusicProvider, ProviderAvailability, TrackRef } from './types.js'

/**
 * Fallback MusicProvider that tracks a virtual playback timeline without outputting audio.
 * Used when a user has no streaming subscription, DRM is unavailable, or a track cannot be resolved.
 */
export class NullProvider implements MusicProvider {
  readonly id = 'null' as const

  private readonly clock: Clock
  private currentTrackId: string | null = null
  private playing = false
  private startedAtMs = 0
  private pausedAtMs = 0
  private volume = 1

  constructor(clock: Clock = createSystemClock()) {
    this.clock = clock
  }

  async authorize(): Promise<void> {
    // No authorization required for metadata-only fallback.
  }

  async isAvailable(): Promise<ProviderAvailability> {
    return {
      available: true,
      authorized: true,
      emeSupported: false,
      playbackMode: 'none',
      reason: 'Fallback metadata-only provider',
    }
  }

  async resolve(track: TrackRef): Promise<string | null> {
    return getTrackCacheKey(track) ?? (track.title ? `title:${track.title}` : 'null-track')
  }

  async play(providerTrackId: string, positionMs: number): Promise<void> {
    const pos = Math.max(0, Number.isFinite(positionMs) ? positionMs : 0)
    this.currentTrackId = providerTrackId
    this.playing = true
    this.startedAtMs = this.clock.now() - pos
    this.pausedAtMs = pos
  }

  async pause(): Promise<void> {
    if (!this.playing) return
    this.pausedAtMs = await this.getPositionMs()
    this.playing = false
  }

  async resume(): Promise<void> {
    if (!this.currentTrackId || this.playing) return
    this.playing = true
    this.startedAtMs = this.clock.now() - this.pausedAtMs
  }

  async seek(positionMs: number): Promise<void> {
    const pos = Math.max(0, Number.isFinite(positionMs) ? positionMs : 0)
    this.pausedAtMs = pos
    if (this.playing) {
      this.startedAtMs = this.clock.now() - pos
    }
  }

  async getPositionMs(): Promise<number> {
    if (!this.currentTrackId) return 0
    if (!this.playing) return Math.max(0, this.pausedAtMs)
    return Math.max(0, this.clock.now() - this.startedAtMs)
  }

  async setVolume(volume: number): Promise<void> {
    if (!Number.isFinite(volume)) return
    this.volume = Math.min(1, Math.max(0, volume))
  }

  getVolume(): number {
    return this.volume
  }

  async dispose(): Promise<void> {
    this.currentTrackId = null
    this.playing = false
    this.startedAtMs = 0
    this.pausedAtMs = 0
  }
}
