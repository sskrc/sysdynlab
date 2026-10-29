import { listNotebooks, yDocToModel } from '@webvensim/model';
import type { AppContext } from '../context';
import type { Role } from '../db/schema';
import { listProjectSummaries } from './summaries';

/**
 * What the user has in front of them in WebVensim, for AI assistants and
 * scripts (MCP tool get_current_context, GET /api/users/me/editors): so that
 * "this model" or "this sheet" means what the user sees, and nothing is
 * changed or created elsewhere by mistake.
 */
export interface OpenEditor {
  project: { id: string; name: string; role: Role; url: string };
  /** what the main area shows */
  shows: 'diagram' | 'notebook' | 'diagram and notebook';
  /** the view (diagram sheet) shown, or shown last when a notebook fills the main area */
  view: { id: string; name: string } | null;
  notebook: { id: string; name: string } | null;
  /** variables selected in the diagram */
  selected: string[];
  /** variable whose equation the user is editing */
  editing?: string;
  lastActive: string | null;
}

const SHOWS = { diagram: 'diagram', notebook: 'notebook', split: 'diagram and notebook' } as const;

/** The editor windows the user has open (in all projects, or in one), most recently used first. */
export async function openEditors(ctx: Pick<AppContext, 'db' | 'collab' | 'config'>, userId: string, projectId?: string): Promise<OpenEditor[]> {
  const windows = ctx.collab.openWindows(userId, projectId);
  if (!windows.length) return [];
  // access is checked again: it may have been taken away since the window was opened
  const summaries = new Map((await listProjectSummaries(ctx.db, userId, projectId)).map((p) => [p.id, p]));
  const out: OpenEditor[] = [];
  const seen = new Set<string>();
  for (const w of windows) {
    const p = summaries.get(w.projectId);
    const doc = ctx.collab.liveDocument(w.projectId);
    const key = `${w.projectId}|${w.view}|${w.notebook}|${w.layout}`;
    if (!p || !doc || seen.has(key)) continue;
    seen.add(key);
    const model = yDocToModel(doc);
    const view = w.view ? model.views[w.view] : undefined;
    const notebook = w.notebook ? listNotebooks(doc).find((n) => n.id === w.notebook) : undefined;
    const selected = new Set<string>();
    for (const id of w.selection) {
      const el = model.elements[id];
      const name = el && 'varId' in el ? model.variables[el.varId]?.name : undefined;
      if (name) selected.add(name);
    }
    const editing = w.editing ? model.variables[w.editing]?.name : undefined;
    out.push({
      project: { id: p.id, name: p.name, role: p.role, url: `${ctx.config.publicUrl}/p/${p.id}` },
      shows: notebook ? SHOWS[w.layout] : 'diagram',
      view: view ? { id: view.id, name: view.name } : null,
      notebook: notebook ? { id: notebook.id, name: notebook.name } : null,
      selected: [...selected],
      ...(editing ? { editing } : {}),
      lastActive: w.activeAt ? new Date(w.activeAt).toISOString() : null,
    });
  }
  return out;
}
