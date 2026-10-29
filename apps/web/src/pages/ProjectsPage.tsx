import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  FileUp,
  FolderOpen,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  Users,
  Workflow,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useMe } from '@/auth/auth';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { DropdownContent, DropdownItem, DropdownMenu, DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Badge, EmptyState, SegmentedControl, Spinner } from '@/components/ui/misc';
import { createEmptyModel } from '@webvensim/model';
import { api, type ProjectSummary } from '@/lib/api';
import { cn, relativeTime } from '@/lib/utils';
import { acceptedExtensions, importModelFile, type ImportResult } from '@/editor/io/importers';
import { TEMPLATES } from '@/editor/io/templates';

type Filter = 'all' | 'mine' | 'shared';

export function ProjectsPage() {
  const { t, i18n } = useTranslation();
  const { data: me } = useMe();
  const { data: projects, isLoading } = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [newOpen, setNewOpen] = useState(false);
  const [imported, setImported] = useState<(ImportResult & { fileName: string }) | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const arrived = useArrivals(projects);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (projects ?? [])
      .filter((p) => (filter === 'mine' ? p.role === 'owner' : filter === 'shared' ? p.role !== 'owner' : true))
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [projects, filter, query]);

  const onFile = async (file: File) => {
    try {
      const res = await importModelFile(file);
      setImported({ ...res, fileName: file.name });
    } catch (e) {
      toast.error(t('projects.importFailed'), { description: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="flex min-h-full flex-col">
      <AppHeader user={me ?? null} />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{t('projects.title')}</h1>
            <p className="mt-1 text-sm text-fg-muted">{t('projects.subtitle')}</p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept={acceptedExtensions()}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void onFile(f);
              }}
            />
            <Button variant="outline" onClick={() => fileRef.current?.click()}>
              <FileUp />
              {t('projects.import')}
            </Button>
            <Button variant="primary" onClick={() => setNewOpen(true)}>
              <Plus />
              {t('projects.new')}
            </Button>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: t('projects.filterAll') },
              { value: 'mine', label: t('projects.filterMine') },
              { value: 'shared', label: t('projects.filterShared') },
            ]}
          />
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-subtle" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('projects.search')}
              className="pl-9"
            />
          </div>
        </div>

        <div className="mt-5">
          {isLoading ? (
            <div className="flex justify-center py-16 text-fg-subtle">
              <Spinner className="size-6" />
            </div>
          ) : list.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border-strong">
              <EmptyState
                icon={<Workflow />}
                title={projects?.length ? t('projects.noMatch') : t('projects.empty')}
                description={projects?.length ? undefined : t('projects.emptyHint')}
                action={
                  !projects?.length && (
                    <Button variant="primary" onClick={() => setNewOpen(true)}>
                      <Plus />
                      {t('projects.new')}
                    </Button>
                  )
                }
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {list.map((p) => (
                <ProjectCard key={p.id} project={p} locale={i18n.resolvedLanguage ?? 'en'} arrived={arrived.has(p.id)} />
              ))}
            </div>
          )}
        </div>
      </main>
      <NewProjectDialog open={newOpen} onOpenChange={setNewOpen} />
      {imported && <ImportDialog result={imported} onClose={() => setImported(null)} />}
    </div>
  );
}

/** How long a project that just appeared in the list stays highlighted. */
const ARRIVAL_MS = 2400;

/**
 * Ids of projects that appeared while the page was open (shared with the user,
 * duplicated, ...), for a short highlight. The first load counts as already known.
 */
function useArrivals(projects: ProjectSummary[] | undefined): Set<string> {
  const known = useRef<Set<string> | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [arrived, setArrived] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!projects) return;
    const ids = new Set(projects.map((p) => p.id));
    const fresh = known.current ? [...ids].filter((id) => !known.current!.has(id)) : [];
    known.current = ids;
    if (!fresh.length) return;
    setArrived((prev) => new Set([...prev, ...fresh]));
    timers.current.push(
      setTimeout(() => setArrived((prev) => new Set([...prev].filter((id) => !fresh.includes(id)))), ARRIVAL_MS),
    );
  }, [projects]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  return arrived;
}

function ProjectCard({ project, locale, arrived }: { project: ProjectSummary; locale: string; arrived: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const duplicate = useMutation({
    mutationFn: () => api.duplicateProject(project.id, t('projects.copyOf', { name: project.name })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['projects'] });
      toast.success(t('projects.duplicated'));
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteProject(project.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['projects'] });
      setConfirmDelete(false);
    },
  });
  const leave = useMutation({
    mutationFn: async () => {
      const me = qc.getQueryData<{ id: string }>(['me']);
      if (me) await api.removeMember(project.id, me.id);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['projects'] }),
  });

  return (
    <div
      className={cn(
        'group relative flex flex-col rounded-2xl border border-border bg-surface shadow-card transition-shadow hover:shadow-pop',
        arrived && 'animate-[cardArrive_2.4s_ease-out]',
      )}
      data-arrived={arrived || undefined}
    >
      <Link to={`/p/${project.id}`} className="block flex-1 p-5 pb-4">
        <div className="mb-4 flex h-24 items-center justify-center rounded-xl bg-[radial-gradient(var(--canvas-dot)_1px,transparent_1px)] bg-surface-2 [background-size:14px_14px]">
          <MiniDiagramIcon seed={project.id} />
        </div>
        <div className="flex items-start justify-between gap-2">
          <h3 className="line-clamp-1 font-semibold">{project.name}</h3>
          <Badge tone={project.role === 'owner' ? 'primary' : 'neutral'}>{t(`roles.${project.role}`)}</Badge>
        </div>
        <p className={cn('mt-1 line-clamp-2 min-h-[2.5em] text-sm text-fg-muted', !project.description && 'italic text-fg-subtle')}>
          {project.description || t('projects.noDescription')}
        </p>
      </Link>
      <div className="flex items-center justify-between border-t border-border px-5 py-3 text-xs text-fg-subtle">
        <span className="truncate">
          {project.role !== 'owner' && <>{project.owner.name} · </>}
          {t('projects.updated', { when: relativeTime(project.updatedAt, locale) })}
        </span>
        <div className="flex items-center gap-2">
          {project.memberCount > 1 && (
            <span className="inline-flex items-center gap-1">
              <Users className="size-3.5" />
              {project.memberCount}
            </span>
          )}
          <DropdownMenu>
            <DropdownTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t('common.more')}>
                <MoreHorizontal />
              </Button>
            </DropdownTrigger>
            <DropdownContent align="end">
              <DropdownItem onSelect={() => navigate(`/p/${project.id}`)}>
                <FolderOpen />
                {t('common.open')}
              </DropdownItem>
              {project.role !== 'viewer' && (
                <DropdownItem onSelect={() => setRenaming(true)}>
                  <Pencil />
                  {t('projects.editDetails')}
                </DropdownItem>
              )}
              <DropdownItem onSelect={() => duplicate.mutate()}>
                <Copy />
                {t('projects.duplicate')}
              </DropdownItem>
              <DropdownSeparator />
              {project.role === 'owner' ? (
                <DropdownItem danger onSelect={() => setConfirmDelete(true)}>
                  <Trash2 />
                  {t('common.delete')}
                </DropdownItem>
              ) : (
                <DropdownItem danger onSelect={() => leave.mutate()}>
                  <LogOut />
                  {t('projects.leave')}
                </DropdownItem>
              )}
            </DropdownContent>
          </DropdownMenu>
        </div>
      </div>
      {renaming && <EditProjectDialog project={project} onClose={() => setRenaming(false)} />}
      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('projects.deleteTitle')}
        description={t('projects.deleteConfirm', { name: project.name })}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending}>
              {t('common.delete')}
            </Button>
          </>
        }
      />
    </div>
  );
}

/** Small decorative stock-and-flow glyph that varies per project. */
function MiniDiagramIcon({ seed }: { seed: string }) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  const color = `oklch(0.6 0.13 ${hue})`;
  return (
    <svg width="150" height="56" viewBox="0 0 150 56" aria-hidden>
      <rect x="44" y="12" width="44" height="30" rx="4" fill="none" stroke={color} strokeWidth="2" />
      <path d="M8 27h36M88 27h40" stroke={color} strokeWidth="5" strokeOpacity=".25" />
      <path d="M8 27h34M88 27h38" stroke={color} strokeWidth="1.5" />
      <circle cx="24" cy="27" r="5" fill="var(--surface)" stroke={color} strokeWidth="1.5" />
      <circle cx="108" cy="27" r="5" fill="var(--surface)" stroke={color} strokeWidth="1.5" />
      <path d="M124 22l6 5-6 5z" fill={color} />
      <path d="M66 42 C 70 52, 100 52, 106 34" fill="none" stroke={color} strokeWidth="1.2" strokeDasharray="0" />
    </svg>
  );
}

function EditProjectDialog({ project, onClose }: { project: ProjectSummary; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const save = useMutation({
    mutationFn: () => api.updateProject(project.id, { name: name.trim(), description }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['projects'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('projects.editDetails')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={!name.trim() || save.isPending} onClick={() => save.mutate()}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('projects.name')}>
          <Input data-autofocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('projects.description')}>
          <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function NewProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [template, setTemplate] = useState('blank');
  const lang = (i18n.resolvedLanguage ?? 'en').startsWith('ja') ? 'ja' : 'en';

  const create = useMutation({
    mutationFn: async () => {
      const tpl = TEMPLATES.find((x) => x.id === template);
      const model = tpl ? tpl.build(lang) : createEmptyModel(`${t('defaults.view')} 1`);
      return api.createProject({
        name: name.trim() || (tpl ? tpl.name[lang] : t('projects.untitled')),
        description,
        model,
      });
    },
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['projects'] });
      onOpenChange(false);
      navigate(`/p/${p.id}`);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('projects.newTitle')}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => create.mutate()} disabled={create.isPending}>
            {create.isPending && <Spinner />}
            {t('common.create')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('projects.name')}>
          <Input
            data-autofocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('projects.untitled')}
            onKeyDown={(e) => e.key === 'Enter' && create.mutate()}
          />
        </Field>
        <Field label={t('projects.description')}>
          <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div>
          <div className="mb-2 text-xs font-medium text-fg-muted">{t('projects.template')}</div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {[{ id: 'blank', name: { en: t('projects.blank'), ja: t('projects.blank') }, description: { en: t('projects.blankHint'), ja: t('projects.blankHint') } }, ...TEMPLATES].map(
              (tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => setTemplate(tpl.id)}
                  className={cn(
                    'rounded-xl border p-3 text-left transition-colors',
                    template === tpl.id
                      ? 'border-primary bg-primary-soft/60 ring-2 ring-[var(--ring)]'
                      : 'border-border hover:bg-surface-2',
                  )}
                >
                  <div className="text-sm font-medium">{tpl.name[lang]}</div>
                  <div className="mt-0.5 line-clamp-2 text-xs text-fg-muted">{tpl.description[lang]}</div>
                </button>
              ),
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

function ImportDialog({ result, onClose }: { result: ImportResult & { fileName: string }; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState(result.fileName.replace(/\.(mdl|json|wvm)$/i, ''));
  const counts = useMemo(() => {
    const vars = Object.values(result.model.variables);
    return {
      variables: vars.length,
      stocks: vars.filter((v) => v.kind === 'stock').length,
      views: Object.keys(result.model.views).length,
      graphs: Object.values(result.model.elements).filter((e) => e.type === 'graph').length,
    };
  }, [result]);
  const create = useMutation({
    mutationFn: () => api.createProject({ name: name.trim() || result.fileName, model: result.model }),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['projects'] });
      onClose();
      navigate(`/p/${p.id}`);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('projects.importTitle')}
      description={result.fileName}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => create.mutate()} disabled={create.isPending}>
            {create.isPending && <Spinner />}
            {t('projects.importCreate')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('projects.name')}>
          <Input data-autofocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="flex gap-2 text-sm">
          <Badge>{t('projects.countVariables', { count: counts.variables })}</Badge>
          <Badge>{t('projects.countStocks', { count: counts.stocks })}</Badge>
          <Badge>{t('projects.countViews', { count: counts.views })}</Badge>
          {counts.graphs > 0 && <Badge>{t('projects.countGraphs', { count: counts.graphs })}</Badge>}
        </div>
        {result.warnings.length > 0 && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-fg-muted">
              {t('projects.importWarnings', { count: result.warnings.length })}
            </div>
            <ul className="scrollbar-thin max-h-56 space-y-1 overflow-auto rounded-lg border border-border bg-surface-2 p-2 text-xs">
              {result.warnings.map((w, i) => (
                <li key={i} className="flex gap-2">
                  <span className="text-warning">●</span>
                  <span>
                    {w.line ? <span className="text-fg-subtle">L{w.line}: </span> : null}
                    {w.message}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}
