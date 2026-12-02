import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { defineConfig, type Plugin } from 'vite'

const __dirname = dirname(fileURLToPath(import.meta.url))

interface PocSharedState {
  track: Record<string, unknown> | null
  playing: boolean
  startedAt: number
  pausedAtMs: number
  revision: number
  updatedBy?: string
}

interface RoomChannel {
  state: PocSharedState | null
  clients: Set<ServerResponse>
}

function isValidSharedState(value: unknown): value is PocSharedState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const obj = value as Record<string, unknown>
  if (obj.track !== null && (typeof obj.track !== 'object' || Array.isArray(obj.track))) {
    return false
  }
  return (
    typeof obj.playing === 'boolean' &&
    typeof obj.startedAt === 'number' &&
    Number.isFinite(obj.startedAt) &&
    typeof obj.pausedAtMs === 'number' &&
    Number.isFinite(obj.pausedAtMs) &&
    typeof obj.revision === 'number' &&
    Number.isFinite(obj.revision)
  )
}

function shouldAccept(current: PocSharedState | null, incoming: PocSharedState): boolean {
  if (!current) return true
  if (incoming.revision > current.revision) return true
  if (incoming.revision < current.revision) return false
  if (
    typeof incoming.updatedBy === 'string' &&
    typeof current.updatedBy === 'string' &&
    incoming.updatedBy !== current.updatedBy
  ) {
    return incoming.updatedBy > current.updatedBy
  }
  return false
}

function readJsonBody(req: IncomingMessage, maxBytes = 65536): Promise<unknown> {
  return new Promise((resolveBody, rejectBody) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBytes) {
        rejectBody(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolveBody(JSON.parse(text))
      } catch (err) {
        rejectBody(err)
      }
    })
    req.on('error', rejectBody)
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

function pocSyncRelayPlugin(): Plugin {
  const rooms = new Map<string, RoomChannel>()

  const getRoom = (name: string): RoomChannel => {
    let room = rooms.get(name)
    if (!room) {
      room = { state: null, clients: new Set() }
      rooms.set(name, room)
    }
    return room
  }

  return {
    name: 'poc-sync-relay',
    configureServer(server) {
      const heartbeat = setInterval(() => {
        for (const room of rooms.values()) {
          for (const client of room.clients) {
            client.write(': ping\n\n')
          }
        }
      }, 20_000)

      server.httpServer?.once('close', () => {
        clearInterval(heartbeat)
        for (const room of rooms.values()) {
          for (const client of room.clients) {
            client.end()
          }
          room.clients.clear()
        }
      })

      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/__poc/')) {
          return next()
        }

        const parsedUrl = new URL(req.url, 'https://localhost')
        const roomName = (parsedUrl.searchParams.get('room') || 'default').slice(0, 64)

        if (parsedUrl.pathname === '/__poc/time' && req.method === 'GET') {
          return sendJson(res, 200, { serverTimeMs: Date.now() })
        }

        if (parsedUrl.pathname === '/__poc/events' && req.method === 'GET') {
          const room = getRoom(roomName)
          res.statusCode = 200
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
          res.setHeader('Cache-Control', 'no-cache, no-transform')
          res.setHeader('Connection', 'keep-alive')
          res.flushHeaders?.()

          room.clients.add(res)
          if (room.state) {
            res.write(`event: state\ndata: ${JSON.stringify(room.state)}\n\n`)
          } else {
            res.write(': connected\n\n')
          }

          req.on('close', () => {
            room.clients.delete(res)
          })
          return
        }

        if (parsedUrl.pathname === '/__poc/state' && req.method === 'POST') {
          try {
            const body = await readJsonBody(req)
            if (!isValidSharedState(body)) {
              return sendJson(res, 400, { error: 'Invalid SharedPlaybackState payload' })
            }
            const room = getRoom(roomName)
            const accepted = shouldAccept(room.state, body)
            if (accepted) {
              room.state = body
              const frame = `event: state\ndata: ${JSON.stringify(body)}\n\n`
              for (const client of room.clients) {
                client.write(frame)
              }
            }
            return sendJson(res, 200, { accepted, state: room.state })
          } catch (error) {
            return sendJson(res, 400, {
              error: error instanceof Error ? error.message : 'Bad request',
            })
          }
        }

        if (parsedUrl.pathname === '/__poc/odesli' && req.method === 'GET') {
          const target = new URL('https://api.song.link/v1-alpha.1/links')
          for (const key of ['url', 'platform', 'type', 'id', 'userCountry', 'key']) {
            const val = parsedUrl.searchParams.get(key)
            if (val) target.searchParams.set(key, val)
          }
          if (!target.searchParams.has('key') && process.env.ODESLI_API_KEY) {
            target.searchParams.set('key', process.env.ODESLI_API_KEY)
          }
          try {
            const upstream = await fetch(target.toString())
            const text = await upstream.text()
            res.statusCode = upstream.status
            res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json')
            res.end(text)
          } catch (error) {
            sendJson(res, 502, {
              error: error instanceof Error ? error.message : 'Upstream Odesli request failed',
            })
          }
          return
        }

        return sendJson(res, 404, { error: 'Not found' })
      })
    },
  }
}

export default defineConfig({
  root: __dirname,
  plugins: [basicSsl(), pocSyncRelayPlugin()],
  resolve: {
    alias: {
      '@webxr-jp/music-player-sdk/spotify': resolve(__dirname, '../src/spotify/index.ts'),
      '@webxr-jp/music-player-sdk/apple-music': resolve(__dirname, '../src/apple-music/index.ts'),
      '@webxr-jp/music-player-sdk/odesli': resolve(__dirname, '../src/odesli/index.ts'),
      '@webxr-jp/music-player-sdk': resolve(__dirname, '../src/index.ts'),
    },
  },
  server: {
    host: true,
    port: 5179,
  },
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
  },
})
