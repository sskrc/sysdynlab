import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Download, History, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { api } from '@/lib/api';
import { downloadText, relativeTime, safeFilename } from '@/lib/utils';
import { useEditor, useSessionState } from '../session/hooks';

export function HistoryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const { project } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const qc = useQueryClient();
  const [label, setLabel] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const snaps = useQuery({ queryKey: ['snapshots', project.id], queryFn: () => api.snapshots(project.id), enabled: open });
  const create = useMutation({
    mutationFn: () => api.createSnapshot(project.id, label.trim() || new Date().toLocaleString(i18n.resolvedLanguage)),
    onSuccess: () => {
      setLabel('');
      void qc.invalidateQueries({ queryKey: ['snapshots', project.id] });
      toast.success(t('history.created'));
    },
  });
  const restore = useMutation({
    mutationFn: (sid: string) => api.restoreSnapshot(project.id, sid),
    onSuccess: () => {
      setConfirm(null);
      onOpenChange(false);
      toast.success(t('history.restored'));
    },
    onError: (e) => toast.error(String(e)),
  });
  const del = useMutation({
    mutationFn: (sid: string) => api.deleteSnapshot(project.id, sid),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['snapshots', project.id] }),
  });
  const download = async (sid: string, name: string) => {
    const model = await api.snapshotModel(project.id, sid);
    downloadText(JSON.stringify(model, null, 2), `${safeFilename(project.name)}-${safeFilename(name)}.json`, 'application/json');
  };
  const locale = i18n.resolvedLanguage ?? 'en';
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('history.title')} description={t('history.description')} size="lg">
      {!readOnly && (
        <form
          className="mb-4 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Input data-autofocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('history.labelPlaceholder')} />
          <Button type="submit" variant="primary" disabled={create.isPending}>
            {create.isPending ? <Spinner /> : <Camera />}
            {t('history.create')}
          </Button>
        </form>
      )}
      {snaps.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : !snaps.data?.length ? (
        <EmptyState icon={<History />} title={t('history.empty')} description={t('history.emptyHint')} />
      ) : (
        <div className="divide-y divide-border rounded-xl border border-border">
          {snaps.data.map((s) => (
            <div key={s.id} className="flex items-center gap-3 px-3 py-2.5">
              <History className="size-4 text-fg-subtle" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{s.label}</div>
                <div className="text-xs text-fg-muted">
                  {relativeTime(s.createdAt, locale)}
                  {s.createdBy && ` · ${s.createdBy.name}`}
                </div>
              </div>
              {confirm === s.id ? (
                <>
                  <span className="text-xs text-fg-muted">{t('history.confirmRestore')}</span>
                  <Button size="sm" variant="danger" onClick={() => restore.mutate(s.id)} disabled={restore.isPending}>
                    {t('history.restore')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                    {t('common.cancel')}
                  </Button>
                </>
              ) : (
                <>
                  <Button size="icon-sm" variant="ghost" onClick={() => void download(s.id, s.label)} aria-label={t('io.download')}>
                    <Download />
                  </Button>
                  {!readOnly && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setConfirm(s.id)}>
                        <RotateCcw />
                        {t('history.restore')}
                      </Button>
                      <Button size="icon-sm" variant="ghost" onClick={() => del.mutate(s.id)} aria-label={t('common.delete')}>
                        <Trash2 />
                      </Button>
                    </>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
