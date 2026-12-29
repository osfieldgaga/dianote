import { createRemoteJWKSet, jwtVerify } from 'jose'

export interface AuthEnv {
  /** For example "https://my-team.cloudflareaccess.com" */
  ACCESS_TEAM_DOMAIN?: string
  /** The Access application's audience tag. */
  ACCESS_AUD?: string
  /** The one address allowed in. */
  ALLOWED_EMAIL?: string
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]']
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

/**
 * True only for a signed-in request. Anything missing or misconfigured means
 * no. The local exception is removed from production builds, where Vite
 * replaces import.meta.env.DEV with false.
 */
export async function isSignedIn(request: Request, env: AuthEnv): Promise<boolean> {
  if (import.meta.env.DEV && LOCAL_HOSTS.includes(new URL(request.url).hostname)) return true

  const token = request.headers.get('Cf-Access-Jwt-Assertion')
  const { ACCESS_TEAM_DOMAIN: issuer, ACCESS_AUD: audience, ALLOWED_EMAIL: email } = env
  if (!token || !issuer || !audience || !email) return false

  let keys = keySets.get(issuer)
  if (!keys) keySets.set(issuer, (keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer))))
  try {
    const { payload } = await jwtVerify(token, keys, { issuer, audience, algorithms: ['RS256'] })
    return typeof payload.email === 'string' && payload.email.toLowerCase() === email.toLowerCase()
  } catch {
    return false
  }
}

/** Other websites must not be able to make changes using your login. */
export function isSameOrigin(request: Request): boolean {
  if (request.method === 'GET' || request.method === 'HEAD') return true
  return request.headers.get('Origin') === new URL(request.url).origin
}
