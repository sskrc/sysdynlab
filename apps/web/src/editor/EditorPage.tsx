import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Lock, WifiOff } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useMe } from '@/auth/auth';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/misc';
import { ApiError, api, type ProjectSummary, type User } from '@/lib/api';
import { EditorActions } from './session/actions';
import { CollabSession } from './session/collab';
import { EditorContext, type EditorContextValue, useEditor as useEditorCtx, useModel, useSessionState } from './session/hooks';
import { SimController } from './sim/simStore';
import { loadUIPrefs, startPersistingUIPrefs, useUI } from './state/uiStore';
import { EditorLayout } from './EditorLayout';

export default function EditorPage() {
  const { projectId = '' } = useParams();
  const { data: me } = useMe();
  const { t } = useTranslation();
  const project = useQuery({ queryKey: ['project', projectId], queryFn: () => api.project(projectId), retry: false });

  if (project.isLoading || !me) return <CenteredSpinner label={t('editor.loading')} />;
  // keep the editor (and unsynced local edits) when a background refetch fails
  if (!project.data) {
    const notFound = project.error instanceof ApiError && (project.error.status === 404 || project.error.status === 403);
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <Lock className="size-10 text-fg-subtle" />
        <div className="text-lg font-semibold">{notFound ? t('editor.notFound') : t('errors.serverUnavailable')}</div>
        <div className="max-w-md text-sm text-fg-muted">{notFound ? t('editor.notFoundHint') : String(project.error)}</div>
        <Link to="/">
          <Button variant="outline">
            <ArrowLeft />
            {t('nav.backToProjects')}
          </Button>
        </Link>
      </div>
    );
  }
  return <EditorSessionHost key={projectId} project={project.data} user={me} />;
}

function CenteredSpinner({ label }: { label?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-fg-subtle">
      <Spinner className="size-6" />
      {label && <div className="text-sm">{label}</div>}
    </div>
  );
}

function EditorSessionHost({ project, user }: { project: ProjectSummary; user: User }) {
  const [ctx, setCtx] = useState<EditorContextValue | null>(null);

  useEffect(() => {
    loadUIPrefs();
    const stopPrefs = startPersistingUIPrefs();
    useUI.setState({ selection: [], viewId: null, viewports: {}, renaming: null, highlight: null, graphVars: [], tool: 'select', aliasPicker: null });
    const session = new CollabSession(project.id, user, project.role);
    const actions = new EditorActions(session);
    const sim = new SimController(session.store);
    setCtx({ session, actions, sim, project });
    return () => {
      stopPrefs();
      sim.destroy();
      session.destroy();
      setCtx(null);
    };
    // the session lives as long as the project id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, user.id]);

  const value = useMemo(() => (ctx ? { ...ctx, project } : null), [ctx, project]);
  if (!value) return <CenteredSpinner />;
  return (
    <EditorContext.Provider value={value}>
      <SyncGate />
    </EditorContext.Provider>
  );
}

/** Waits for the first sync, makes sure a view exists and selects it. */
function SyncGate() {
  const { t } = useTranslation();
  const synced = useSessionState((s) => s.synced);
  const authError = useSessionState((s) => s.authError);
  const status = useSessionState((s) => s.status);
  const views = useModel((m) => m.views);
  const viewId = useUI((s) => s.viewId);
  const { actions } = useEditorCtx();

  useEffect(() => {
    if (!synced) return;
    const list = Object.values(views).sort((a, b) => a.order - b.order);
    if (!list.length) {
      if (!actions.readOnly) useUI.getState().setView(actions.ensureView());
      return;
    }
    if (!viewId || !views[viewId]) useUI.getState().setView(list[0].id);
  }, [synced, views, viewId, actions]);

  if (authError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <Lock className="size-10 text-fg-subtle" />
        <div className="text-lg font-semibold">{t('editor.accessDenied')}</div>
        <Link to="/">
          <Button variant="outline">
            <ArrowLeft />
            {t('nav.backToProjects')}
          </Button>
        </Link>
      </div>
    );
  }
  if (!synced || !viewId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-fg-subtle">
        {status === 'disconnected' ? <WifiOff className="size-6" /> : <Spinner className="size-6" />}
        <div className="text-sm">{status === 'disconnected' ? t('editor.reconnecting') : t('editor.connecting')}</div>
      </div>
    );
  }
  return <EditorLayout />;
}

