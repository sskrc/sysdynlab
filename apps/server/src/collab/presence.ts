import type { Document } from '@hocuspocus/server';
import type WebSocket from 'ws';

/**
 * What an editor window shows, as its page publishes it in its awareness state
 * (see PeerState in apps/web/src/editor/session/collab.ts). AI assistants use
 * it to work on the project and sheet the user has in front of them.
 */
export interface WindowState {
  /** the view (diagram sheet) shown, or shown last when a notebook fills the main area */
  view: string | null;
  notebook: string | null;
  layout: 'diagram' | 'notebook' | 'split';
  /** selected diagram elements */
  selection: string[];
  /** variable whose equation is being edited */
  editing: string | null;
  /** when the user last used the window (ms since epoch; never later than when the server heard of it) */
  activeAt: number;
}

const MAX_SELECTION = 200;

const id = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= 100 ? v : null);

function readState(state: Record<string, unknown>, now: number): WindowState {
  const layout = state.layout === 'notebook' || state.layout === 'split' ? state.layout : 'diagram';
  const selection = Array.isArray(state.selection) ? state.selection.slice(0, MAX_SELECTION).map(id).filter((s): s is string => !!s) : [];
  const activeAt = typeof state.activeAt === 'number' && Number.isFinite(state.activeAt) ? Math.min(Math.max(state.activeAt, 0), now) : 0;
  return { view: id(state.view), notebook: id(state.notebook), layout, selection, editing: id(state.editing), activeAt };
}

/**
 * Keeps the window state of every awareness client, filed under the connection
 * that sent it. Awareness updates are relayed between clients unchecked, so a
 * collaborator could overwrite somebody else's state in the shared awareness;
 * here a connection only speaks for the clients it introduced itself, and the
 * windows of a user are read from that user's own connections only.
 */
export class PresenceTracker {
  private readonly docs = new WeakMap<Document, WeakMap<WebSocket, Map<number, WindowState>>>();

  /** Follows the awareness of a loaded document. */
  watch(document: Document): void {
    const bySocket = new WeakMap<WebSocket, Map<number, WindowState>>();
    this.docs.set(document, bySocket);
    document.awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      // the server's own changes (timeouts, closed connections) leave no state behind: see windows()
      const socket = origin as WebSocket;
      const conn = document.connections.get(socket);
      if (!conn) return;
      let states = bySocket.get(socket);
      if (!states) bySocket.set(socket, (states = new Map()));
      for (const client of removed) states.delete(client);
      const now = Date.now();
      for (const client of [...added, ...updated]) {
        if (!conn.clients.has(client)) continue; // another connection's client
        const state = document.awareness.getStates().get(client);
        if (state) states.set(client, readState(state, now));
      }
    });
  }

  /** The windows a connection has open in the document. */
  windows(document: Document, socket: WebSocket): WindowState[] {
    const states = this.docs.get(document)?.get(socket);
    if (!states) return [];
    const live = document.awareness.getStates();
    const own = document.getClients(socket);
    return [...states].filter(([client]) => own.has(client) && live.has(client)).map(([, s]) => s);
  }
}
