import { z } from 'zod';

const boolish = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : !['false', '0', 'no', 'off', ''].includes(v.trim().toLowerCase())));

const oidcProviderSchema = z.object({
  /** Used in URLs: /api/auth/oidc/:id/login */
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/i, 'provider id must be alphanumeric'),
  /** Button label, e.g. "Authentik" or "Google" */
  name: z.string().min(1),
  /** Browser-facing issuer URL, e.g. http://localhost:9000/application/o/sysdynlab/ */
  issuer: z.string().url(),
  clientId: z.string().min(1),
  clientSecret: z.string().optional(),
  scopes: z.string().optional(),
  /**
   * Origin through which *the server* reaches the issuer (e.g. http://authentik-server:9000
   * inside docker). Requests are rewritten to this origin and sent with the public Host header.
   */
  internalUrl: z.string().url().optional(),
  /** Trust the `email` claim even without `email_verified: true` (for linking existing accounts). */
  trustEmail: z.boolean().optional(),
});

export type OidcProviderConfig = z.infer<typeof oidcProviderSchema>;

const envSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  PUBLIC_URL: z.string().url().default('http://localhost:5173'),
  /** Additional browser origins allowed for state-changing requests (comma separated). */
  EXTRA_ORIGINS: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  PGLITE_DIR: z.string().default('./data/pglite'),
  SESSION_SECRET: z.string().optional(),
  AUTH_LOCAL: boolish.default(true),
  AUTH_REGISTRATION: boolish.default(true),
  /** sign-ups allowed per IP address and hour */
  AUTH_REGISTRATION_LIMIT: z.coerce.number().int().positive().default(20),
  OIDC_PROVIDERS: z.string().optional(),
  WEB_DIST: z.string().optional(),
  TRUST_PROXY: boolish.default(false),
  LOG_LEVEL: z.string().default('info'),
  /** Optional AI features through an AI-Router (https://github.com/sskrc/ai-router): its URL and an app token. */
  AI_ROUTER_URL: z.string().optional(),
  AI_ROUTER_TOKEN: z.string().optional(),
  /** Model (row or bundle id of GET /v1/models) of the assistant; default: the first one that can call tools. */
  AI_ROUTER_MODEL: z.string().optional(),
  /** Model of the equation predictions (a small, fast one); default: AI_ROUTER_MODEL. */
  AI_ROUTER_SUGGEST_MODEL: z.string().optional(),
  /** Predict equations while the user types (default on when the AI-Router is configured). */
  AI_SUGGEST: boolish.default(true),
  /** Requests to the AI-Router (answers and predictions of all users together) per hour: caps what the server spends. */
  AI_REQUESTS_PER_HOUR: z.coerce.number().int().positive().default(3000),
});

/** The AI-Router the optional AI features use (absent: no AI features). */
export interface AiRouterConfig {
  /** base URL without a trailing slash, e.g. http://10.0.0.5:28090 */
  url: string;
  token: string;
  model?: string;
  suggestModel?: string;
  suggest: boolean;
  /** requests of all users together per hour */
  requestsPerHour: number;
}

export interface Config {
  env: string;
  isProduction: boolean;
  port: number;
  host: string;
  publicUrl: string;
  publicOrigin: string;
  allowedOrigins: Set<string>;
  secureCookies: boolean;
  databaseUrl?: string;
  pgliteDir: string;
  sessionSecret: string;
  authLocal: boolean;
  authRegistration: boolean;
  /** sign-ups allowed per IP address and hour */
  registrationLimit: number;
  oidcProviders: OidcProviderConfig[];
  webDist?: string;
  trustProxy: boolean;
  logLevel: string;
  ai?: AiRouterConfig;
}

const DEV_SECRET = 'sysdynlab-dev-secret-change-me-0123456789abcdef';

export function loadConfig(env: Record<string, string | undefined> = process.env, warn = console.warn): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const isProduction = e.NODE_ENV === 'production';

  let sessionSecret = e.SESSION_SECRET;
  if (!sessionSecret) {
    if (isProduction) throw new Error('SESSION_SECRET is required in production');
    warn('[config] SESSION_SECRET not set — using an insecure development secret');
    sessionSecret = DEV_SECRET;
  } else if (sessionSecret.length < 32) {
    if (isProduction) throw new Error('SESSION_SECRET must be at least 32 characters');
    warn('[config] SESSION_SECRET is shorter than 32 characters');
  } else if (isProduction && (sessionSecret === DEV_SECRET || /^change-me/i.test(sessionSecret))) {
    // the value of deploy/.env.example is public: anyone could sign with it
    throw new Error('SESSION_SECRET is still the example value: generate one with `openssl rand -base64 48`');
  }

  let oidcProviders: OidcProviderConfig[] = [];
  if (e.OIDC_PROVIDERS && e.OIDC_PROVIDERS.trim()) {
    let raw: unknown;
    try {
      raw = JSON.parse(e.OIDC_PROVIDERS);
    } catch (err) {
      throw new Error(`OIDC_PROVIDERS is not valid JSON: ${(err as Error).message}`);
    }
    const res = z.array(oidcProviderSchema).safeParse(raw);
    if (!res.success) throw new Error(`Invalid OIDC_PROVIDERS:\n${z.prettifyError(res.error)}`);
    oidcProviders = res.data;
    const ids = new Set<string>();
    for (const p of oidcProviders) {
      if (ids.has(p.id)) throw new Error(`Duplicate OIDC provider id "${p.id}"`);
      ids.add(p.id);
    }
  }

  // Alternative, compose-friendly form: OIDC_<ID>_ISSUER, OIDC_<ID>_CLIENT_ID, ...
  for (const key of Object.keys(env)) {
    const m = /^OIDC_([A-Z0-9_]+)_ISSUER$/.exec(key);
    if (!m || !env[key]?.trim()) continue;
    const prefix = `OIDC_${m[1]}_`;
    const get = (k: string) => env[prefix + k]?.trim() || undefined;
    const id = m[1]!.toLowerCase().replace(/_/g, '-');
    if (oidcProviders.some((p) => p.id === id)) throw new Error(`Duplicate OIDC provider id "${id}"`);
    const res = oidcProviderSchema.safeParse({
      id,
      name: get('NAME') ?? m[1]!.charAt(0) + m[1]!.slice(1).toLowerCase(),
      issuer: get('ISSUER'),
      clientId: get('CLIENT_ID'),
      clientSecret: get('CLIENT_SECRET'),
      scopes: get('SCOPES'),
      internalUrl: get('INTERNAL_URL'),
      trustEmail: get('TRUST_EMAIL') ? boolish.parse(get('TRUST_EMAIL')) : undefined,
    });
    if (!res.success) throw new Error(`Invalid ${prefix}* configuration:\n${z.prettifyError(res.error)}`);
    oidcProviders.push(res.data);
  }

  let ai: AiRouterConfig | undefined;
  const aiUrl = e.AI_ROUTER_URL?.trim();
  const aiToken = e.AI_ROUTER_TOKEN?.trim();
  if (aiUrl || aiToken) {
    if (!aiUrl || !aiToken) throw new Error('AI_ROUTER_URL and AI_ROUTER_TOKEN must be set together (or neither, without AI features)');
    let u: URL;
    try {
      u = new URL(aiUrl);
    } catch {
      throw new Error(`AI_ROUTER_URL is not a URL: ${aiUrl}`);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('AI_ROUTER_URL must be an http(s) URL');
    ai = {
      url: aiUrl.replace(/\/+$/, ''),
      token: aiToken,
      model: e.AI_ROUTER_MODEL?.trim() || undefined,
      suggestModel: e.AI_ROUTER_SUGGEST_MODEL?.trim() || undefined,
      suggest: e.AI_SUGGEST,
      requestsPerHour: e.AI_REQUESTS_PER_HOUR,
    };
    if (e.AUTH_LOCAL && e.AUTH_REGISTRATION) {
      warn(
        `[config] the AI features are on and anyone can sign up (AUTH_REGISTRATION): every new account can use the AI-Router, ` +
          `up to AI_REQUESTS_PER_HOUR=${e.AI_REQUESTS_PER_HOUR} requests per hour for all users together. ` +
          'Set AUTH_REGISTRATION=false if this server is not for the public.',
      );
    }
  }

  const publicUrl = e.PUBLIC_URL.replace(/\/+$/, '');
  const publicOrigin = new URL(publicUrl).origin;
  const allowedOrigins = new Set<string>([publicOrigin]);
  for (const o of (e.EXTRA_ORIGINS ?? '').split(',')) {
    const t = o.trim();
    if (t) allowedOrigins.add(new URL(t).origin);
  }

  return {
    env: e.NODE_ENV,
    isProduction,
    port: e.PORT,
    host: e.HOST,
    publicUrl,
    publicOrigin,
    allowedOrigins,
    secureCookies: publicUrl.startsWith('https:'),
    databaseUrl: e.DATABASE_URL || undefined,
    pgliteDir: e.PGLITE_DIR,
    sessionSecret,
    authLocal: e.AUTH_LOCAL,
    authRegistration: e.AUTH_REGISTRATION,
    registrationLimit: e.AUTH_REGISTRATION_LIMIT,
    oidcProviders,
    webDist: e.WEB_DIST || undefined,
    trustProxy: e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
    ...(ai ? { ai } : {}),
  };
}
