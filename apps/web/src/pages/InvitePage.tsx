import { useMutation, useQuery } from '@tanstack/react-query';
import { MailOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { useMe } from '@/auth/auth';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/misc';
import { ApiError, api } from '@/lib/api';

export function InvitePage() {
  const { t } = useTranslation();
  const { token = '' } = useParams();
  const { data: me } = useMe();
  const navigate = useNavigate();
  const preview = useQuery({ queryKey: ['invite', token], queryFn: () => api.invitePreview(token), retry: false });
  const by = preview.data?.invitedBy;
  const accept = useMutation({
    mutationFn: () => api.acceptInvite(token),
    onSuccess: (p) => navigate(`/p/${p.id}`, { replace: true }),
  });
  const err = accept.error;
  return (
    <div className="flex min-h-full flex-col">
      <AppHeader user={me ?? null} />
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-6 text-center shadow-card sm:p-8">
          <MailOpen className="mx-auto size-10 text-primary" />
          <h1 className="mt-4 text-lg font-semibold">{t('invite.title')}</h1>
          <p className="mt-2 text-sm text-fg-muted">{t('invite.description')}</p>
          {preview.data && (
            <p className="mt-4 rounded-lg bg-surface-2 px-3 py-2 text-sm">
              {t('invite.projectInfo', {
                name: preview.data.projectName,
                by: typeof by === 'string' ? by : (by?.name ?? '—'),
                role: t(`roles.${preview.data.role}`),
              })}
            </p>
          )}
          {preview.error && !err && (
            <p className="mt-4 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{t('errors.invite_invalid')}</p>
          )}
          {err && (
            <p className="mt-4 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
              {err instanceof ApiError ? t(`errors.${err.code}`, { defaultValue: err.message }) : String(err)}
            </p>
          )}
          <Button variant="primary" size="lg" className="mt-6 w-full" onClick={() => accept.mutate()} disabled={accept.isPending || !!preview.error}>
            {accept.isPending && <Spinner />}
            {t('invite.accept')}
          </Button>
        </div>
      </main>
    </div>
  );
}
