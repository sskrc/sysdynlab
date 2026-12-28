import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Cloud,
  CloudOff,
  Download,
  FileCode2,
  FileJson,
  FileUp,
  FolderOpen,
  History,
  Image,
  Keyboard,
  Layers,
  Loader2,
  MoreHorizontal,
  NotebookText,
  Play,
  Redo2,
  Settings2,
  Share2,
  Sheet,
  Sparkles,
  Undo2,
  UserCog,
  Zap,
} from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { useMe } from '@/auth/auth';
import { AppearanceMenuItems, LanguageMenu, ThemeToggle, UserMenu } from '@/components/AppMenus';
import { LogoMark } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import {
  DropdownCheckboxItem,
  DropdownContent,
  DropdownItem,
  DropdownMenu,
  DropdownSeparator,
  DropdownSub,
  DropdownSubContent,
  DropdownSubTrigger,
  DropdownTrigger,
} from '@/components/ui/dropdown';
import { Avatar, Badge, Popover, PopoverContent, PopoverTrigger, Switch } from '@/components/ui/misc';
import { Tooltip } from '@/components/ui/tooltip';
import { api } from '@/lib/api';
import { useCompact } from '@/lib/media';
import { cn } from '@/lib/utils';
import { useEditor, useModel, usePeers, useSessionState } from '../session/hooks';
import { useSim } from '../sim/simStore';
import { notebookSplitShown, useUI } from '../state/uiStore';
import { ShareDialog } from '../dialogs/ShareDialog';
import { HistoryDialog } from '../dialogs/HistoryDialog';
import { DimensionsDialog } from '../dialogs/DimensionsDialog';
import { ShortcutsDialog } from '../dialogs/ShortcutsDialog';
import { ImportIntoDialog } from '../dialogs/ImportIntoDialog';
import { FunctionsDialog } from '../dialogs/FunctionsDialog';
import { SimSettingsForm } from './SimSettingsForm';
import { exportDiagramPng, exportDiagramSvg, exportJson, exportMdl, exportResultsCsv, exportWithPlugin } from '../io/exporters';
import { localized, usePlugins } from '@/plugins/registry';
import { useNotebookDoc } from '../notebook/hooks';

type DialogName = 'share' | 'history' | 'dimensions' | 'shortcuts' | 'import' | 'functions' | 'simSettings' | null;

export function TopBar() {
  const { t } = useTranslation();
  const { project, features } = useEditor();
  const [dialog, setDialog] = useState<DialogName>(null);
  const readOnly = useSessionState((s) => s.readOnly);
  const compact = useCompact();

  const dialogs = (
    <>
      {features.server && (
        <>
          <ShareDialog open={dialog === 'share'} onOpenChange={(o) => setDialog(o ? 'share' : null)} />
          <HistoryDialog open={dialog === 'history'} onOpenChange={(o) => setDialog(o ? 'history' : null)} />
        </>
      )}
      <DimensionsDialog open={dialog === 'dimensions'} onOpenChange={(o) => setDialog(o ? 'dimensions' : null)} />
      <ShortcutsDialog open={dialog === 'shortcuts'} onOpenChange={(o) => setDialog(o ? 'shortcuts' : null)} />
      <ImportIntoDialog open={dialog === 'import'} onOpenChange={(o) => setDialog(o ? 'import' : null)} />
      <FunctionsDialog open={dialog === 'functions'} onOpenChange={(o) => setDialog(o ? 'functions' : null)} />
    </>
  );

  // a phone: the title, undo, run and one menu with everything else
  if (compact) {
    return (
      <header className="flex h-12 shrink-0 items-center gap-0.5 border-b border-border bg-surface px-1.5">
        {features.server && (
          <Link to="/" className="shrink-0 rounded-lg p-1 hover:bg-surface-2" aria-label={t('nav.backToProjects')}>
            <LogoMark className="size-6" />
          </Link>
        )}
        <div className="flex min-w-0 flex-1 items-center">{features.server ? <ProjectTitle /> : <FileTitle name={project.name} />}</div>
        {readOnly && <Badge tone="warning">{t('editor.viewOnly')}</Badge>}
        {features.server && <ConnectionIndicator />}
        {!readOnly && <UndoRedo compact />}
        <DiagnosticsBadge compact />
        {features.ai && <AiButton compact />}
        <RunControls compact />
        <MoreMenu onOpen={setDialog} readOnly={readOnly} projectName={project.name} history={features.server} compact />
        <Dialog open={dialog === 'simSettings'} onOpenChange={(o) => setDialog(o ? 'simSettings' : null)} title={t('sim.settings')} size="sm">
          <SimSettingsForm />
          <AutoRunSwitch />
        </Dialog>
        {dialogs}
      </header>
    );
  }

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-2">
      {features.server && (
        <Tooltip content={t('nav.backToProjects')} side="bottom">
          <Link to="/" className="rounded-lg p-1 hover:bg-surface-2" aria-label={t('nav.backToProjects')}>
            <LogoMark className="size-7" />
          </Link>
        </Tooltip>
      )}
      {features.server ? <ProjectTitle /> : <FileTitle name={project.name} />}
      {readOnly && <Badge tone="warning">{t('editor.viewOnly')}</Badge>}
      {features.server && <ConnectionIndicator />}

      <div className="mx-1 h-5 w-px bg-border" />
      {!readOnly && <UndoRedo />}
      <div className="mx-1 h-5 w-px bg-border" />
      <RunControls />
      {features.notebooks && <PythonButton />}
      {features.ai && <AiButton />}

      <div className="flex-1" />

      <DiagnosticsBadge />
      {features.server && (
        <>
          <Presence />
          <Button variant="primary" size="sm" className="h-8" onClick={() => setDialog('share')}>
            <Share2 />
            {t('share.button')}
          </Button>
        </>
      )}
      <MoreMenu onOpen={setDialog} readOnly={readOnly} projectName={project.name} history={features.server} />
      {features.server ? (
        <AccountMenus appearance={features.appearanceMenus} />
      ) : (
        features.appearanceMenus && (
          <div className="flex items-center">
            <LanguageMenu />
            <ThemeToggle />
          </div>
        )
      )}

      {dialogs}
    </header>
  );
}

/** The signed-in user's menus (only with a server: they read the account). */
function AccountMenus({ appearance }: { appearance: boolean }) {
  const { data: me } = useMe();
  return (
    <>
      {appearance && (
        <div className="flex items-center">
          <LanguageMenu user={me} />
          <ThemeToggle />
        </div>
      )}
      {me && <UserMenu user={me} />}
    </>
  );
}

/** The name of an embedded editor's file: the embedding page owns it, so it cannot be renamed here. */
function FileTitle({ name }: { name: string }) {
  return (
    <span className="max-w-64 truncate px-2 text-sm font-semibold" title={name}>
      {name}
    </span>
  );
}

function ProjectTitle() {
  const { t } = useTranslation();
  const { project } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);
  useEffect(() => setName(project.name), [project.name]);
  const save = useMutation({
    mutationFn: (n: string) => api.updateProject(project.id, { name: n }),
    onSuccess: (p) => {
      qc.setQueryData(['project', project.id], p);
      void qc.invalidateQueries({ queryKey: ['projects'] });
    },
    onError: () => toast.error(t('errors.saveFailed')),
  });
  const commit = () => {
    setEditing(false);
    const n = name.trim();
    if (n && n !== project.name) save.mutate(n);
    else setName(project.name);
  };
  if (editing) {
    return (
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') {
            setName(project.name);
            setEditing(false);
          }
        }}
        className="h-8 w-56 max-w-full min-w-0 rounded-md border border-primary bg-surface px-2 text-sm font-semibold outline-none"
      />
    );
  }
  return (
    <button
      className={cn('h-8 max-w-64 truncate rounded-md px-2 text-sm font-semibold', !readOnly && 'hover:bg-surface-2')}
      onClick={() => !readOnly && project.role !== 'viewer' && setEditing(true)}
      title={project.name}
    >
      {project.name}
    </button>
  );
}

function ConnectionIndicator() {
  const { t } = useTranslation();
  const status = useSessionState((s) => s.status);
  const unsynced = useSessionState((s) => s.unsynced > 0);
  const label =
    status === 'connected' ? (unsynced ? t('editor.saving') : t('editor.saved')) : status === 'connecting' ? t('editor.connecting') : t('editor.offline');
  return (
    <Tooltip content={status === 'disconnected' ? t('editor.offlineHint') : label} side="bottom">
      <span
        className={cn(
          'flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs',
          status === 'connected' ? 'text-fg-subtle' : status === 'connecting' ? 'text-warning' : 'text-danger',
        )}
      >
        {status === 'connected' ? (
          unsynced ? <Loader2 className="size-3.5 animate-spin" /> : <Cloud className="size-3.5" />
        ) : status === 'connecting' ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <CloudOff className="size-3.5" />
        )}
        <span className="hidden xl:inline">{label}</span>
      </span>
    </Tooltip>
  );
}

function UndoRedo({ compact }: { compact?: boolean }) {
  const { t } = useTranslation();
  const { actions } = useEditor();
  const state = useSyncExternalStore(
    (cb) => actions.onUndoChange(cb),
    () => (actions.canUndo() ? 1 : 0) + (actions.canRedo() ? 2 : 0),
  );
  return (
    <div className="flex items-center">
      <Tooltip content={t('editor.undo')} shortcut="Ctrl Z" side="bottom">
        <Button variant="ghost" size={compact ? 'icon' : 'icon-sm'} disabled={!(state & 1)} onClick={() => actions.undo()} aria-label={t('editor.undo')}>
          <Undo2 />
        </Button>
      </Tooltip>
      <Tooltip content={t('editor.redo')} shortcut="Ctrl Shift Z" side="bottom">
        <Button variant="ghost" size={compact ? 'icon' : 'icon-sm'} disabled={!(state & 2)} onClick={() => actions.redo()} aria-label={t('editor.redo')}>
          <Redo2 />
        </Button>
      </Tooltip>
    </div>
  );
}

function RunControls({ compact }: { compact?: boolean }) {
  const { t } = useTranslation();
  const { sim } = useEditor();
  const settings = useModel((m) => m.settings);
  const { running, compiling, compileOk, autoRun, liveTuning, stale, lastRunMs, compiledOnce } = useSim(
    useShallow((s) => ({
      running: s.running,
      compiling: s.compiling,
      compileOk: s.compileOk,
      autoRun: s.autoRun,
      liveTuning: s.liveTuning,
      stale: s.stale,
      lastRunMs: s.lastRunMs,
      compiledOnce: s.compiledOnce,
    })),
  );
  const busy = running || compiling;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.closest?.('.cm-editor'))) return;
      e.preventDefault();
      void sim.compile().then((ok) => (ok ? sim.run() : undefined));
      useUI.getState().set({ bottomOpen: true });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sim]);
  const run = async () => {
    if (await sim.compile()) await sim.run();
    useUI.getState().set({ bottomOpen: true });
  };
  if (compact) {
    return (
      <Button variant={stale && !autoRun ? 'primary' : 'secondary'} size="icon" disabled={!compileOk} onClick={run} aria-label={t('sim.run')}>
        {busy ? <Loader2 className="animate-spin" /> : <Play />}
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-1">
      <Tooltip content={compileOk || !compiledOnce ? t('sim.runHint', { ms: lastRunMs.toFixed(1) }) : t('sim.cannotRun')} side="bottom" shortcut="Ctrl Enter">
        <Button
          variant={stale && !autoRun ? 'primary' : 'secondary'}
          size="sm"
          className="h-8"
          disabled={!compileOk}
          onClick={run}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Play />}
          {t('sim.run')}
        </Button>
      </Tooltip>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="h-8 gap-1 px-2 text-xs font-normal text-fg-muted">
            <Settings2 />
            <span className="hidden tabular-nums lg:inline">
              {settings.initialTime}–{settings.finalTime} {settings.timeUnits} · dt {settings.timeStep}
            </span>
            <ChevronDown className="size-3" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[340px]">
          <SimSettingsForm />
          <AutoRunSwitch />
        </PopoverContent>
      </Popover>
      <Tooltip content={t('sim.liveTuningHint')} side="bottom">
        <Button
          variant="ghost"
          size="sm"
          className={cn('h-8', liveTuning && 'bg-warning-soft text-[color-mix(in_oklch,var(--warning)_70%,var(--fg))] hover:bg-warning-soft')}
          onClick={() => toggleLiveTuning(sim, liveTuning)}
        >
          <Zap />
          <span className="hidden md:inline">{t('panels.liveTuning')}</span>
        </Button>
      </Tooltip>
    </div>
  );
}

function toggleLiveTuning(sim: ReturnType<typeof useEditor>['sim'], on: boolean) {
  sim.setLiveTuning(!on);
  if (!on) useUI.getState().set({ rightOpen: true, rightTab: 'liveTuning', bottomOpen: true });
}

function AutoRunSwitch() {
  const { t } = useTranslation();
  const autoRun = useSim((s) => s.autoRun);
  return (
    <div className="mt-3 flex items-center justify-between gap-3 border-t border-border pt-3">
      <span className="text-xs text-fg-muted">{t('sim.autoRun')}</span>
      <Switch checked={autoRun} onCheckedChange={(v) => useSim.setState({ autoRun: v })} />
    </div>
  );
}

/** Opens the project's Python notebook (creating one on first use), or goes back to the diagram. */
function useNotebookToggle() {
  const { notebooks } = useEditor();
  const list = useNotebookDoc((s) => s.list);
  const notebookId = useUI((s) => s.notebookId);
  const readOnly = useSessionState((s) => s.readOnly);
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (notebookId) last.current = notebookId;
  }, [notebookId]);
  const toggle = () => {
    if (notebookId) {
      useUI.getState().set({ notebookId: null });
      return;
    }
    const id = (last.current && list.some((n) => n.id === last.current) ? last.current : list[0]?.id) ?? notebooks.createNotebook();
    if (id) useUI.getState().set({ notebookId: id });
  };
  return { open: !!notebookId, disabled: readOnly && !list.length, toggle };
}

/** Opens (or closes) the AI assistant in the side panel. */
function AiButton({ compact }: { compact?: boolean }) {
  const { t } = useTranslation();
  const open = useUI((s) => s.rightOpen && s.rightTab === 'ai');
  const toggle = () => useUI.getState().set(open ? { rightOpen: false } : { rightOpen: true, rightTab: 'ai', ...(compact ? { bottomOpen: false } : {}) });
  if (compact) {
    return (
      <button
        onClick={toggle}
        data-testid="ai-button"
        aria-label={t('ai.open')}
        className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg hover:bg-surface-2', open && 'bg-primary-soft text-primary')}
      >
        <Sparkles className="size-4" />
      </button>
    );
  }
  return (
    <Tooltip content={t('ai.open')} side="bottom">
      <Button variant="ghost" size="sm" data-testid="ai-button" className={cn('h-8', open && 'bg-primary-soft text-primary hover:bg-primary-soft')} onClick={toggle}>
        <Sparkles />
        <span className="hidden md:inline">AI</span>
      </Button>
    </Tooltip>
  );
}

function PythonButton() {
  const { t } = useTranslation();
  const notebookId = useUI((s) => s.notebookId);
  const split = useUI((s) => notebookSplitShown(s));
  const { disabled, toggle } = useNotebookToggle();
  return (
    <Tooltip content={notebookId && !split ? t('notebook.backToDiagram') : t('notebook.buttonHint')} side="bottom">
      <Button
        variant="ghost"
        size="sm"
        data-testid="python-button"
        className={cn('h-8', notebookId && 'bg-primary-soft text-primary hover:bg-primary-soft')}
        disabled={disabled}
        onClick={toggle}
      >
        <NotebookText />
        <span className="hidden md:inline">Python</span>
      </Button>
    </Tooltip>
  );
}

function DiagnosticsBadge({ compact }: { compact?: boolean }) {
  const { t } = useTranslation();
  const diagnostics = useSim((s) => s.diagnostics);
  const compiledOnce = useSim((s) => s.compiledOnce);
  const runError = useSim((s) => s.current?.error);
  const errors = diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = diagnostics.filter((d) => d.severity === 'warning').length;
  if (!compiledOnce) return null;
  const open = () => useUI.getState().set({ rightOpen: true, rightTab: 'analysis' });
  if (compact) {
    if (!errors && !runError) return null;
    return (
      <button onClick={open} className="flex size-9 shrink-0 items-center justify-center rounded-lg text-danger hover:bg-danger-soft" aria-label={errors ? t('diag.errors', { count: errors }) : t('diag.runtimeError')}>
        <AlertTriangle className="size-4" />
      </button>
    );
  }
  if (errors || runError) {
    return (
      <button onClick={open} className="flex h-8 items-center gap-1.5 rounded-lg bg-danger-soft px-2.5 text-xs font-medium text-danger hover:opacity-90">
        <AlertTriangle className="size-3.5" />
        {errors ? t('diag.errors', { count: errors }) : t('diag.runtimeError')}
      </button>
    );
  }
  return (
    <button onClick={open} className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-success hover:bg-surface-2">
      <CheckCircle2 className="size-3.5" />
      <span className="hidden lg:inline">{warnings ? t('diag.warnings', { count: warnings }) : t('diag.ok')}</span>
    </button>
  );
}

function Presence() {
  const { t } = useTranslation();
  const peers = usePeers();
  const { session } = useEditor();
  const viewId = useUI((s) => s.viewId);
  const views = useModel((m) => m.views);
  // one avatar per user (a user may have several tabs open)
  const unique = [...new Map(peers.map((p) => [p.user.id, p])).values()];
  if (!unique.length) return null;
  return (
    <div className="flex items-center -space-x-1.5 pr-1">
      {unique.slice(0, 5).map((p) => (
        <Tooltip
          key={p.clientId}
          content={`${p.user.name}${p.view && views[p.view] ? ` · ${views[p.view].name}` : ''}`}
          side="bottom"
        >
          <button
            onClick={() => {
              if (p.notebook) useUI.getState().set({ notebookId: p.notebook });
              else if (p.view && views[p.view] && p.view !== viewId) {
                useUI.getState().setView(p.view);
                if (!useUI.getState().notebookSplit) useUI.getState().set({ notebookId: null });
              }
            }}
            className="rounded-full"
          >
            <Avatar name={p.user.name} color={p.user.color} src={p.user.avatarUrl} size={28} ring />
          </button>
        </Tooltip>
      ))}
      {unique.length > 5 && (
        <span className="flex size-7 items-center justify-center rounded-full bg-surface-3 text-[11px] font-medium ring-2 ring-surface">
          +{unique.length - 5}
        </span>
      )}
      <span className="sr-only">{t('editor.collaborators', { count: unique.length })}</span>
      <span className="hidden">{session.projectId}</span>
    </div>
  );
}

function MoreMenu({
  onOpen,
  readOnly,
  projectName,
  history,
  compact,
}: {
  onOpen: (d: DialogName) => void;
  readOnly: boolean;
  projectName: string;
  history: boolean;
  /** a phone: the menu also has what the top bar has no room for */
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const exporters = usePlugins().flatMap((p) => p.exporters ?? []);
  const { session } = useEditor();
  const fileRef = useRef<HTMLInputElement>(null);
  const run = async (fn: () => void | Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      toast.error(t('io.exportFailed'), { description: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <>
      <input ref={fileRef} type="file" className="hidden" />
      <DropdownMenu>
        <DropdownTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={t('common.more')}>
            <MoreHorizontal />
          </Button>
        </DropdownTrigger>
        <DropdownContent align="end" className="min-w-[240px]">
          {compact && <CompactMenuItems onOpen={onOpen} />}
          <DropdownSub>
            <DropdownSubTrigger>
              <Download />
              {t('io.export')}
            </DropdownSubTrigger>
            <DropdownSubContent>
              <DropdownItem onSelect={() => void run(() => exportMdl(session.store.getModel(), projectName))}>
                <FileCode2 />
                {t('io.exportMdl')}
              </DropdownItem>
              <DropdownItem onSelect={() => void run(() => exportJson(session.store.getModel(), projectName))}>
                <FileJson />
                {t('io.exportJson')}
              </DropdownItem>
              <DropdownSeparator />
              <DropdownItem onSelect={() => void run(() => exportDiagramSvg(projectName))}>
                <Image />
                {t('io.exportSvg')}
              </DropdownItem>
              <DropdownItem onSelect={() => void run(() => exportDiagramPng(projectName))}>
                <Image />
                {t('io.exportPng')}
              </DropdownItem>
              <DropdownSeparator />
              <DropdownItem onSelect={() => void run(() => exportResultsCsv(projectName))}>
                <Sheet />
                {t('io.exportCsv')}
              </DropdownItem>
              {exporters.length > 0 && <DropdownSeparator />}
              {exporters.map((ex) => (
                <DropdownItem key={ex.id} onSelect={() => void run(() => exportWithPlugin(ex, session.store.getModel(), projectName))}>
                  <FileCode2 />
                  {localized(ex.label, i18n.resolvedLanguage ?? 'en')}
                </DropdownItem>
              ))}
            </DropdownSubContent>
          </DropdownSub>
          {!readOnly && (
            <DropdownItem onSelect={() => onOpen('import')}>
              <FileUp />
              {t('io.importInto')}
            </DropdownItem>
          )}
          <DropdownSeparator />
          <DropdownItem onSelect={() => onOpen('dimensions')}>
            <Layers />
            {t('dims.title')}
          </DropdownItem>
          {history && (
            <DropdownItem onSelect={() => onOpen('history')}>
              <History />
              {t('history.title')}
            </DropdownItem>
          )}
          <DropdownSeparator />
          <DropdownItem onSelect={() => onOpen('functions')}>
            <BookOpen />
            {t('functions.title')}
          </DropdownItem>
          {!compact && (
            <DropdownItem onSelect={() => onOpen('shortcuts')}>
              <Keyboard />
              {t('shortcuts.title')}
            </DropdownItem>
          )}
          {compact && <CompactAccountItems />}
        </DropdownContent>
      </DropdownMenu>
    </>
  );
}

/** What a phone's top bar has no room for: sharing, the notebooks and the simulation's settings. */
function CompactMenuItems({ onOpen }: { onOpen: (d: DialogName) => void }) {
  const { t } = useTranslation();
  const { sim, features } = useEditor();
  const liveTuning = useSim((s) => s.liveTuning);
  const notebook = useNotebookToggle();
  return (
    <>
      {features.server && (
        <DropdownItem onSelect={() => onOpen('share')}>
          <Share2 />
          {t('share.button')}
        </DropdownItem>
      )}
      {features.notebooks && (
        <DropdownItem disabled={notebook.disabled} onSelect={notebook.toggle}>
          <NotebookText />
          {notebook.open ? t('notebook.backToDiagram') : 'Python'}
        </DropdownItem>
      )}
      <DropdownSeparator />
      <DropdownItem onSelect={() => onOpen('simSettings')}>
        <Settings2 />
        {t('sim.settings')}
      </DropdownItem>
      <DropdownCheckboxItem checked={liveTuning} onSelect={() => toggleLiveTuning(sim, liveTuning)}>
        {t('panels.liveTuning')}
      </DropdownCheckboxItem>
      <DropdownSeparator />
    </>
  );
}

/** The account and appearance items of a phone's menu (the top bar has no room for their buttons). */
function CompactAccountItems() {
  const { t } = useTranslation();
  const { features } = useEditor();
  const navigate = useNavigate();
  const { data: me } = useMe();
  if (!features.server && !features.appearanceMenus) return null;
  return (
    <>
      <DropdownSeparator />
      {features.appearanceMenus && <AppearanceMenuItems user={features.server ? me : undefined} />}
      {features.server && (
        <>
          <DropdownItem onSelect={() => navigate('/settings')}>
            <UserCog />
            {t('nav.accountSettings')}
          </DropdownItem>
          <DropdownItem onSelect={() => navigate('/')}>
            <FolderOpen />
            {t('nav.backToProjects')}
          </DropdownItem>
        </>
      )}
    </>
  );
}
