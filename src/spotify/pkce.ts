import { bindFetch } from '../internal/fetch.js'
import type { SpotifyTokenResponse } from './types.js'

export const DEFAULT_SPOTIFY_SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-modify-playback-state',
  'user-read-playback-state',
] as const

const SPOTIFY_AUTH_URL = 'https://accounts.spotify.com/authorize'
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token'
const PKCE_CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function generateRandomVerifier(length = 64): string {
  const cryptoObj = globalThis.crypto
  if (!cryptoObj?.getRandomValues) {
    throw new Error('Web Crypto getRandomValues is required to generate a PKCE verifier')
  }
  const random = new Uint8Array(length)
  cryptoObj.getRandomValues(random)
  let verifier = ''
  for (let i = 0; i < random.length; i++) {
    verifier += PKCE_CHARSET[random[i]! % PKCE_CHARSET.length]!
  }
  return verifier
}

/**
 * Generates an OAuth 2.0 PKCE code verifier and S256 code challenge using Web Crypto.
 */
export async function generatePkcePair(length = 64): Promise<{
  verifier: string
  challenge: string
}> {
  const cryptoObj = globalThis.crypto
  if (!cryptoObj?.subtle) {
    throw new Error('Web Crypto subtle.digest is required to generate a PKCE challenge')
  }
  const verifier = generateRandomVerifier(length)
  const encoded = new TextEncoder().encode(verifier)
  const digest = await cryptoObj.subtle.digest('SHA-256', encoded)
  const challenge = toBase64Url(new Uint8Array(digest))
  return { verifier, challenge }
}

export interface BuildSpotifyAuthorizeUrlParams {
  clientId: string
  redirectUri: string
  codeChallenge: string
  scopes?: readonly string[]
  state?: string
  showDialog?: boolean
}

/**
 * Builds the Spotify Accounts OAuth 2.0 PKCE authorization URL.
 */
export function buildSpotifyAuthorizeUrl(params: BuildSpotifyAuthorizeUrlParams): string {
  const scopes = params.scopes ?? DEFAULT_SPOTIFY_SCOPES
  const search = new URLSearchParams({
    client_id: params.clientId,
    response_type: 'code',
    redirect_uri: params.redirectUri,
    code_challenge_method: 'S256',
    code_challenge: params.codeChallenge,
    scope: scopes.join(' '),
  })
  if (params.state) {
    search.set('state', params.state)
  }
  if (params.showDialog) {
    search.set('show_dialog', 'true')
  }
  return `${SPOTIFY_AUTH_URL}?${search.toString()}`
}

async function postTokenForm(
  body: URLSearchParams,
  fetchFn: typeof fetch,
): Promise<SpotifyTokenResponse> {
  const response = await fetchFn(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`Spotify token request failed (${response.status}): ${text || response.statusText}`)
  }

  return (await response.json()) as SpotifyTokenResponse
}

export interface ExchangeSpotifyAuthCodeParams {
  clientId: string
  code: string
  redirectUri: string
  codeVerifier: string
  fetch?: typeof fetch
}

/**
 * Exchanges an authorization code and PKCE verifier for Spotify access/refresh tokens.
 */
export async function exchangeSpotifyAuthCode(
  params: ExchangeSpotifyAuthCodeParams,
): Promise<SpotifyTokenResponse> {
  const fetchFn = bindFetch(params.fetch)
  const body = new URLSearchParams({
    client_id: params.clientId,
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  })
  return postTokenForm(body, fetchFn)
}

export interface RefreshSpotifyAccessTokenParams {
  clientId: string
  refreshToken: string
  fetch?: typeof fetch
}

/**
 * Refreshes an expired Spotify access token using a PKCE refresh token.
 */
export async function refreshSpotifyAccessToken(
  params: RefreshSpotifyAccessTokenParams,
): Promise<SpotifyTokenResponse> {
  const fetchFn = bindFetch(params.fetch)
  const body = new URLSearchParams({
    client_id: params.clientId,
    grant_type: 'refresh_token',
    refresh_token: params.refreshToken,
  })
  return postTokenForm(body, fetchFn)
}
