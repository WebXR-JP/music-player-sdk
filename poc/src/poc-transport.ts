import { isSharedPlaybackState, type Clock, type SharedPlaybackState, type Transport } from '@webxr-jp/music-player-sdk'

export interface PocClock extends Clock {
  syncNow(): Promise<void>
  getDiagnostics(): {
    offsetMs: number
    rttMs: number
    synced: boolean
    uncertainty: number
  }
  dispose(): void
}

/**
 * Creates an RTT-compensated shared clock synchronized against the PoC server's `/__poc/time`.
 */
export function createPocClock(baseUrl = ''): PocClock {
  let offsetMs = 0
  let rttMs = Number.POSITIVE_INFINITY
  let synced = false
  let uncertainty = Number.POSITIVE_INFINITY
  let disposed = false

  const syncNow = async (): Promise<void> => {
    let bestRtt = Number.POSITIVE_INFINITY
    let bestOffset = offsetMs

    for (let i = 0; i < 5; i++) {
      if (disposed) return
      const t0 = performance.now()
      const localMidBefore = Date.now()
      try {
        const res = await fetch(`${baseUrl}/__poc/time`, { cache: 'no-store' })
        if (!res.ok) continue
        const t1 = performance.now()
        const rtt = t1 - t0
        const data = (await res.json()) as { serverTimeMs?: number }
        if (typeof data.serverTimeMs !== 'number' || !Number.isFinite(data.serverTimeMs)) {
          continue
        }
        const localMid = localMidBefore + rtt / 2
        if (rtt < bestRtt) {
          bestRtt = rtt
          bestOffset = data.serverTimeMs - localMid
        }
      } catch {
        // Ignore transient probe failures
      }
    }

    if (Number.isFinite(bestRtt)) {
      offsetMs = bestOffset
      rttMs = bestRtt
      synced = true
      uncertainty = Math.max(5, Math.round(bestRtt / 2))
    }
  }

  const timer = setInterval(() => {
    void syncNow()
  }, 30_000)

  return {
    now: () => Date.now() + offsetMs,
    get synced() {
      return synced
    },
    get uncertainty() {
      return uncertainty
    },
    syncNow,
    getDiagnostics() {
      return { offsetMs, rttMs, synced, uncertainty }
    },
    dispose() {
      disposed = true
      clearInterval(timer)
    },
  }
}

export interface PocTransport extends Transport {
  dispose(): void
}

/**
 * Creates a room-scoped SSE + POST Transport backed by the PoC Vite relay plugin.
 */
export function createPocTransport(room: string, baseUrl = ''): PocTransport {
  const listeners = new Set<(state: SharedPlaybackState) => void>()
  let latest: SharedPlaybackState | null = null
  const encodedRoom = encodeURIComponent(room)
  const source = new EventSource(`${baseUrl}/__poc/events?room=${encodedRoom}`)

  source.addEventListener('state', (event) => {
    try {
      const parsed = JSON.parse((event as MessageEvent<string>).data) as unknown
      if (!isSharedPlaybackState(parsed)) return
      latest = parsed
      for (const listener of listeners) {
        listener(parsed)
      }
    } catch {
      // Ignore malformed SSE frame
    }
  })

  return {
    send(state) {
      latest = state
      void fetch(`${baseUrl}/__poc/state?room=${encodedRoom}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state),
      }).catch(() => {})
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getInitialState() {
      return latest
    },
    dispose() {
      listeners.clear()
      source.close()
    },
  }
}
