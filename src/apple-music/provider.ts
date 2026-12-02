import { probeEmeSupport, type EmeKeySystemSupport } from '../eme.js'
import { bindFetch } from '../internal/fetch.js'
import { extractAppleMusicSongId, normalizeIsrc } from '../track.js'
import type { MusicProvider, ProviderAvailability, TrackRef } from '../types.js'
import { loadMusicKitSdk } from './script-loader.js'
import type { MusicKitErrorEvent, MusicKitInstance, MusicKitNamespace } from './types.js'

const APPLE_MUSIC_API_BASE = 'https://api.music.apple.com/v1'

export interface AppleMusicProviderOptions {
  /** Returns an Apple Music developer JWT signed on the host's backend. */
  getDeveloperToken: () => Promise<string>
  appName?: string
  appBuild?: string
  /** Fallback storefront ID when MusicKit has not resolved one yet (default: `'us'`). */
  defaultStorefront?: string
  /** Optional custom MusicKit JS loader (useful for testing). */
  loadSdk?: () => Promise<MusicKitNamespace>
  /** Optional custom EME probe (useful for testing). */
  probeEme?: () => Promise<EmeKeySystemSupport>
  /** Optional custom fetch implementation (useful for testing). */
  fetch?: typeof fetch
}

interface AppleMusicCatalogSongsResponse {
  data?: Array<{
    id?: string
  }>
}

/**
 * MusicProvider adapter for Apple MusicKit JS v3 and the Apple Music Catalog API.
 */
export class AppleMusicProvider implements MusicProvider {
  readonly id = 'apple-music' as const

  private readonly getDeveloperToken: () => Promise<string>
  private readonly appName: string
  private readonly appBuild: string
  private readonly defaultStorefront: string
  private readonly loadSdk: () => Promise<MusicKitNamespace>
  private readonly probeEme: () => Promise<EmeKeySystemSupport>
  private readonly fetchFn: typeof fetch

  private music: MusicKitInstance | null = null
  private configurePromise: Promise<MusicKitInstance> | null = null
  private volume = 0.8
  private readonly errorListeners = new Set<(error: Error) => void>()
  private readonly boundMediaErrorListener = (event: unknown) => {
    const errEvent = event as MusicKitErrorEvent | undefined
    const detail =
      errEvent?.errorDescription ?? errEvent?.message ?? errEvent?.errorCode ?? 'MusicKit playback error'
    this.emitError(String(detail))
  }

  constructor(options: AppleMusicProviderOptions) {
    this.getDeveloperToken = options.getDeveloperToken
    this.appName = options.appName ?? 'XRift Music Player'
    this.appBuild = options.appBuild ?? '0.1.0'
    this.defaultStorefront = options.defaultStorefront ?? 'us'
    this.loadSdk = options.loadSdk ?? (() => loadMusicKitSdk())
    this.probeEme = options.probeEme ?? (() => probeEmeSupport())
    this.fetchFn = bindFetch(options.fetch)
  }

  private emitError(message: string): void {
    const err = new Error(message)
    for (const listener of this.errorListeners) {
      listener(err)
    }
  }

  onError(listener: (error: Error) => void): () => void {
    this.errorListeners.add(listener)
    return () => {
      this.errorListeners.delete(listener)
    }
  }

  async authorize(): Promise<void> {
    const music = await this.ensureConfigured()
    await music.authorize()
  }

  async activate(): Promise<void> {
    await this.ensureConfigured()
  }

  async isAvailable(): Promise<ProviderAvailability> {
    const eme = await this.probeEme().catch(() => ({
      widevine: false,
      fairplay: false,
      playready: false,
      anySupported: false,
      secureContext: false,
    }))
    const emeSupported = eme.widevine || eme.fairplay

    let music: MusicKitInstance
    try {
      music = await this.ensureConfigured()
    } catch (error) {
      return {
        available: false,
        authorized: false,
        emeSupported,
        playbackMode: 'none',
        reason: error instanceof Error ? error.message : 'MusicKit configuration failed',
      }
    }

    if (!music.isAuthorized) {
      return {
        available: false,
        authorized: false,
        emeSupported,
        playbackMode: 'none',
        reason: 'Apple Music user authorization is required',
      }
    }

    if (!emeSupported) {
      return {
        available: false,
        authorized: true,
        emeSupported: false,
        playbackMode: 'preview',
        reason: 'Neither Widevine nor FairPlay EME is supported (full playback unavailable)',
      }
    }

    return {
      available: true,
      authorized: true,
      emeSupported: true,
      playbackMode: 'full',
    }
  }

  async resolve(track: TrackRef): Promise<string | null> {
    if (track.providerIds?.['apple-music']) {
      return track.providerIds['apple-music']
    }

    if (track.sourceUrl) {
      const fromUrl = extractAppleMusicSongId(track.sourceUrl)
      if (fromUrl) return fromUrl
    }

    const isrc = track.isrc ? normalizeIsrc(track.isrc) : null
    if (!isrc) return null

    const developerToken = await this.getDeveloperToken()
    const storefront = (this.music?.storefrontId || this.defaultStorefront).toLowerCase()
    const headers: Record<string, string> = {
      Authorization: `Bearer ${developerToken}`,
    }
    if (this.music?.musicUserToken) {
      headers['Music-User-Token'] = this.music.musicUserToken
    }

    const url = `${APPLE_MUSIC_API_BASE}/catalog/${encodeURIComponent(storefront)}/songs?filter[isrc]=${encodeURIComponent(isrc)}`
    const response = await this.fetchFn(url, { headers })

    if (!response.ok) {
      throw new Error(`Apple Music ISRC lookup failed (${response.status} ${response.statusText})`)
    }

    const data = (await response.json()) as AppleMusicCatalogSongsResponse
    const songId = data.data?.[0]?.id
    return typeof songId === 'string' && songId.length > 0 ? songId : null
  }

  async play(providerTrackId: string, positionMs: number): Promise<void> {
    const music = await this.ensureConfigured()
    music.volume = this.volume
    const startSec = Math.max(0, Number.isFinite(positionMs) ? positionMs : 0) / 1000

    await music.setQueue({
      song: providerTrackId,
      startTime: startSec,
      startPlaying: true,
    })

    if (startSec > 0 && Math.abs((music.currentPlaybackTime ?? 0) - startSec) > 1.5) {
      await music.seekToTime(startSec).catch(() => {})
    }
  }

  async pause(): Promise<void> {
    if (!this.music) return
    await this.music.pause()
  }

  async resume(): Promise<void> {
    const music = await this.ensureConfigured()
    await music.play()
  }

  async seek(positionMs: number): Promise<void> {
    const music = await this.ensureConfigured()
    const sec = Math.max(0, Number.isFinite(positionMs) ? positionMs : 0) / 1000
    await music.seekToTime(sec)
  }

  async getPositionMs(): Promise<number> {
    if (!this.music) return 0
    const sec = this.music.currentPlaybackTime
    if (typeof sec !== 'number' || !Number.isFinite(sec)) return 0
    return Math.max(0, Math.round(sec * 1000))
  }

  async setVolume(volume: number): Promise<void> {
    if (!Number.isFinite(volume)) return
    this.volume = Math.min(1, Math.max(0, volume))
    if (this.music) {
      this.music.volume = this.volume
    }
  }

  async dispose(): Promise<void> {
    this.configurePromise = null
    if (this.music) {
      this.music.removeEventListener?.('mediaPlaybackError', this.boundMediaErrorListener)
      await (this.music.stop?.() ?? this.music.pause()).catch(() => {})
      this.music = null
    }
    this.errorListeners.clear()
  }

  private async ensureConfigured(): Promise<MusicKitInstance> {
    if (this.music) return this.music
    if (this.configurePromise) return this.configurePromise

    this.configurePromise = (async () => {
      const [mk, developerToken] = await Promise.all([this.loadSdk(), this.getDeveloperToken()])
      if (!developerToken || developerToken.trim().length === 0) {
        throw new Error('Apple Music developer token is empty')
      }
      const instance = await mk.configure({
        developerToken,
        app: {
          name: this.appName,
          build: this.appBuild,
        },
      })
      instance.volume = this.volume
      instance.addEventListener?.('mediaPlaybackError', this.boundMediaErrorListener)
      this.music = instance
      return instance
    })().finally(() => {
      this.configurePromise = null
    })

    return this.configurePromise
  }
}
