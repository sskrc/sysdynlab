import { FileUp } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/misc';
import { useEditor } from '../session/hooks';
import { acceptedExtensions, importModelFile, type ImportResult } from '../io/importers';
import { useUI } from '../state/uiStore';

/** Replaces the current project's model with an imported .mdl / .json file. */
export function ImportIntoDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const fileRef = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<(ImportResult & { name: string }) | null>(null);

  const pick = async (f: File) => {
    try {
      setResult({ ...(await importModelFile(f)), name: f.name });
    } catch (e) {
      toast.error(t('projects.importFailed'), { description: e instanceof Error ? e.message : String(e) });
    }
  };
  const apply = () => {
    if (!result) return;
    actions.replaceModel(result.model);
    const first = Object.values(result.model.views).sort((a, b) => a.order - b.order)[0];
    useUI.setState({ viewports: {}, selection: [] });
    if (first) useUI.getState().setView(first.id);
    setResult(null);
    onOpenChange(false);
    toast.success(t('io.imported'));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setResult(null);
        onOpenChange(o);
      }}
      title={t('io.importInto')}
      description={t('io.importIntoHint')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" disabled={!result} onClick={apply}>
            {t('io.replaceModel')}
          </Button>
        </>
      }
    >
      <input
        ref={fileRef}
        type="file"
        accept={acceptedExtensions()}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void pick(f);
        }}
      />
      <button
        onClick={() => fileRef.current?.click()}
        className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-border-strong px-4 py-8 text-sm text-fg-muted hover:bg-surface-2"
      >
        <FileUp className="size-6" />
        {result ? result.name : t('io.chooseFile')}
      </button>
      {result && (
        <div className="mt-4 space-y-2 text-sm">
          <div className="flex gap-2">
            <Badge>{t('projects.countVariables', { count: Object.keys(result.model.variables).length })}</Badge>
            <Badge>{t('projects.countViews', { count: Object.keys(result.model.views).length })}</Badge>
          </div>
          {result.warnings.length > 0 && (
            <ul className="scrollbar-thin max-h-40 space-y-1 overflow-auto rounded-lg border border-border bg-surface-2 p-2 text-xs">
              {result.warnings.map((w, i) => (
                <li key={i}>
                  {w.line ? <span className="text-fg-subtle">L{w.line}: </span> : null}
                  {w.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Dialog>
  );
}
