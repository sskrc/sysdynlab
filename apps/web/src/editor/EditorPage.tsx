import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Lock, WifiOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { useAuthConfig, useMe } from '@/auth/auth';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/misc';
import i18n from '@/i18n';
import { ApiError, api, type ProjectSummary, type User } from '@/lib/api';
import { EditorActions } from './session/actions';
import { canvasCommands } from './canvas/commands';
import { CollabSession, type EditorSession } from './session/collab';
import {
  EditorContext,
  type EditorContextValue,
  type EditorProject,
  useEditor as useEditorCtx,
  useModel,
  useSessionState,
} from './session/hooks';
import { APP_FEATURES, type EditorFeatures } from './features';
import { SimController } from './sim/simStore';
import { NotebookController } from './notebook/controller';
import { loadUIPrefs, startPersistingUIPrefs, useUI } from './state/uiStore';
import { EditorLayout } from './EditorLayout';

export default function EditorPage() {
  const { projectId = '' } = useParams();
  const { data: me } = useMe();
  const { t } = useTranslation();
  const project = useQuery({ queryKey: ['project', projectId], queryFn: () => api.project(projectId), retry: false });
  // whether the server offers the AI features (without the answer, the editor starts without them)
  const authConfig = useAuthConfig();

  if (project.isLoading || !me || authConfig.isLoading) return <CenteredSpinner label={t('editor.loading')} />;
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
  const ai = authConfig.data?.ai;
  return <EditorSessionHost key={projectId} project={project.data} user={me} features={{ ...APP_FEATURES, ai: !!ai, aiSuggest: !!ai?.suggest }} />;
}

function CenteredSpinner({ label }: { label?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-fg-subtle">
      <Spinner className="size-6" />
      {label && <div className="text-sm">{label}</div>}
    </div>
  );
}

function EditorSessionHost({ project, user, features }: { project: ProjectSummary; user: User; features: EditorFeatures }) {
  const qc = useQueryClient();
  const onSession = ({ session, notebooks }: EditorContextValue) =>
    session.onNotice((n) => {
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
  return (
    <EditorShell
      // the session lives as long as the project id and the user
      key={user.id}
      project={project}
      features={features}
      createSession={() => new CollabSession(project.id, user, project.role)}
      onSession={onSession}
    />
  );
}

export interface EditorShellProps {
  project: EditorProject;
  features: EditorFeatures;
  /**
   * Makes the session when the shell mounts; the shell destroys it when it unmounts. Give the
   * shell a new `key` for a new session (another project, another file).
   */
  createSession: () => EditorSession;
  /** Connects the page to the new session (notices, an embedding page's messages). Returns the undo. */
  onSession?: (ctx: EditorContextValue) => () => void;
}

/**
 * The editor around one session: the controllers, the context and the layout. Shared by the
 * WebVensim app (a project on the server) and the embedded editor (a file of another application).
 */
export function EditorShell({ project, features, createSession, onSession }: EditorShellProps) {
  const [ctx, setCtx] = useState<EditorContextValue | null>(null);
  const projectName = useRef(project.name);
  projectName.current = project.name;
  const start = useRef({ project, features, createSession, onSession });
  start.current = { project, features, createSession, onSession };

  useEffect(() => {
    const { createSession, onSession } = start.current;
    loadUIPrefs();
    const stopPrefs = startPersistingUIPrefs();
    useUI.setState({ selection: [], viewId: null, viewports: {}, renaming: null, highlight: null, graphVars: [], tool: 'select', aliasPicker: null, notebookId: null });
    const session = createSession();
    const actions = new EditorActions(session);
    const sim = new SimController(session.store, { doc: session.doc, canWrite: () => !session.readOnly });
    const notebooks = new NotebookController(session, actions, sim, () => projectName.current, (n) => {
      if (n.kind === 'runAdded') {
        toast.success(i18n.t('notebook.runAdded', { name: n.name }), {
          action: { label: i18n.t('notebook.showGraph'), onClick: () => useUI.getState().set({ bottomOpen: true, bottomTab: 'graph' }) },
        });
      } else toast.error(n.message);
    });
    const value: EditorContextValue = { session, actions, sim, notebooks, project: start.current.project, features: start.current.features };
    const stopSession = onSession?.(value) ?? (() => {});
    setCtx(value);
    return () => {
      stopSession();
      stopPrefs();
      notebooks.destroy();
      sim.destroy();
      session.destroy();
      setCtx(null);
    };
  }, []);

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

  const value = useMemo(() => (ctx ? { ...ctx, project, features } : null), [ctx, project, features]);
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

