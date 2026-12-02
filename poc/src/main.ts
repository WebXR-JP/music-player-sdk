import {
  createMusicController,
  NullProvider,
  parseTrackInput,
  probeEmeSupport,
  SyncSession,
  type DriftMeasurement,
  type MusicController,
  type MusicProvider,
} from '@webxr-jp/music-player-sdk'
import { AppleMusicProvider } from '@webxr-jp/music-player-sdk/apple-music'
import { OdesliTrackResolver } from '@webxr-jp/music-player-sdk/odesli'
import {
  buildSpotifyAuthorizeUrl,
  exchangeSpotifyAuthCode,
  generatePkcePair,
  SpotifyProvider,
} from '@webxr-jp/music-player-sdk/spotify'
import { createPocClock, createPocTransport, type PocTransport } from './poc-transport.js'

const PKCE_STORAGE_KEY = 'poc_spotify_pkce_state'

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id)
  if (!el) throw new Error(`Missing element #${id}`)
  return el as T
}

const logOutput = $<HTMLPreElement>('log-output')
const logs: string[] = []
function appendLog(message: string): void {
  const stamp = new Date().toISOString().slice(11, 23)
  logs.unshift(`[${stamp}] ${message}`)
  if (logs.length > 80) logs.length = 80
  logOutput.textContent = logs.join('\n')
}

// 1. Clock & Environment Probe
const clock = createPocClock()

async function refreshClockUi(): Promise<void> {
  await clock.syncNow()
  const diag = clock.getDiagnostics()
  $<HTMLElement>('env-clock').textContent =
    `${Math.round(diag.offsetMs)}ms (RTT ${Number.isFinite(diag.rttMs) ? diag.rttMs.toFixed(1) : '-'}ms)`
  const badge = $<HTMLSpanElement>('clock-badge')
  badge.textContent = diag.synced
    ? `Clock: synced (±${diag.uncertainty}ms)`
    : 'Clock: unsynced'
  badge.className = `badge ${diag.synced && diag.uncertainty <= 300 ? 'ok' : 'warn'}`
}

async function refreshEnvironmentUi(): Promise<void> {
  $<HTMLElement>('env-secure').textContent = String(globalThis.isSecureContext)
  $<HTMLElement>('env-ua').textContent = navigator.userAgent

  const xrSupport =
    typeof navigator.xr?.isSessionSupported === 'function'
      ? await navigator.xr.isSessionSupported('immersive-vr').catch(() => false)
      : false
  $<HTMLElement>('env-webxr').textContent = String(xrSupport)
  if (!xrSupport) {
    $<HTMLButtonElement>('btn-enter-vr').disabled = true
  }

  const eme = await probeEmeSupport()
  $<HTMLElement>('env-widevine').textContent = String(eme.widevine)
  $<HTMLElement>('env-fairplay').textContent = String(eme.fairplay)
  $<HTMLElement>('env-playready').textContent = String(eme.playready)
}

// 2. Spotify PKCE callback check
const spClientIdInput = $<HTMLInputElement>('sp-client-id')
const spRedirectInput = $<HTMLInputElement>('sp-redirect-uri')
const spTokenInput = $<HTMLInputElement>('sp-token')
spRedirectInput.value = `${location.origin}${location.pathname}`

async function handleSpotifyPkceReturn(): Promise<void> {
  const params = new URLSearchParams(location.search)
  const code = params.get('code')
  const rawSaved = sessionStorage.getItem(PKCE_STORAGE_KEY)
  if (!code || !rawSaved) return

  try {
    const saved = JSON.parse(rawSaved) as { clientId: string; redirectUri: string; verifier: string }
    spClientIdInput.value = saved.clientId
    spRedirectInput.value = saved.redirectUri
    const tokens = await exchangeSpotifyAuthCode({
      clientId: saved.clientId,
      code,
      redirectUri: saved.redirectUri,
      codeVerifier: saved.verifier,
    })
    spTokenInput.value = tokens.access_token
    sessionStorage.removeItem(PKCE_STORAGE_KEY)
    history.replaceState({}, document.title, location.pathname)
    $<HTMLSelectElement>('provider-select').value = 'spotify'
    toggleProviderFields()
    appendLog('Spotify PKCE code exchanged for access token')
    await applySelectedProvider()
  } catch (error) {
    appendLog(`Spotify PKCE exchange failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// 3. Provider Factory & SyncSession Setup
const odesliResolver = new OdesliTrackResolver({
  baseUrl: '/__poc/odesli',
  userCountry: 'JP',
})

function buildSelectedProvider(): MusicProvider {
  const mode = $<HTMLSelectElement>('provider-select').value
  if (mode === 'spotify') {
    return new SpotifyProvider({
      getAccessToken: async () => {
        const token = spTokenInput.value.trim()
        if (!token) throw new Error('Spotify access token is empty')
        return token
      },
      onAuthorize: async () => {
        appendLog('Spotify authorize() invoked — use PKCE button if no token is present')
      },
    })
  }
  if (mode === 'apple-music') {
    return new AppleMusicProvider({
      getDeveloperToken: async () => {
        const token = $<HTMLInputElement>('am-dev-token').value.trim()
        if (!token) throw new Error('Apple Music developer token is empty')
        return token
      },
      defaultStorefront: $<HTMLInputElement>('am-storefront').value.trim() || 'jp',
    })
  }
  return new NullProvider(clock)
}

let currentTransport: PocTransport = createPocTransport($<HTMLInputElement>('room-id').value.trim() || 'poc-room-1')
let currentProvider: MusicProvider = new NullProvider(clock)
let session = new SyncSession({
  provider: currentProvider,
  transport: currentTransport,
  clock,
  resolver: odesliResolver,
  driftCheckIntervalMs: 3000,
  driftThresholdMs: 750,
})
let guestController: MusicController = createMusicController(session)

const driftSamples: DriftMeasurement[] = []
let seekCount = 0

function updateDriftStatsUi(latest?: DriftMeasurement): void {
  if (latest) {
    $<HTMLElement>('drift-positions').textContent =
      `${Math.round(latest.expectedMs)}ms / ${Math.round(latest.actualMs)}ms`
    $<HTMLElement>('drift-latest').textContent =
      `${Math.round(latest.driftMs)}ms (${latest.action}${latest.reason ? `:${latest.reason}` : ''})`
  }
  if (driftSamples.length === 0) {
    $<HTMLElement>('drift-stats').textContent = '0 / - / - / - / -'
    $<HTMLElement>('drift-seeks').textContent = String(seekCount)
    return
  }

  const absDrifts = driftSamples.map((d) => Math.abs(d.driftMs)).sort((a, b) => a - b)
  const percentile = (p: number) => absDrifts[Math.min(absDrifts.length - 1, Math.floor((absDrifts.length - 1) * p))]!
  $<HTMLElement>('drift-stats').textContent = `${absDrifts.length} / ${Math.round(absDrifts[0]!)}ms / ${Math.round(percentile(0.5))}ms / ${Math.round(percentile(0.95))}ms / ${Math.round(absDrifts[absDrifts.length - 1]!)}ms`
  $<HTMLElement>('drift-seeks').textContent = String(seekCount)
}

let lastLoggedError: string | undefined

function attachSessionListeners(targetSession: SyncSession, targetController: MusicController): void {
  const renderStates = () => {
    const snap = targetSession.getSnapshot()
    $<HTMLPreElement>('snapshot-output').textContent = JSON.stringify(snap, null, 2)
    $<HTMLPreElement>('guest-output').textContent = JSON.stringify(targetController.getState(), null, 2)
    if (snap.lastError && snap.lastError !== lastLoggedError) {
      lastLoggedError = snap.lastError
      appendLog(`Error (${snap.status}/${snap.fallbackReason ?? '-'}): ${snap.lastError}`)
    } else if (!snap.lastError) {
      lastLoggedError = undefined
    }
  }
  targetSession.subscribe(renderStates)
  targetSession.onDrift((measurement) => {
    driftSamples.push(measurement)
    if (measurement.action === 'seek') seekCount += 1
    updateDriftStatsUi(measurement)
  })
  renderStates()
}

async function applySelectedProvider(): Promise<void> {
  currentProvider = buildSelectedProvider()
  await session.setProvider(currentProvider)
  appendLog(`Switched session provider to ${currentProvider.id}`)
  if (currentProvider instanceof SpotifyProvider) {
    void currentProvider
      .connect()
      .then((deviceId) => appendLog(`Spotify SDK ready (device_id=${deviceId})`))
      .catch((error) =>
        appendLog(
          `Spotify SDK connect failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
  }
}

attachSessionListeners(session, guestController)

function toggleProviderFields(): void {
  const mode = $<HTMLSelectElement>('provider-select').value
  $<HTMLDivElement>('spotify-config').style.display = mode === 'spotify' ? 'block' : 'none'
  $<HTMLDivElement>('apple-config').style.display = mode === 'apple-music' ? 'block' : 'none'
}

$<HTMLSelectElement>('provider-select').addEventListener('change', toggleProviderFields)
toggleProviderFields()

// UI Event Handlers
$<HTMLButtonElement>('btn-resync-clock').addEventListener('click', () => void refreshClockUi())
$<HTMLButtonElement>('btn-reprobe-eme').addEventListener('click', () => void refreshEnvironmentUi())

$<HTMLButtonElement>('btn-sp-pkce').addEventListener('click', async () => {
  const clientId = spClientIdInput.value.trim()
  const redirectUri = spRedirectInput.value.trim()
  if (!clientId) {
    appendLog('Enter a Spotify Client ID first')
    return
  }
  const { verifier, challenge } = await generatePkcePair()
  sessionStorage.setItem(PKCE_STORAGE_KEY, JSON.stringify({ clientId, redirectUri, verifier }))
  location.href = buildSpotifyAuthorizeUrl({
    clientId,
    redirectUri,
    codeChallenge: challenge,
  })
})

$<HTMLButtonElement>('btn-sp-activate').addEventListener('click', async () => {
  try {
    await session.activate()
    appendLog('Provider activate() completed')
  } catch (error) {
    appendLog(`activate() failed: ${error instanceof Error ? error.message : String(error)}`)
  }
})

$<HTMLButtonElement>('btn-am-authorize').addEventListener('click', async () => {
  try {
    currentProvider = buildSelectedProvider()
    await currentProvider.authorize()
    await session.setProvider(currentProvider)
    appendLog('Apple Music authorized and bound to session')
  } catch (error) {
    appendLog(`Apple Music authorize failed: ${error instanceof Error ? error.message : String(error)}`)
  }
})

$<HTMLButtonElement>('btn-apply-provider').addEventListener('click', async () => {
  try {
    await applySelectedProvider()
  } catch (error) {
    appendLog(`setProvider failed: ${error instanceof Error ? error.message : String(error)}`)
  }
})

$<HTMLButtonElement>('btn-check-avail').addEventListener('click', async () => {
  const probeProvider = buildSelectedProvider()
  const avail = await probeProvider.isAvailable()
  $<HTMLPreElement>('avail-output').textContent = JSON.stringify(avail, null, 2)
  appendLog(`Availability (${probeProvider.id}): available=${avail.available} mode=${avail.playbackMode}`)
})

$<HTMLButtonElement>('btn-connect-room').addEventListener('click', async () => {
  const room = $<HTMLInputElement>('room-id').value.trim() || 'poc-room-1'
  await session.dispose()
  currentTransport.dispose()
  currentTransport = createPocTransport(room)
  currentProvider = buildSelectedProvider()
  session = new SyncSession({
    provider: currentProvider,
    transport: currentTransport,
    clock,
    resolver: odesliResolver,
    driftCheckIntervalMs: 3000,
    driftThresholdMs: 750,
  })
  guestController = createMusicController(session)
  attachSessionListeners(session, guestController)
  appendLog(`Connected to room "${room}"`)
})

$<HTMLButtonElement>('btn-play').addEventListener('click', async () => {
  const rawInput = $<HTMLInputElement>('track-input').value.trim()
  if (!rawInput) return
  await session.activate().catch(() => {})
  const baseTrack = parseTrackInput(rawInput)
  const title = $<HTMLInputElement>('track-title').value.trim()
  const durationVal = Number($<HTMLInputElement>('track-duration').value)
  if (title) baseTrack.title = title
  if (Number.isFinite(durationVal) && durationVal > 0) baseTrack.durationMs = durationVal

  await session.play(baseTrack)
  appendLog(`play() dispatched for ${rawInput}`)
})

$<HTMLButtonElement>('btn-pause').addEventListener('click', () => void session.pause())
$<HTMLButtonElement>('btn-resume').addEventListener('click', () => void session.resume())
$<HTMLButtonElement>('btn-stop').addEventListener('click', () => void session.stop())

const seekSlider = $<HTMLInputElement>('seek-slider')
seekSlider.addEventListener('input', () => {
  $<HTMLElement>('seek-label').textContent = `${seekSlider.value}s`
})
seekSlider.addEventListener('change', () => {
  void session.seek(Number(seekSlider.value) * 1000)
})

const volumeSlider = $<HTMLInputElement>('volume-slider')
volumeSlider.addEventListener('input', () => {
  const vol = Number(volumeSlider.value)
  $<HTMLElement>('volume-label').textContent = `${Math.round(vol * 100)}%`
  void session.setVolume(vol)
})

$<HTMLButtonElement>('btn-check-drift').addEventListener('click', () => {
  void session.checkDriftNow()
})

$<HTMLButtonElement>('btn-copy-telemetry').addEventListener('click', async () => {
  const payload = JSON.stringify(
    {
      ua: navigator.userAgent,
      clock: clock.getDiagnostics(),
      seekCount,
      samples: driftSamples,
    },
    null,
    2,
  )
  await navigator.clipboard?.writeText(payload).catch(() => {})
  appendLog(`Copied ${driftSamples.length} drift samples`)
})

$<HTMLButtonElement>('btn-reset-telemetry').addEventListener('click', () => {
  driftSamples.length = 0
  seekCount = 0
  updateDriftStatsUi()
})

// 4. WebXR Immersive Audio Test
const xrCanvas = $<HTMLCanvasElement>('xr-canvas')
const vrLog = $<HTMLPreElement>('vr-log')
const btnEnterVr = $<HTMLButtonElement>('btn-enter-vr')
const btnExitVr = $<HTMLButtonElement>('btn-exit-vr')
let activeXrSession: XRSessionLike | null = null

function logVr(line: string): void {
  vrLog.textContent = `[${new Date().toISOString().slice(11, 23)}] ${line}\n${vrLog.textContent}`
}

btnEnterVr.addEventListener('click', async () => {
  if (!navigator.xr) {
    logVr('navigator.xr not available')
    return
  }
  try {
    const gl = (xrCanvas.getContext('webgl2', { xrCompatible: true }) ??
      xrCanvas.getContext('webgl', { xrCompatible: true })) as
      | WebGL2RenderingContext
      | WebGLRenderingContext
      | null
    if (!gl) {
      logVr('WebGL context creation failed')
      return
    }
    const xrSession = await navigator.xr.requestSession('immersive-vr')
    activeXrSession = xrSession
    btnEnterVr.disabled = true
    btnExitVr.disabled = false
    logVr('Entered immersive-vr session — trigger select to toggle play/pause')

    await xrSession.updateRenderState({ baseLayer: new XRWebGLLayer(xrSession, gl) })
    const refSpace = await xrSession.requestReferenceSpace('local')

    xrSession.addEventListener('select', () => {
      const current = guestController.getState()
      if (current.playing) {
        void guestController.pause()
        logVr('VR select -> guestController.pause()')
      } else {
        void guestController.resume()
        logVr('VR select -> guestController.resume()')
      }
    })

    xrSession.addEventListener('end', () => {
      activeXrSession = null
      btnEnterVr.disabled = false
      btnExitVr.disabled = true
      logVr('Exited immersive-vr session')
    })

    const onFrame = (_time: number, frame: XRFrameLike) => {
      if (!activeXrSession) return
      const pose = frame.getViewerPose(refSpace)
      const layer = activeXrSession.renderState.baseLayer
      if (pose && layer) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer)
        const playing = guestController.getState().playing
        gl.clearColor(0.06, playing ? 0.35 : 0.12, playing ? 0.16 : 0.38, 1.0)
        gl.clear(gl.COLOR_BUFFER_BIT)
      }
      activeXrSession.requestAnimationFrame(onFrame)
    }
    xrSession.requestAnimationFrame(onFrame)
  } catch (error) {
    logVr(`Failed to enter VR: ${error instanceof Error ? error.message : String(error)}`)
  }
})

btnExitVr.addEventListener('click', async () => {
  await activeXrSession?.end()
})

// Boot sequence
void handleSpotifyPkceReturn().then(async () => {
  await Promise.all([refreshClockUi(), refreshEnvironmentUi()])
  appendLog('PoC ready')
})
