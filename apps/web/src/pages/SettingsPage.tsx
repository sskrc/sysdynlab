import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, KeyRound, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { useAuthConfig, useMe } from '@/auth/auth';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Avatar, Badge, SegmentedControl, Switch } from '@/components/ui/misc';
import { ApiError, api } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { LANGUAGES } from '@/i18n';
import { cn, relativeTime } from '@/lib/utils';
import { AiIntegrationSection } from './AiIntegrationSection';

const COLORS = ['#2563eb', '#7c3aed', '#db2777', '#dc2626', '#ea580c', '#d97706', '#16a34a', '#0891b2', '#0f766e', '#475569'];

export function SettingsPage() {
  const { t, i18n } = useTranslation();
  const { data: me } = useMe();
  const { data: authConfig } = useAuthConfig();
  const qc = useQueryClient();
  const [theme, setTheme] = useTheme();
  const [name, setName] = useState(me?.name ?? '');
  const [color, setColor] = useState(me?.color ?? COLORS[0]);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  /** a token created on this page (shown once, and filled into the AI snippets) */
  const [createdToken, setCreatedToken] = useState<string | null>(null);

  const saveProfile = useMutation({
    mutationFn: () => api.updateMe({ name: name.trim(), color }),
    onSuccess: (u) => {
      qc.setQueryData(['me'], u);
      toast.success(t('settings.saved'));
    },
  });
  const changePassword = useMutation({
    mutationFn: () => api.changePassword(newPassword, me?.hasPassword ? currentPassword : undefined),
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
      toast.success(t('settings.passwordChanged'));
    },
    onError: (e) =>
      toast.error(e instanceof ApiError ? t(`errors.${e.code}`, { defaultValue: e.message }) : String(e)),
  });
  const changeLanguage = async (code: string) => {
    await i18n.changeLanguage(code);
    const u = await api.updateMe({ locale: code }).catch(() => null);
    if (u) qc.setQueryData(['me'], u);
  };

  if (!me) return null;
  return (
    <div className="flex min-h-full flex-col">
      <AppHeader user={me} />
      <main className="mx-auto w-full max-w-2xl flex-1 px-6 py-8">
        <Link to="/" className="mb-4 inline-flex items-center gap-1 text-sm text-fg-muted hover:text-fg">
          <ArrowLeft className="size-4" />
          {t('nav.backToProjects')}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t('settings.title')}</h1>

        <section className="mt-6 rounded-2xl border border-border bg-surface p-6 shadow-card">
          <h2 className="font-semibold">{t('settings.profile')}</h2>
          <div className="mt-4 flex items-center gap-4">
            <Avatar name={name || me.email} color={color} src={me.avatarUrl} size={52} />
            <div className="flex flex-wrap gap-1.5">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={cn('flex size-6 items-center justify-center rounded-full text-white', color === c && 'ring-2 ring-offset-2 ring-[var(--ring)]')}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                  aria-label={c}
                >
                  {color === c && <Check className="size-3.5" />}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label={t('auth.name')}>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label={t('auth.email')}>
              <Input value={me.email} disabled />
            </Field>
          </div>
          {me.providers.length > 0 && (
            <p className="mt-3 text-xs text-fg-muted">{t('settings.linked', {
                providers: me.providers.map((id) => authConfig?.oidc.find((p) => p.id === id)?.name ?? id).join(', '),
              })}</p>
          )}
          <div className="mt-4 flex justify-end">
            <Button variant="primary" onClick={() => saveProfile.mutate()} disabled={!name.trim() || saveProfile.isPending}>
              {t('common.save')}
            </Button>
          </div>
        </section>

        <section className="mt-6 rounded-2xl border border-border bg-surface p-6 shadow-card">
          <h2 className="font-semibold">{t('settings.preferences')}</h2>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm">{t('common.language')}</span>
            <SegmentedControl
              value={(i18n.resolvedLanguage ?? 'en') as string}
              onChange={(v) => void changeLanguage(v)}
              options={LANGUAGES.map((l) => ({ value: l.code, label: l.label }))}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm">{t('settings.theme')}</span>
            <SegmentedControl
              value={theme}
              onChange={setTheme}
              options={[
                { value: 'light', label: t('settings.light') },
                { value: 'dark', label: t('settings.dark') },
              ]}
            />
          </div>
        </section>

        <section className="mt-6 rounded-2xl border border-border bg-surface p-6 shadow-card">
          <h2 className="font-semibold">{me.hasPassword ? t('settings.changePassword') : t('settings.setPassword')}</h2>
          {!me.hasPassword && <p className="mt-1 text-sm text-fg-muted">{t('settings.setPasswordHint')}</p>}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {me.hasPassword && (
              <Field label={t('settings.currentPassword')}>
                <Input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" />
              </Field>
            )}
            <Field label={t('settings.newPassword')} hint={t('auth.passwordHint')}>
              <Input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" minLength={8} />
            </Field>
          </div>
          <div className="mt-4 flex justify-end">
            <Button
              variant="primary"
              onClick={() => changePassword.mutate()}
              disabled={newPassword.length < 8 || changePassword.isPending}
            >
              {t('common.save')}
            </Button>
          </div>
        </section>
        <ApiTokensSection created={createdToken} onCreated={setCreatedToken} />
        <AiIntegrationSection token={createdToken} />
      </main>
    </div>
  );
}

function ApiTokensSection({ created, onCreated }: { created: string | null; onCreated: (token: string) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const tokens = useQuery({ queryKey: ['api-tokens'], queryFn: api.apiTokens });
  const [name, setName] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const create = useMutation({
    mutationFn: () => api.createApiToken(name.trim(), { readOnly }),
    onSuccess: (r) => {
      onCreated(r.token);
      setName('');
      setReadOnly(false);
      void qc.invalidateQueries({ queryKey: ['api-tokens'] });
    },
    onError: (e) => toast.error(e instanceof ApiError ? t(`errors.${e.code}`, { defaultValue: e.message }) : String(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteApiToken(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['api-tokens'] }),
  });
  const locale = i18n.resolvedLanguage ?? 'en';
  return (
    <section className="mt-6 rounded-2xl border border-border bg-surface p-6 shadow-card">
      <h2 className="font-semibold">{t('settings.apiTokens')}</h2>
      <p className="mt-1 text-sm text-fg-muted">{t('settings.apiTokensHint')}</p>
      <form
        className="mt-4 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
      >
        <Input className="min-w-48 flex-1" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('settings.tokenName')} />
        <label className="flex items-center gap-2 text-sm" title={t('settings.readOnlyTokenHint')}>
          <Switch checked={readOnly} onCheckedChange={setReadOnly} aria-label={t('settings.readOnlyToken')} />
          {t('settings.readOnlyToken')}
        </label>
        <Button type="submit" variant="outline" disabled={!name.trim() || create.isPending}>
          <KeyRound />
          {t('settings.createToken')}
        </Button>
      </form>
      {created && (
        <div className="mt-3 rounded-lg border border-warning bg-warning-soft p-3 text-sm">
          <div className="font-medium">{t('settings.tokenCreated')}</div>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-surface px-2 py-1 font-mono text-xs">{created}</code>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void navigator.clipboard?.writeText(created);
                toast.success(t('settings.copied'));
              }}
            >
              <Copy />
            </Button>
          </div>
        </div>
      )}
      {!!tokens.data?.length && (
        <div className="mt-4 divide-y divide-border rounded-xl border border-border">
          {tokens.data.map((tok) => (
            <div key={tok.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
              <KeyRound className="size-4 text-fg-subtle" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium">{tok.name}</span>
                  {tok.readOnly && <Badge>{t('settings.readOnlyBadge')}</Badge>}
                </div>
                <div className="text-xs text-fg-muted">
                  <code>{tok.prefix}…</code> · {t('settings.tokenCreatedAt', { when: relativeTime(tok.createdAt, locale) })}
                  {tok.lastUsedAt && ` · ${t('settings.tokenLastUsed', { when: relativeTime(tok.lastUsedAt, locale) })}`}
                </div>
              </div>
              <Button size="icon-sm" variant="ghost" onClick={() => remove.mutate(tok.id)} aria-label={t('common.delete')}>
                <Trash2 />
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
