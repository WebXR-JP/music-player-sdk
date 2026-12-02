import type { SharedPlaybackState, TrackRef, Transport } from './types.js'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidTrackRef(value: unknown): value is TrackRef {
  if (!isPlainObject(value)) return false
  if (value.isrc !== undefined && typeof value.isrc !== 'string') return false
  if (value.sourceUrl !== undefined && typeof value.sourceUrl !== 'string') return false
  if (value.title !== undefined && typeof value.title !== 'string') return false
  if (value.artist !== undefined && typeof value.artist !== 'string') return false
  if (value.artworkUrl !== undefined && typeof value.artworkUrl !== 'string') return false
  if (
    value.durationMs !== undefined &&
    (typeof value.durationMs !== 'number' || !Number.isFinite(value.durationMs))
  ) {
    return false
  }
  if (value.providerIds !== undefined) {
    if (!isPlainObject(value.providerIds)) return false
    for (const val of Object.values(value.providerIds)) {
      if (val !== undefined && typeof val !== 'string') return false
    }
  }
  return true
}

/**
 * Runtime type guard validating a SharedPlaybackState payload received over a network/storage channel.
 */
export function isSharedPlaybackState(value: unknown): value is SharedPlaybackState {
  if (!isPlainObject(value)) return false
  if (value.track !== null && !isValidTrackRef(value.track)) return false
  if (typeof value.playing !== 'boolean') return false
  if (typeof value.startedAt !== 'number' || !Number.isFinite(value.startedAt)) return false
  if (typeof value.pausedAtMs !== 'number' || !Number.isFinite(value.pausedAtMs)) return false
  if (typeof value.revision !== 'number' || !Number.isFinite(value.revision)) return false
  if (value.updatedBy !== undefined && typeof value.updatedBy !== 'string') return false
  return true
}

export interface MemoryTransport extends Transport {
  emitRemote(state: SharedPlaybackState): void
  getLastSent(): SharedPlaybackState | null
}

/**
 * In-memory Transport for unit tests and single-instance sessions.
 */
export function createMemoryTransport(initialState: SharedPlaybackState | null = null): MemoryTransport {
  let currentInitial = initialState
  let lastSent: SharedPlaybackState | null = null
  const listeners = new Set<(state: SharedPlaybackState) => void>()

  return {
    send(state) {
      lastSent = state
      currentInitial = state
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getInitialState() {
      return currentInitial
    },
    emitRemote(state) {
      currentInitial = state
      for (const listener of listeners) {
        listener(state)
      }
    },
    getLastSent() {
      return lastSent
    },
  }
}

export interface BroadcastChannelTransport extends Transport {
  dispose(): void
}

/**
 * Multi-tab Transport backed by the browser `BroadcastChannel` API.
 * Falls back to a no-op local transport when `BroadcastChannel` is unavailable.
 */
export function createBroadcastChannelTransport(channelName: string): BroadcastChannelTransport {
  const listeners = new Set<(state: SharedPlaybackState) => void>()
  let lastState: SharedPlaybackState | null = null

  const channel =
    typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(channelName) : null

  if (channel) {
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (!isSharedPlaybackState(event.data)) return
      lastState = event.data
      for (const listener of listeners) {
        listener(event.data)
      }
    }
  }

  return {
    send(state) {
      lastState = state
      channel?.postMessage(state)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getInitialState() {
      return lastState
    },
    dispose() {
      listeners.clear()
      channel?.close()
    },
  }
}

/**
 * Generic reactive state-store adapter (directly compatible with XRift's `InstanceStateContext`:
 * `get: () => states.get(stateId)`, `set: (v) => sendState(stateId, v)`).
 */
export interface StateStoreAdapter {
  get(): unknown
  set(value: SharedPlaybackState): void
  subscribe(onChange: () => void): () => void
}

/**
 * Creates a Transport backed by a key-value shared state store such as XRift's `InstanceStateContext`.
 * Validates incoming values with {@link isSharedPlaybackState} and deduplicates unchanged revisions.
 */
export function createStateStoreTransport(adapter: StateStoreAdapter): Transport {
  let lastSeenRevision = -1
  let lastSeenUpdatedBy: string | undefined

  const readValid = (): SharedPlaybackState | null => {
    const raw = adapter.get()
    return isSharedPlaybackState(raw) ? raw : null
  }

  return {
    send(state) {
      lastSeenRevision = state.revision
      lastSeenUpdatedBy = state.updatedBy
      adapter.set(state)
    },
    subscribe(listener) {
      return adapter.subscribe(() => {
        const next = readValid()
        if (!next) return
        if (next.revision === lastSeenRevision && next.updatedBy === lastSeenUpdatedBy) {
          return
        }
        lastSeenRevision = next.revision
        lastSeenUpdatedBy = next.updatedBy
        listener(next)
      })
    },
    getInitialState() {
      const initial = readValid()
      if (initial) {
        lastSeenRevision = initial.revision
        lastSeenUpdatedBy = initial.updatedBy
      }
      return initial
    },
  }
}
