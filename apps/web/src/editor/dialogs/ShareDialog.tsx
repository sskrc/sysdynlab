import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Link2, Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useMe } from '@/auth/auth';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Avatar, Badge, Spinner } from '@/components/ui/misc';
import { Select } from '@/components/ui/select';
import { ApiError, api, type Role } from '@/lib/api';
import { relativeTime } from '@/lib/utils';
import { useEditor } from '../session/hooks';

export function ShareDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const { project } = useEditor();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const isOwner = project.role === 'owner';
  const members = useQuery({ queryKey: ['members', project.id], queryFn: () => api.members(project.id), enabled: open });
  const invites = useQuery({ queryKey: ['invites', project.id], queryFn: () => api.invites(project.id), enabled: open && isOwner });
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [linkRole, setLinkRole] = useState<Role>('editor');
  const [copied, setCopied] = useState<string | null>(null);

  const errMsg = (e: unknown) => (e instanceof ApiError ? t(`errors.${e.code}`, { defaultValue: e.message }) : String(e));

  const add = useMutation({
    mutationFn: () => api.addMember(project.id, email.trim(), role),
    onSuccess: () => {
      setEmail('');
      void qc.invalidateQueries({ queryKey: ['members', project.id] });
      toast.success(t('share.added'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const update = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) => api.updateMember(project.id, userId, role),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['members', project.id] }),
    onError: (e) => toast.error(errMsg(e)),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.removeMember(project.id, userId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['members', project.id] }),
    onError: (e) => toast.error(errMsg(e)),
  });
  const createInvite = useMutation({
    mutationFn: () => api.createInvite(project.id, linkRole),
    onSuccess: (inv) => {
      void qc.invalidateQueries({ queryKey: ['invites', project.id] });
      void copyLink(inv.token);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const deleteInvite = useMutation({
    mutationFn: (token: string) => api.deleteInvite(project.id, token),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['invites', project.id] }),
  });

  const copyLink = async (token: string) => {
    const url = `${location.origin}/invite/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(token);
      setTimeout(() => setCopied(null), 1500);
      toast.success(t('share.linkCopied'));
    } catch {
      window.prompt(t('share.copyManually'), url);
    }
  };

  const roleOptions = [
    { value: 'editor' as Role, label: t('roles.editor') },
    { value: 'viewer' as Role, label: t('roles.viewer') },
  ];
  const locale = i18n.resolvedLanguage ?? 'en';

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('share.title', { name: project.name })} description={t('share.description')} size="lg">
      <div className="space-y-6">
        {isOwner && (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (email.trim()) add.mutate();
            }}
          >
            <Input
              data-autofocus
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('share.emailPlaceholder')}
              className="min-w-48 flex-1"
            />
            <Select value={role} onValueChange={setRole} options={roleOptions} className="w-32" />
            <Button type="submit" variant="primary" disabled={!email.trim() || add.isPending}>
              {add.isPending ? <Spinner /> : <UserPlus />}
              {t('share.invite')}
            </Button>
          </form>
        )}

        <section>
          <h3 className="mb-2 text-xs font-medium tracking-wide text-fg-subtle uppercase">{t('share.members')}</h3>
          <div className="divide-y divide-border rounded-xl border border-border">
            {members.isLoading && (
              <div className="flex justify-center p-4">
                <Spinner />
              </div>
            )}
            {members.data?.map((m) => (
              <div key={m.userId} className="flex items-center gap-3 px-3 py-2.5">
                <Avatar name={m.name || m.email} color={m.color} src={m.avatarUrl} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">
                    {m.name}
                    {m.userId === me?.id && <span className="ml-1.5 text-xs font-normal text-fg-subtle">({t('share.you')})</span>}
                  </div>
                  <div className="truncate text-xs text-fg-muted">{m.email}</div>
                </div>
                {m.role === 'owner' ? (
                  <Badge tone="primary">{t('roles.owner')}</Badge>
                ) : isOwner ? (
                  <>
                    <Select
                      size="sm"
                      value={m.role}
                      onValueChange={(r) => update.mutate({ userId: m.userId, role: r })}
                      options={roleOptions}
                      className="w-28"
                    />
                    <Button variant="ghost" size="icon-sm" onClick={() => remove.mutate(m.userId)} aria-label={t('share.remove')}>
                      <Trash2 />
                    </Button>
                  </>
                ) : (
                  <Badge>{t(`roles.${m.role}`)}</Badge>
                )}
              </div>
            ))}
          </div>
        </section>

        {isOwner && (
          <section>
            <h3 className="mb-2 text-xs font-medium tracking-wide text-fg-subtle uppercase">{t('share.links')}</h3>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-fg-muted">{t('share.linkRole')}</span>
              <Select value={linkRole} onValueChange={setLinkRole} options={roleOptions} className="w-32" size="sm" />
              <Button variant="outline" size="sm" onClick={() => createInvite.mutate()} disabled={createInvite.isPending}>
                <Link2 />
                {t('share.createLink')}
              </Button>
            </div>
            {!!invites.data?.length && (
              <div className="mt-3 divide-y divide-border rounded-xl border border-border">
                {invites.data.map((inv) => (
                  <div key={inv.token} className="flex items-center gap-2 px-3 py-2 text-sm">
                    <Link2 className="size-4 text-fg-subtle" />
                    <code className="min-w-0 flex-1 truncate text-xs text-fg-muted">
                      {location.origin}/invite/{inv.token}
                    </code>
                    <Badge>{t(`roles.${inv.role}`)}</Badge>
                    <span className="hidden text-xs text-fg-subtle sm:inline">
                      {t('share.expires', { when: relativeTime(inv.expiresAt, locale) })}
                    </span>
                    <Button variant="ghost" size="icon-sm" onClick={() => void copyLink(inv.token)} aria-label={t('share.copy')}>
                      {copied === inv.token ? <Check /> : <Copy />}
                    </Button>
                    <Button variant="ghost" size="icon-sm" onClick={() => deleteInvite.mutate(inv.token)} aria-label={t('common.delete')}>
                      <Trash2 />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
