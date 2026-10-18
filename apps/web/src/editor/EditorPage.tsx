import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Lock, WifiOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { useMe } from '@/auth/auth';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/misc';
import i18n from '@/i18n';
import { ApiError, api, type ProjectSummary, type User } from '@/lib/api';
import { EditorActions } from './session/actions';
import { canvasCommands } from './canvas/commands';
import { CollabSession } from './session/collab';
import { EditorContext, type EditorContextValue, useEditor as useEditorCtx, useModel, useSessionState } from './session/hooks';
import { SimController } from './sim/simStore';
import { NotebookController } from './notebook/controller';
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
  const qc = useQueryClient();
  const projectName = useRef(project.name);
  projectName.current = project.name;

  useEffect(() => {
    loadUIPrefs();
    const stopPrefs = startPersistingUIPrefs();
    useUI.setState({ selection: [], viewId: null, viewports: {}, renaming: null, highlight: null, graphVars: [], tool: 'select', aliasPicker: null, notebookId: null });
    const session = new CollabSession(project.id, user, project.role);
    const actions = new EditorActions(session);
    const sim = new SimController(session.store, { doc: session.doc, canWrite: () => !session.readOnly });
    const notebooks = new NotebookController(session, actions, sim, () => projectName.current, (n) => {
      if (n.kind === 'runAdded') {
        toast.success(i18n.t('notebook.runAdded', { name: n.name }), {
          action: { label: i18n.t('notebook.showGraph'), onClick: () => useUI.getState().set({ bottomOpen: true, bottomTab: 'graph' }) },
        });
      } else toast.error(n.message);
    });
    const stopNotices = session.onNotice((n) => {
      if (n.type === 'notebook-run') {
        void notebooks.runRequested(n.requestId, (nb) =>
          toast(i18n.t('notebook.assistantRuns', { count: nb.cells, name: nb.name }), {
            action: { label: i18n.t('notebook.show'), onClick: () => useUI.getState().set({ notebookId: nb.id }) },
          }),
        );
        return;
      }
      if (n.type === 'model-edited') {
        // the change itself arrives through the document; say where it came from
        toast(i18n.t(n.via === 'mcp' ? 'editor.editedByAi' : 'editor.editedByApi', { name: n.by.name, count: n.count }), {
          description: i18n.t('editor.editedHint'),
          action: { label: i18n.t('editor.showAll'), onClick: () => canvasCommands.current?.fit() },
        });
        return;
      }
      // renamed, members changed, ... by somebody else: reload the project's details
      void qc.invalidateQueries({ queryKey: ['project', project.id] });
      void qc.invalidateQueries({ queryKey: ['members', project.id] });
    });
    setCtx({ session, actions, sim, notebooks, project });
    return () => {
      stopNotices();
      stopPrefs();
      notebooks.destroy();
      sim.destroy();
      session.destroy();
      setCtx(null);
    };
    // the session lives as long as the project id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, user.id]);

  // a touchpad pinch zooms the diagram (see DiagramCanvas), never the whole editor
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) e.preventDefault();
    };
    const onGesture = (e: Event) => e.preventDefault();
    window.addEventListener('wheel', onWheel, { passive: false });
    document.addEventListener('gesturestart', onGesture);
    document.addEventListener('gesturechange', onGesture);
    return () => {
      window.removeEventListener('wheel', onWheel);
      document.removeEventListener('gesturestart', onGesture);
      document.removeEventListener('gesturechange', onGesture);
    };
  }, []);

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

