import { useMutation } from '@tanstack/react-query';
import { ArrowRight, KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { useAuthConfig, useMe, useSetMe, FullPageSpinner } from '@/auth/auth';
import { LanguageMenu, ThemeToggle } from '@/components/AppMenus';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/misc';
import { ApiError, api } from '@/lib/api';

function safeReturnTo(v: string | null): string {
  if (!v || !v.startsWith('/') || v.startsWith('//')) return '/';
  return v;
}

/** Google's multicolor "G" mark (used for the provider with id "google"). */
function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" className="size-4" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get('returnTo'));
  const { data: me, isLoading } = useMe();
  const { data: config } = useAuthConfig();
  const setMe = useSetMe();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const oidcError = params.get('error');

  const submit = useMutation({
    mutationFn: async () => {
      const r = mode === 'login' ? await api.login(email, password) : await api.register(email, password, name);
      return r.user;
    },
    onSuccess: (user) => {
      setMe(user);
      navigate(returnTo, { replace: true });
    },
  });

  if (isLoading) return <FullPageSpinner />;
  if (me) return <Navigate to={returnTo} replace />;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit.mutate();
  };

  const errorText = (() => {
    const e = submit.error;
    if (!e) return null;
    if (e instanceof ApiError) {
      const key = `errors.${e.code}`;
      return t(key, { defaultValue: e.message });
    }
    return String(e);
  })();

  const localEnabled = config?.local ?? true;
  const registrationEnabled = config?.registration ?? true;

  return (
    <div className="relative flex min-h-full flex-col bg-bg">
      <div
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          backgroundImage: 'radial-gradient(var(--canvas-dot) 1px, transparent 1px)',
          backgroundSize: '22px 22px',
          maskImage: 'radial-gradient(ellipse at center, black 30%, transparent 75%)',
        }}
      />
      <header className="relative flex items-center justify-between px-4 py-4 sm:px-6">
        <Logo />
        <div className="flex items-center gap-1">
          <LanguageMenu />
          <ThemeToggle />
        </div>
      </header>
      <main className="relative flex flex-1 items-center justify-center px-4 pb-16">
        <div className="w-full max-w-[400px]">
          <div className="mb-6 text-center">
            <h1 className="text-2xl font-semibold tracking-tight">
              {mode === 'login' ? t('auth.welcomeBack') : t('auth.createAccount')}
            </h1>
            <p className="mt-2 text-sm text-fg-muted">{t('auth.tagline')}</p>
          </div>
          <div className="rounded-2xl border border-border bg-surface p-6 shadow-card">
            {oidcError && (
              <div className="mb-4 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                {t(`errors.${oidcError}`, { defaultValue: t('errors.oidc_failed') })}
              </div>
            )}
            {config && config.oidc.length > 0 && (
              <div className="space-y-2">
                {config.oidc.map((p) => (
                  <a
                    key={p.id}
                    href={`/api/auth/oidc/${encodeURIComponent(p.id)}/login?returnTo=${encodeURIComponent(returnTo)}`}
                    className="flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-border bg-surface text-sm font-medium hover:bg-surface-2"
                  >
                    {p.id === 'google' ? <GoogleIcon /> : <KeyRound className="size-4 text-fg-muted" />}
                    {t('auth.continueWith', { provider: p.name })}
                  </a>
                ))}
                {localEnabled && (
                  <div className="flex items-center gap-3 py-2 text-xs text-fg-subtle">
                    <div className="h-px flex-1 bg-border" />
                    {t('auth.or')}
                    <div className="h-px flex-1 bg-border" />
                  </div>
                )}
              </div>
            )}
            {localEnabled && (
              <form onSubmit={onSubmit} className="space-y-4">
                {mode === 'register' && (
                  <Field label={t('auth.name')} htmlFor="name">
                    <Input id="name" value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" />
                  </Field>
                )}
                <Field label={t('auth.email')} htmlFor="email">
                  <Input
                    id="email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    autoComplete="email"
                    autoFocus
                  />
                </Field>
                <Field
                  label={t('auth.password')}
                  htmlFor="password"
                  hint={mode === 'register' ? t('auth.passwordHint') : undefined}
                >
                  <Input
                    id="password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={mode === 'register' ? 8 : undefined}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  />
                </Field>
                {errorText && <div className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{errorText}</div>}
                <Button type="submit" variant="primary" size="lg" className="w-full" disabled={submit.isPending}>
                  {submit.isPending ? <Spinner /> : <ArrowRight />}
                  {mode === 'login' ? t('auth.login') : t('auth.register')}
                </Button>
              </form>
            )}
            {!localEnabled && (!config || config.oidc.length === 0) && (
              <p className="text-sm text-fg-muted">{t('auth.noMethods')}</p>
            )}
          </div>
          {localEnabled && (mode === 'register' || registrationEnabled) && (
            <p className="mt-5 text-center text-sm text-fg-muted">
              {mode === 'login' ? t('auth.noAccount') : t('auth.haveAccount')}{' '}
              <Link
                to={`/${mode === 'login' ? 'register' : 'login'}${params.get('returnTo') ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`}
                className="font-medium text-primary hover:underline"
              >
                {mode === 'login' ? t('auth.register') : t('auth.login')}
              </Link>
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
