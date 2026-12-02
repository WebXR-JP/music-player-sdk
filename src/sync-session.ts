import {
  createSystemClock,
  DEFAULT_MAX_CLOCK_UNCERTAINTY_MS,
  isClockTrustworthy,
} from './clock.js'
import { NullProvider } from './null-provider.js'
import {
  CachingTrackResolver,
  CompositeTrackResolver,
  createProviderNativeResolver,
} from './resolver.js'
import {
  computeExpectedPositionMs,
  decideSyncAction,
  INITIAL_SHARED_STATE,
  shouldAcceptRemoteState,
} from './sync-math.js'
import { isSameTrack, parseTrackInput } from './track.js'
import type {
  Clock,
  DriftMeasurement,
  FallbackReason,
  MusicProvider,
  PlaybackStatus,
  ProviderId,
  SessionSnapshot,
  SharedPlaybackState,
  TrackRef,
  TrackResolver,
  Transport,
} from './types.js'

export interface SyncSessionOptions {
  provider: MusicProvider
  transport: Transport
  clock?: Clock
  /** Optional external cross-service resolver (e.g. Odesli) tried before provider.resolve. */
  resolver?: TrackResolver
  /** Fallback metadata-only provider used when primary provider or track resolution fails. */
  fallbackProvider?: MusicProvider
  /** Unique client identifier used as equal-revision tie-breaker. Auto-generated if omitted. */
  clientId?: string
  /** Interval (ms) between drift checks while playing. Default: 3000. */
  driftCheckIntervalMs?: number
  /** Drift threshold (ms) above which SyncSession triggers a seek. Default: 750. */
  driftThresholdMs?: number
  /** Minimum cooldown (ms) between corrective seeks. Default: 4000. */
  seekCooldownMs?: number
  /** Optional constant seek lead compensation (ms) added to target seek position. Default: 0. */
  seekCompensationMs?: number
  /** Maximum clock uncertainty (ms) considered trustworthy for corrective seeks. Default: 300. */
  maxClockUncertaintyMs?: number
  /** Initial local playback volume [0, 1]. Default: 0.8. */
  initialVolume?: number
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 0.8
  return Math.min(1, Math.max(0, value))
}

function generateClientId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `client-${Math.random().toString(36).slice(2, 11)}`
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Coordinates synchronized playback state across peers using a shared Clock, Transport,
 * MusicProvider, optional TrackResolver, and automatic fallback to NullProvider.
 */
export class SyncSession {
  private primaryProvider: MusicProvider
  private readonly fallbackProvider: MusicProvider
  private readonly ownsFallbackProvider: boolean
  private activeProvider: MusicProvider
  private readonly transport: Transport
  private readonly clock: Clock
  private readonly externalResolver: TrackResolver | undefined
  private readonly clientId: string

  private readonly driftCheckIntervalMs: number
  private readonly driftThresholdMs: number
  private readonly seekCooldownMs: number
  private readonly seekCompensationMs: number
  private readonly maxClockUncertaintyMs: number

  private cachedResolver: CachingTrackResolver
  private state: SharedPlaybackState = { ...INITIAL_SHARED_STATE }
  private status: PlaybackStatus = 'idle'
  private fallbackReason: FallbackReason | undefined
  private lastError: string | undefined
  private volume: number

  private loadedTrack: TrackRef | null = null
  private loadedProviderId: ProviderId | null = null
  private loadedProviderTrackId: string | null = null
  private lastSeekAtMs = Number.NEGATIVE_INFINITY
  private applySeq = 0
  private isApplying = false
  private disposed = false

  private readonly snapshotListeners = new Set<(snapshot: SessionSnapshot) => void>()
  private readonly driftListeners = new Set<(measurement: DriftMeasurement) => void>()
  private unsubscribeTransport: (() => void) | null = null
  private unsubscribeProviderError: (() => void) | null = null
  private driftTimer: ReturnType<typeof setInterval> | null = null
  private reconciliationPromise: Promise<void> = Promise.resolve()

  constructor(options: SyncSessionOptions) {
    this.primaryProvider = options.provider
    this.clock = options.clock ?? createSystemClock()
    this.ownsFallbackProvider = !options.fallbackProvider
    this.fallbackProvider = options.fallbackProvider ?? new NullProvider(this.clock)
    this.activeProvider = this.primaryProvider
    this.transport = options.transport
    this.externalResolver = options.resolver
    this.clientId = options.clientId ?? generateClientId()

    this.driftCheckIntervalMs = options.driftCheckIntervalMs ?? 3000
    this.driftThresholdMs = options.driftThresholdMs ?? 750
    this.seekCooldownMs = options.seekCooldownMs ?? 4000
    this.seekCompensationMs = options.seekCompensationMs ?? 0
    this.maxClockUncertaintyMs = options.maxClockUncertaintyMs ?? DEFAULT_MAX_CLOCK_UNCERTAINTY_MS
    this.volume = clampVolume(options.initialVolume ?? 0.8)

    this.cachedResolver = this.buildResolverFor(this.primaryProvider)
    this.subscribeProviderErrors(this.primaryProvider)

    this.unsubscribeTransport = this.transport.subscribe((incoming) => {
      void this.handleRemoteState(incoming)
    })

    if (this.driftCheckIntervalMs > 0) {
      this.driftTimer = setInterval(() => {
        void this.checkDriftNow()
      }, this.driftCheckIntervalMs)
    }

    const initialState = this.transport.getInitialState?.()
    if (initialState && shouldAcceptRemoteState(this.state, initialState)) {
      this.state = initialState
      this.reconciliationPromise = this.enqueueApply(initialState, false)
    }
  }

  private buildResolverFor(provider: MusicProvider): CachingTrackResolver {
    const resolvers: TrackResolver[] = []
    if (this.externalResolver) {
      resolvers.push(this.externalResolver)
    }
    resolvers.push(createProviderNativeResolver(provider))
    return new CachingTrackResolver(new CompositeTrackResolver(resolvers))
  }

  private subscribeProviderErrors(provider: MusicProvider): void {
    this.unsubscribeProviderError?.()
    this.unsubscribeProviderError =
      provider.onError?.((error) => {
        this.lastError = error.message
        this.emitSnapshot()
      }) ?? null
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error('SyncSession has been disposed')
    }
  }

  private createSnapshot(): SessionSnapshot {
    const positionMs = computeExpectedPositionMs(this.state, this.clock.now())
    return {
      state: this.state,
      status: this.status,
      activeProviderId: this.activeProvider.id,
      ...(this.fallbackReason !== undefined ? { fallbackReason: this.fallbackReason } : {}),
      positionMs,
      volume: this.volume,
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
    }
  }

  private emitSnapshot(): void {
    if (this.disposed) return
    const snapshot = this.createSnapshot()
    for (const listener of this.snapshotListeners) {
      listener(snapshot)
    }
  }

  /**
   * Starts playing a track from `positionMs` (default 0) and broadcasts the new room state.
   */
  async play(track: TrackRef | string, positionMs = 0): Promise<void> {
    this.assertNotDisposed()
    if (this.activeProvider === this.fallbackProvider && this.primaryProvider !== this.fallbackProvider) {
      this.loadedTrack = null
      this.loadedProviderId = null
      this.loadedProviderTrackId = null
    }
    const normalizedTrack = parseTrackInput(track)
    const startPos = Math.max(0, Number.isFinite(positionMs) ? positionMs : 0)
    const now = this.clock.now()
    const nextState: SharedPlaybackState = {
      track: normalizedTrack,
      playing: true,
      startedAt: now - startPos,
      pausedAtMs: startPos,
      revision: this.state.revision + 1,
      updatedBy: this.clientId,
    }
    await this.commitLocalState(nextState)
  }

  /**
   * Pauses room playback at the current shared-clock position and broadcasts the state.
   */
  async pause(): Promise<void> {
    this.assertNotDisposed()
    if (!this.state.track || !this.state.playing) return

    const pausedAtMs = computeExpectedPositionMs(this.state, this.clock.now())
    const nextState: SharedPlaybackState = {
      ...this.state,
      playing: false,
      pausedAtMs,
      revision: this.state.revision + 1,
      updatedBy: this.clientId,
    }
    await this.commitLocalState(nextState)
  }

  /**
   * Resumes room playback from the current paused position and broadcasts the state.
   */
  async resume(): Promise<void> {
    this.assertNotDisposed()
    if (!this.state.track || this.state.playing) return

    const resumePos = Math.max(0, this.state.pausedAtMs)
    const nextState: SharedPlaybackState = {
      ...this.state,
      playing: true,
      startedAt: this.clock.now() - resumePos,
      revision: this.state.revision + 1,
      updatedBy: this.clientId,
    }
    await this.commitLocalState(nextState)
  }

  /**
   * Seeks room playback to `positionMs` and broadcasts the updated anchor state.
   */
  async seek(positionMs: number): Promise<void> {
    this.assertNotDisposed()
    if (!this.state.track) return

    const rawPos = Math.max(0, Number.isFinite(positionMs) ? positionMs : 0)
    const duration = this.state.track.durationMs
    const clampedPos =
      typeof duration === 'number' && Number.isFinite(duration) && duration > 0
        ? Math.min(rawPos, duration)
        : rawPos

    const now = this.clock.now()
    const nextState: SharedPlaybackState = {
      ...this.state,
      startedAt: this.state.playing ? now - clampedPos : this.state.startedAt,
      pausedAtMs: clampedPos,
      revision: this.state.revision + 1,
      updatedBy: this.clientId,
    }
    await this.commitLocalState(nextState)
  }

  /**
   * Stops playback, clears the active track, and broadcasts idle room state.
   */
  async stop(): Promise<void> {
    this.assertNotDisposed()
    const nextState: SharedPlaybackState = {
      track: null,
      playing: false,
      startedAt: 0,
      pausedAtMs: 0,
      revision: this.state.revision + 1,
      updatedBy: this.clientId,
    }
    await this.commitLocalState(nextState)
  }

  /**
   * Adjusts local playback volume in `[0, 1]` without broadcasting over Transport.
   */
  async setVolume(volume: number): Promise<void> {
    this.assertNotDisposed()
    this.volume = clampVolume(volume)
    await this.activeProvider.setVolume(this.volume).catch(() => {})
    this.emitSnapshot()
  }

  /**
   * Forwards user-gesture activation (e.g. Spotify `activateElement`) to the primary provider.
   */
  async activate(): Promise<void> {
    this.assertNotDisposed()
    await this.primaryProvider.activate?.()
  }

  /**
   * Replaces the primary MusicProvider at runtime (e.g. after the user signs in) and reconciles current room state.
   */
  async setProvider(provider: MusicProvider): Promise<void> {
    this.assertNotDisposed()
    const previous = this.primaryProvider
    if (previous === provider) return

    this.primaryProvider = provider
    this.cachedResolver = this.buildResolverFor(provider)
    this.subscribeProviderErrors(provider)

    this.loadedTrack = null
    this.loadedProviderId = null
    this.loadedProviderTrackId = null

    await previous.pause().catch(() => {})
    if (previous !== this.fallbackProvider) {
      await previous.dispose().catch(() => {})
    }

    await this.enqueueApply(this.state, false)
  }

  /**
   * Returns a point-in-time snapshot of the session state.
   */
  getSnapshot(): SessionSnapshot {
    return this.createSnapshot()
  }

  /**
   * Subscribes to SessionSnapshot changes. Returns an unsubscribe function.
   */
  subscribe(listener: (snapshot: SessionSnapshot) => void): () => void {
    this.snapshotListeners.add(listener)
    return () => {
      this.snapshotListeners.delete(listener)
    }
  }

  /**
   * Subscribes to drift telemetry measurements. Returns an unsubscribe function.
   */
  onDrift(listener: (measurement: DriftMeasurement) => void): () => void {
    this.driftListeners.add(listener)
    return () => {
      this.driftListeners.delete(listener)
    }
  }

  /**
   * Runs one drift check immediately if playback is active. Returns the measurement or `null`.
   */
  async checkDriftNow(): Promise<DriftMeasurement | null> {
    if (this.disposed || this.isApplying) return null
    if (!this.state.track || !this.state.playing) return null
    if (this.status !== 'playing' && this.status !== 'fallback') return null

    const nowMs = this.clock.now()
    const expectedMs = computeExpectedPositionMs(this.state, nowMs)
    let actualMs: number
    try {
      actualMs = await this.activeProvider.getPositionMs()
    } catch {
      return null
    }

    if (this.disposed || this.isApplying || !this.state.playing || !this.state.track) {
      return null
    }

    const decision = decideSyncAction({
      expectedMs,
      actualMs,
      driftThresholdMs: this.driftThresholdMs,
      clockTrustworthy: isClockTrustworthy(this.clock, this.maxClockUncertaintyMs),
      cooldownElapsed: nowMs - this.lastSeekAtMs >= this.seekCooldownMs,
      durationMs: this.state.track.durationMs,
      seekCompensationMs: this.seekCompensationMs,
    })

    const measurement: DriftMeasurement = {
      expectedMs,
      actualMs,
      driftMs: decision.driftMs,
      action: decision.type,
      ...(decision.type === 'none' ? { reason: decision.reason } : {}),
      timestampMs: nowMs,
    }

    for (const listener of this.driftListeners) {
      listener(measurement)
    }

    if (decision.type === 'seek') {
      this.lastSeekAtMs = nowMs
      await this.activeProvider.seek(decision.targetMs).catch((error) => {
        this.lastError = toErrorMessage(error)
      })
    } else if (decision.type === 'ended') {
      await this.activeProvider.pause().catch(() => {})
      this.state = {
        ...this.state,
        playing: false,
        pausedAtMs: this.state.track.durationMs ?? expectedMs,
      }
      this.status = 'paused'
      this.emitSnapshot()
    }

    return measurement
  }

  /**
   * Releases timers, transport subscription, and providers.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.applySeq += 1

    if (this.driftTimer !== null) {
      clearInterval(this.driftTimer)
      this.driftTimer = null
    }

    this.unsubscribeTransport?.()
    this.unsubscribeTransport = null
    this.unsubscribeProviderError?.()
    this.unsubscribeProviderError = null

    this.snapshotListeners.clear()
    this.driftListeners.clear()

    await this.primaryProvider.dispose().catch(() => {})
    if (this.ownsFallbackProvider && this.fallbackProvider !== this.primaryProvider) {
      await this.fallbackProvider.dispose().catch(() => {})
    }
  }

  private async commitLocalState(nextState: SharedPlaybackState): Promise<void> {
    const wasPlaying = this.state.playing
    this.state = nextState
    this.transport.send(nextState)
    await this.enqueueApply(nextState, wasPlaying)
  }

  private async handleRemoteState(incoming: SharedPlaybackState): Promise<void> {
    if (this.disposed) return
    if (!shouldAcceptRemoteState(this.state, incoming)) return

    const wasPlaying = this.state.playing
    this.state = incoming
    await this.enqueueApply(incoming, wasPlaying)
  }

  private enqueueApply(targetState: SharedPlaybackState, wasPlaying: boolean): Promise<void> {
    const seq = ++this.applySeq
    this.reconciliationPromise = this.reconciliationPromise.then(() =>
      this.applyState(targetState, wasPlaying, seq),
    )
    return this.reconciliationPromise
  }

  private isSuperseded(seq: number): boolean {
    return this.disposed || seq !== this.applySeq
  }

  private async applyState(
    targetState: SharedPlaybackState,
    wasPlaying: boolean,
    seq: number,
  ): Promise<void> {
    if (this.isSuperseded(seq)) return

    this.isApplying = true
    try {
      const track = targetState.track
      if (!track) {
        await this.activeProvider.pause().catch(() => {})
        if (this.isSuperseded(seq)) return
        this.loadedTrack = null
        this.loadedProviderId = null
        this.loadedProviderTrackId = null
        this.fallbackReason = undefined
        this.status = 'idle'
        this.emitSnapshot()
        return
      }

      const expectedMs = computeExpectedPositionMs(targetState, this.clock.now())
      const sameTrackLoaded =
        this.loadedTrack !== null &&
        this.loadedProviderTrackId !== null &&
        isSameTrack(this.loadedTrack, track) &&
        (this.loadedProviderId === this.primaryProvider.id ||
          this.loadedProviderId === this.fallbackProvider.id)

      if (sameTrackLoaded) {
        await this.reconcileSameTrack(targetState, wasPlaying, expectedMs, seq)
        return
      }

      await this.loadAndPlayTrack(track, targetState.playing, expectedMs, seq)
    } finally {
      this.isApplying = false
    }
  }

  private async reconcileSameTrack(
    targetState: SharedPlaybackState,
    wasPlaying: boolean,
    expectedMs: number,
    seq: number,
  ): Promise<void> {
    const provider = this.activeProvider
    const usingFallback =
      provider === this.fallbackProvider && this.primaryProvider !== this.fallbackProvider

    if (!targetState.playing) {
      if (wasPlaying) {
        await provider.pause().catch(() => {})
      } else {
        await provider.seek(expectedMs).catch(() => {})
      }
      if (this.isSuperseded(seq)) return
      this.status = usingFallback ? 'fallback' : 'paused'
      this.emitSnapshot()
      return
    }

    if (!wasPlaying) {
      try {
        if (provider.resume) {
          await provider.resume()
          const actualMs = await provider.getPositionMs().catch(() => expectedMs)
          if (this.isSuperseded(seq)) return
          if (Math.abs(expectedMs - actualMs) >= this.driftThresholdMs) {
            this.lastSeekAtMs = this.clock.now()
            await provider.seek(expectedMs).catch(() => {})
          }
        } else if (this.loadedProviderTrackId) {
          await provider.play(this.loadedProviderTrackId, expectedMs)
        }
      } catch (error) {
        if (this.isSuperseded(seq)) return
        this.lastError = toErrorMessage(error)
        if (!usingFallback) {
          await this.activateFallback(targetState.track!, true, expectedMs, 'playback-error', seq)
        } else {
          this.status = 'error'
          this.emitSnapshot()
        }
        return
      }
      if (this.isSuperseded(seq)) return
      await provider.setVolume(this.volume).catch(() => {})
      this.status = usingFallback ? 'fallback' : 'playing'
      this.emitSnapshot()
      return
    }

    const actualMs = await provider.getPositionMs().catch(() => expectedMs)
    if (this.isSuperseded(seq)) return
    if (Math.abs(expectedMs - actualMs) >= this.driftThresholdMs) {
      this.lastSeekAtMs = this.clock.now()
      await provider.seek(expectedMs).catch((error) => {
        this.lastError = toErrorMessage(error)
      })
    }
    this.status = usingFallback ? 'fallback' : 'playing'
    this.emitSnapshot()
  }

  private async loadAndPlayTrack(
    track: TrackRef,
    shouldPlay: boolean,
    expectedMs: number,
    seq: number,
  ): Promise<void> {
    this.status = 'loading'
    this.lastError = undefined
    this.fallbackReason = undefined
    this.emitSnapshot()

    const primaryAttempt = await this.tryResolvePrimary(track)
    if (this.isSuperseded(seq)) return

    if (primaryAttempt.trackId) {
      try {
        if (this.activeProvider !== this.primaryProvider) {
          await this.activeProvider.pause().catch(() => {})
        }
        this.activeProvider = this.primaryProvider
        await this.primaryProvider.setVolume(this.volume).catch(() => {})
        await this.primaryProvider.play(primaryAttempt.trackId, expectedMs)
        if (!shouldPlay) {
          await this.primaryProvider.pause().catch(() => {})
        }
        if (this.isSuperseded(seq)) return

        this.loadedTrack = track
        this.loadedProviderId = this.primaryProvider.id
        this.loadedProviderTrackId = primaryAttempt.trackId
        this.fallbackReason = undefined
        this.lastSeekAtMs = this.clock.now()
        this.status = shouldPlay ? 'playing' : 'paused'
        this.emitSnapshot()
        return
      } catch (error) {
        if (this.isSuperseded(seq)) return
        this.lastError = toErrorMessage(error)
        await this.activateFallback(track, shouldPlay, expectedMs, 'playback-error', seq)
        return
      }
    }

    await this.activateFallback(
      track,
      shouldPlay,
      expectedMs,
      primaryAttempt.failureReason ?? 'track-unresolvable',
      seq,
    )
  }

  private async tryResolvePrimary(track: TrackRef): Promise<{
    trackId: string | null
    failureReason?: FallbackReason
  }> {
    try {
      const availability = await this.primaryProvider.isAvailable()
      if (!availability.available) {
        if (availability.reason) this.lastError = availability.reason
        return { trackId: null, failureReason: 'provider-unavailable' }
      }
    } catch (error) {
      this.lastError = toErrorMessage(error)
      return { trackId: null, failureReason: 'provider-unavailable' }
    }

    const directId = track.providerIds?.[this.primaryProvider.id]
    if (directId) {
      return { trackId: directId }
    }

    try {
      const resolvedId = await this.cachedResolver.resolve(track, this.primaryProvider.id)
      if (!resolvedId) {
        return { trackId: null, failureReason: 'track-unresolvable' }
      }
      return { trackId: resolvedId }
    } catch (error) {
      this.lastError = toErrorMessage(error)
      return { trackId: null, failureReason: 'track-unresolvable' }
    }
  }

  private async activateFallback(
    track: TrackRef,
    shouldPlay: boolean,
    expectedMs: number,
    reason: FallbackReason,
    seq: number,
  ): Promise<void> {
    if (this.isSuperseded(seq)) return

    if (
      this.activeProvider !== this.fallbackProvider &&
      this.loadedProviderId === this.activeProvider.id
    ) {
      await this.activeProvider.pause().catch(() => {})
    }
    this.activeProvider = this.fallbackProvider
    this.fallbackReason = reason

    const fallbackTrackId = (await this.fallbackProvider.resolve(track).catch(() => null)) ?? 'null-track'
    if (this.isSuperseded(seq)) return

    await this.fallbackProvider.setVolume(this.volume).catch(() => {})
    await this.fallbackProvider.play(fallbackTrackId, expectedMs)
    if (!shouldPlay) {
      await this.fallbackProvider.pause().catch(() => {})
    }
    if (this.isSuperseded(seq)) return

    this.loadedTrack = track
    this.loadedProviderId = this.fallbackProvider.id
    this.loadedProviderTrackId = fallbackTrackId
    this.status = 'fallback'
    this.emitSnapshot()
  }
}
