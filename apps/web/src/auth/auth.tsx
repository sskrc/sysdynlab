import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation } from 'react-router';
import { ApiError, api, type User } from '@/lib/api';
import { LANGUAGES } from '@/i18n';
import { Spinner } from '@/components/ui/misc';

export function useMe() {
  return useQuery<User | null>({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api.me();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
    retry: (count, e) => !(e instanceof ApiError && e.status < 500) && count < 2,
  });
}

export function useAuthConfig() {
  return useQuery({ queryKey: ['auth-config'], queryFn: api.authConfig, staleTime: 5 * 60_000 });
}

export function useSetMe() {
  const qc = useQueryClient();
  return (user: User | null) => qc.setQueryData(['me'], user);
}

/** Applies the user's saved UI language once after login. */
function useUserLocale(user: User | null | undefined) {
  const { i18n } = useTranslation();
  useEffect(() => {
    if (user?.locale && LANGUAGES.some((l) => l.code === user.locale) && i18n.resolvedLanguage !== user.locale) {
      void i18n.changeLanguage(user.locale);
    }
    // only when the user changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);
}

export function FullPageSpinner() {
  return (
    <div className="flex h-full items-center justify-center text-fg-subtle">
      <Spinner className="size-6" />
    </div>
  );
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { data: user, isLoading, error } = useMe();
  const location = useLocation();
  useUserLocale(user);
  if (isLoading) return <FullPageSpinner />;
  if (error && user === undefined) return <ServerUnavailable error={error} />;
  if (!user) {
    const returnTo = location.pathname + location.search;
    return <Navigate to={`/login?returnTo=${encodeURIComponent(returnTo)}`} replace />;
  }
  return <>{children}</>;
}

function ServerUnavailable({ error }: { error: unknown }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      <div className="text-base font-semibold">{t('errors.serverUnavailable')}</div>
      <div className="text-sm text-fg-muted">{error instanceof Error ? error.message : String(error)}</div>
    </div>
  );
}
