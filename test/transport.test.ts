import { describe, expect, it, vi } from 'vitest'
import {
  createMemoryTransport,
  createStateStoreTransport,
  isSharedPlaybackState,
} from '../src/transport.js'
import type { SharedPlaybackState } from '../src/types.js'

describe('isSharedPlaybackState', () => {
  it('validates well-formed states and rejects malformed payloads', () => {
    const valid: SharedPlaybackState = {
      track: { isrc: 'JPU902100001' },
      playing: true,
      startedAt: 1000,
      pausedAtMs: 0,
      revision: 1,
    }
    expect(isSharedPlaybackState(valid)).toBe(true)
    expect(isSharedPlaybackState({ ...valid, track: null })).toBe(true)
    expect(isSharedPlaybackState(null)).toBe(false)
    expect(isSharedPlaybackState({ ...valid, revision: Number.NaN })).toBe(false)
    expect(isSharedPlaybackState({ ...valid, playing: 'yes' })).toBe(false)
  })
})

describe('createMemoryTransport', () => {
  it('notifies subscribers on emitRemote and tracks sent states', () => {
    const initial: SharedPlaybackState = {
      track: null,
      playing: false,
      startedAt: 0,
      pausedAtMs: 0,
      revision: 1,
    }
    const transport = createMemoryTransport(initial)
    expect(transport.getInitialState?.()).toEqual(initial)

    const listener = vi.fn()
    const unsub = transport.subscribe(listener)

    const remote: SharedPlaybackState = {
      track: { isrc: 'JPU902100001' },
      playing: true,
      startedAt: 500,
      pausedAtMs: 0,
      revision: 2,
    }
    transport.emitRemote(remote)
    expect(listener).toHaveBeenCalledWith(remote)

    unsub()
    transport.send({ ...remote, revision: 3 })
    expect(transport.getLastSent()?.revision).toBe(3)
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('createStateStoreTransport (XRift InstanceStateContext style)', () => {
  it('adapts Map + sendState, ignores invalid payloads, and deduplicates identical revisions', () => {
    const states = new Map<string, unknown>()
    const listeners = new Set<() => void>()
    const stateId = 'xrift-music-player'

    const transport = createStateStoreTransport({
      get: () => states.get(stateId),
      set: (val) => {
        states.set(stateId, val)
        for (const l of listeners) l()
      },
      subscribe: (onChange) => {
        listeners.add(onChange)
        return () => listeners.delete(onChange)
      },
    })

    const received: SharedPlaybackState[] = []
    transport.subscribe((s) => received.push(s))

    // Malformed state ignored
    states.set(stateId, { garbage: true })
    for (const l of listeners) l()
    expect(received).toHaveLength(0)

    // Valid remote update delivered once
    const remote: SharedPlaybackState = {
      track: { isrc: 'JPU902100001' },
      playing: true,
      startedAt: 2000,
      pausedAtMs: 0,
      revision: 1,
      updatedBy: 'host-a',
    }
    states.set(stateId, remote)
    for (const l of listeners) l()
    for (const l of listeners) l()
    expect(received).toHaveLength(1)
    expect(received[0]).toEqual(remote)

    // Local send updates store and marks revision as seen
    transport.send({ ...remote, revision: 2, updatedBy: 'host-b' })
    expect(states.get(stateId)).toMatchObject({ revision: 2 })
    expect(received).toHaveLength(1)
  })
})
