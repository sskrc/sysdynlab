import http from 'node:http';
import https from 'node:https';
import * as client from 'openid-client';
import type { Config, OidcProviderConfig } from '../config';
import { signToken, verifyToken } from '../lib/crypto';
import { HttpError } from '../lib/errors';

export const OIDC_COOKIE = 'sdl_oidc';
const STATE_TTL_S = 10 * 60;

export interface OidcState {
  p: string; // provider id
  s: string; // state
  n: string; // nonce
  v: string; // PKCE verifier
  r: string; // returnTo
  exp: number;
}

export interface OidcClaims {
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  /** profile picture URL (https only) */
  picture: string | null;
}

type Logger = { warn: (obj: unknown, msg?: string) => void; info: (obj: unknown, msg?: string) => void };

/**
 * fetch() replacement that sends requests for `publicOrigin` to `internalOrigin`
 * while keeping the public Host header (Node's fetch does not allow overriding Host).
 */
function rewritingFetch(publicOrigin: URL, internalOrigin: URL): client.CustomFetch {
  return (url, options) => {
    const target = new URL(url);
    if (target.origin !== publicOrigin.origin) return fetch(url, options as RequestInit);
    target.protocol = internalOrigin.protocol;
    target.host = internalOrigin.host;
    const mod = target.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = {
      ...options.headers,
      host: publicOrigin.host,
      'x-forwarded-host': publicOrigin.host,
      'x-forwarded-proto': publicOrigin.protocol.replace(':', ''),
    };
    let body: Buffer | undefined;
    const b = options.body;
    if (typeof b === 'string') body = Buffer.from(b);
    else if (b instanceof URLSearchParams) body = Buffer.from(b.toString());
    else if (b instanceof Uint8Array) body = Buffer.from(b);
    else if (b instanceof ArrayBuffer) body = Buffer.from(new Uint8Array(b));
    if (body) headers['content-length'] = String(body.length);
    return new Promise<Response>((resolve, reject) => {
      const req = mod.request(
        target,
        { method: options.method, headers, signal: options.signal, servername: publicOrigin.hostname },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('error', reject);
          res.on('end', () => {
            const h = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
              if (Array.isArray(v)) v.forEach((x) => h.append(k, x));
              else if (v != null) h.set(k, String(v));
            }
            const status = res.statusCode ?? 500;
            const noBody = status === 204 || status === 304 || options.method === 'HEAD';
            resolve(new Response(noBody ? null : Buffer.concat(chunks), { status, statusText: res.statusMessage, headers: h }));
          });
        },
      );
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  };
}

export class OidcManager {
  private configs = new Map<string, Promise<client.Configuration>>();

  constructor(
    private readonly config: Config,
    private readonly log: Logger,
  ) {}

  get providers(): { id: string; name: string }[] {
    return this.config.oidcProviders.map((p) => ({ id: p.id, name: p.name }));
  }

  provider(id: string): OidcProviderConfig {
    const p = this.config.oidcProviders.find((x) => x.id === id);
    if (!p) throw new HttpError(404, 'oidc_provider_not_found', `Unknown identity provider "${id}"`);
    return p;
  }

  redirectUri(id: string): string {
    return `${this.config.publicUrl}/api/auth/oidc/${encodeURIComponent(id)}/callback`;
  }

  /** Discovery is lazy and cached; a failure is retried on the next attempt. */
  async clientConfig(id: string): Promise<client.Configuration> {
    const p = this.provider(id);
    let pending = this.configs.get(id);
    if (!pending) {
      pending = this.discover(p);
      this.configs.set(id, pending);
      pending.catch((err) => {
        this.configs.delete(id);
        this.log.warn({ err: (err as Error).message, provider: id }, 'OIDC discovery failed');
      });
    }
    return pending;
  }

  private async discover(p: OidcProviderConfig): Promise<client.Configuration> {
    const issuer = new URL(p.issuer);
    const insecure = issuer.protocol === 'http:' || (p.internalUrl ? new URL(p.internalUrl).protocol === 'http:' : false);
    const options: client.DiscoveryRequestOptions = {
      execute: insecure ? [client.allowInsecureRequests] : [],
      timeout: 15,
    };
    if (p.internalUrl) options[client.customFetch] = rewritingFetch(issuer, new URL(p.internalUrl));
    const auth = p.clientSecret ? client.ClientSecretPost(p.clientSecret) : client.None();
    const cfg = await client.discovery(issuer, p.clientId, p.clientSecret ? { client_secret: p.clientSecret } : undefined, auth, options);
    this.log.info({ provider: p.id, issuer: p.issuer }, 'OIDC provider discovered');
    return cfg;
  }

  /** Returns the IdP authorization URL and the signed state cookie value. */
  async beginLogin(id: string, returnTo: string): Promise<{ url: string; cookie: string }> {
    const p = this.provider(id);
    const cfg = await this.clientConfig(id);
    const verifier = client.randomPKCECodeVerifier();
    const challenge = await client.calculatePKCECodeChallenge(verifier);
    const state = client.randomState();
    const nonce = client.randomNonce();
    const url = client.buildAuthorizationUrl(cfg, {
      redirect_uri: this.redirectUri(id),
      scope: p.scopes ?? 'openid email profile',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    const payload: OidcState = { p: id, s: state, n: nonce, v: verifier, r: returnTo, exp: Math.floor(Date.now() / 1000) + STATE_TTL_S };
    return { url: url.href, cookie: signToken(this.config.sessionSecret, 'oidc', payload) };
  }

  readState(cookie: string | undefined): OidcState | null {
    return verifyToken<OidcState>(this.config.sessionSecret, 'oidc', cookie);
  }

  /** Exchanges the authorization code (the callback URL incl. query) for verified claims. */
  async finishLogin(id: string, state: OidcState, callbackUrl: URL): Promise<OidcClaims> {
    const p = this.provider(id);
    const cfg = await this.clientConfig(id);
    const tokens = await client.authorizationCodeGrant(cfg, callbackUrl, {
      pkceCodeVerifier: state.v,
      expectedState: state.s,
      expectedNonce: state.n,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims?.sub) throw new HttpError(400, 'oidc_no_subject', 'Identity provider returned no subject');
    let info: Record<string, unknown> = { ...claims };
    // Some providers only put email/name into userinfo.
    if ((!info.email || !info.name) && tokens.access_token) {
      try {
        const ui = await client.fetchUserInfo(cfg, tokens.access_token, claims.sub);
        info = { ...ui, ...info, email: info.email ?? ui.email, name: info.name ?? ui.name };
      } catch (err) {
        this.log.warn({ err: (err as Error).message, provider: id }, 'OIDC userinfo request failed');
      }
    }
    const email = typeof info.email === 'string' && info.email.includes('@') ? info.email.trim().toLowerCase() : null;
    const verifiedClaim = info.email_verified === true || info.email_verified === 'true';
    const name =
      (typeof info.name === 'string' && info.name.trim()) ||
      [info.given_name, info.family_name].filter((x) => typeof x === 'string' && x).join(' ') ||
      (typeof info.preferred_username === 'string' && info.preferred_username) ||
      (typeof info.nickname === 'string' && info.nickname) ||
      null;
    let picture: string | null = null;
    if (typeof info.picture === 'string' && info.picture.length <= 2048) {
      try {
        if (new URL(info.picture).protocol === 'https:') picture = info.picture;
      } catch {
        // not a URL
      }
    }
    return {
      subject: String(claims.sub),
      email,
      emailVerified: !!email && (verifiedClaim || !!p.trustEmail),
      name: name || null,
      picture,
    };
  }
}
