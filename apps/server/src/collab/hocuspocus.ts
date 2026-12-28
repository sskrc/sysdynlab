import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Hocuspocus, type Document } from '@hocuspocus/server';
import { eq } from 'drizzle-orm';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import type { Config } from '../config';
import type { Db } from '../db';
import { projects, users, type Role } from '../db/schema';
import { signToken, verifyToken } from '../lib/crypto';
import { getRole } from '../projects/access';
import { PresenceTracker, type WindowState } from './presence';

export const COLLAB_PATH = '/collab';
const TOKEN_TTL_S = 10 * 60;

interface CollabTokenPayload {
  p: string; // project id
  u: string; // user id
  r: Role;
  exp: number;
}

/**
 * Stateless message to the editors of a project: reload the project's details
 * (name, members, ...), or: the model was changed through the API / by an AI assistant.
 */
export type CollabNotice =
  | { type: 'project-updated'; reason: 'meta' | 'members' }
  | { type: 'model-edited'; by: { id: string; name: string }; via: 'api' | 'mcp'; count: number }
  /**
   * An AI assistant / script asked to run notebook cells in this user's browser. Only a
   * hint: the page fetches the request with its session (POST /api/notebook-runs/:id/claim),
   * because clients can broadcast stateless messages to each other.
   */
  | { type: 'notebook-run'; requestId: string };

/** An editor window of a user: what it shows (see ./presence.ts). */
export interface OpenWindow extends WindowState {
  projectId: string;
  role: Role;
}

/** Context attached to each Hocuspocus connection (available in hooks as `context`). */
export interface CollabContext {
  user: { id: string; name: string; color: string };
  role: Role;
  projectId: string;
}

type Logger = {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Collab {
  hocuspocus: Hocuspocus;
  /** Handles WebSocket upgrades on COLLAB_PATH for the given HTTP server. */
  attach(server: HttpServer): void;
  issueToken(projectId: string, userId: string, role: Role): string;
  /** The in-memory document if somebody is connected to the project. */
  liveDocument(projectId: string): Document | undefined;
  /** Current Yjs state (live document if loaded, otherwise database). Null if the project does not exist. */
  readState(projectId: string): Promise<Uint8Array | null>;
  /** Applies a change through Hocuspocus so that connected clients receive it; persists immediately. */
  mutate(projectId: string, fn: (doc: Y.Doc) => void): Promise<void>;
  /** Forces the given user's connections to reconnect (and re-authenticate) after an access change. */
  refreshUserAccess(projectId: string, userId: string): void;
  /**
   * Tells the editors connected to the project that something outside the
   * document changed (e.g. its name), as a Hocuspocus stateless message.
   */
  notify(projectId: string, notice: CollabNotice): void;
  /** Sends a notice to the given user's editors of the project (not to viewers' read-only connections). Returns how many got it. */
  notifyUser(projectId: string, userId: string, notice: CollabNotice): number;
  /** The editor windows the user has open (in all projects, or in one), most recently used first. */
  openWindows(userId: string, projectId?: string): OpenWindow[];
  /** Disconnects everybody from a (deleted) project. */
  closeProject(projectId: string): void;
  close(): Promise<void>;
}

export interface CollabHooks {
  /** called after a project's document was written to the database */
  onStored?(projectId: string): void;
}

export function createCollab(db: Db, config: Config, log: Logger, hooks: CollabHooks = {}): Collab {
  async function loadState(projectId: string): Promise<Uint8Array | null> {
    const [row] = await db.select({ ydoc: projects.ydoc }).from(projects).where(eq(projects.id, projectId)).limit(1);
    return row?.ydoc ?? null;
  }

  async function saveState(projectId: string, state: Uint8Array): Promise<void> {
    await db.update(projects).set({ ydoc: state, updatedAt: new Date() }).where(eq(projects.id, projectId));
  }

  let closing = false;
  const presence = new PresenceTracker();

  const hocuspocus = new Hocuspocus({
    name: 'sysdynlab',
    quiet: true,
    debounce: 2000,
    maxDebounce: 10000,
    timeout: 30000,

    async onAuthenticate({ token, documentName, connectionConfig }): Promise<CollabContext> {
      const payload = verifyToken<CollabTokenPayload>(config.sessionSecret, 'collab', token);
      // Throwing an object without `message` makes Hocuspocus deny quietly.
      if (!payload || payload.p !== documentName || !UUID_RE.test(documentName)) throw { reason: 'invalid-token' };
      const role = await getRole(db, documentName, payload.u);
      if (!role) throw { reason: 'forbidden' };
      const [user] = await db
        .select({ id: users.id, name: users.name, color: users.color })
        .from(users)
        .where(eq(users.id, payload.u))
        .limit(1);
      if (!user) throw { reason: 'forbidden' };
      connectionConfig.readOnly = role === 'viewer';
      return { user, role, projectId: documentName };
    },

    async onLoadDocument({ document, documentName }) {
      const state = await loadState(documentName);
      if (!state) throw new Error(`Project ${documentName} not found`);
      Y.applyUpdate(document, state);
    },

    async afterLoadDocument({ document }) {
      presence.watch(document);
    },

    async onStoreDocument({ document, documentName }) {
      if (closing) return; // already persisted by close()
      await saveState(documentName, Y.encodeStateAsUpdate(document));
      hooks.onStored?.(documentName);
    },
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });

  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path !== COLLAB_PATH && path !== `${COLLAB_PATH}/`) return; // other upgrade handlers may exist
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', (err) => log.warn({ err: err.message }, 'collab websocket error'));
      hocuspocus.handleConnection(ws, req);
    });
  }

  const attached: HttpServer[] = [];

  return {
    hocuspocus,

    attach(server) {
      server.on('upgrade', handleUpgrade);
      attached.push(server);
    },

    issueToken(projectId, userId, role) {
      return signToken(config.sessionSecret, 'collab', {
        p: projectId,
        u: userId,
        r: role,
        exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_S,
      });
    },

    liveDocument(projectId) {
      return hocuspocus.documents.get(projectId);
    },

    async readState(projectId) {
      const live = hocuspocus.documents.get(projectId) ?? (await hocuspocus.loadingDocuments.get(projectId)?.catch(() => undefined));
      if (live) return Y.encodeStateAsUpdate(live);
      return loadState(projectId);
    },

    async mutate(projectId, fn) {
      const conn = await hocuspocus.openDirectConnection(projectId, { system: true });
      try {
        await conn.transact((doc) => fn(doc));
      } finally {
        await conn.disconnect();
      }
    },

    refreshUserAccess(projectId, userId) {
      const doc = hocuspocus.documents.get(projectId);
      if (!doc) return;
      for (const conn of doc.getConnections()) {
        const ctx = conn.context as Partial<CollabContext> | undefined;
        if (ctx?.user?.id === userId) {
          try {
            conn.webSocket.close(4000, 'access-changed');
          } catch (err) {
            log.warn({ err: (err as Error).message }, 'failed to close collab connection');
          }
        }
      }
    },

    notify(projectId, notice) {
      hocuspocus.documents.get(projectId)?.broadcastStateless(JSON.stringify(notice));
    },

    notifyUser(projectId, userId, notice) {
      const doc = hocuspocus.documents.get(projectId);
      if (!doc) return 0;
      let n = 0;
      for (const conn of doc.getConnections()) {
        const ctx = conn.context as Partial<CollabContext> | undefined;
        if (ctx?.user?.id !== userId || ctx.role === 'viewer' || conn.readOnly) continue;
        conn.sendStateless(JSON.stringify(notice));
        n++;
      }
      return n;
    },

    openWindows(userId, projectId) {
      const one = projectId ? hocuspocus.documents.get(projectId) : undefined;
      const docs = projectId ? (one ? [one] : []) : [...hocuspocus.documents.values()];
      const out: OpenWindow[] = [];
      for (const doc of docs) {
        for (const conn of doc.getConnections()) {
          const ctx = conn.context as Partial<CollabContext> | undefined;
          if (ctx?.user?.id !== userId || !ctx.role) continue;
          for (const w of presence.windows(doc, conn.webSocket)) out.push({ ...w, projectId: doc.name, role: ctx.role });
        }
      }
      return out.sort((a, b) => b.activeAt - a.activeAt);
    },

    closeProject(projectId) {
      const doc = hocuspocus.documents.get(projectId);
      if (!doc) return;
      for (const conn of doc.getConnections()) {
        try {
          conn.webSocket.close(4004, 'project-deleted');
        } catch {
          /* ignore */
        }
      }
    },

    async close() {
      for (const s of attached) s.off('upgrade', handleUpgrade);
      for (const client of wss.clients) client.terminate();
      await new Promise((r) => setTimeout(r, 50));
      // Persist pending changes before shutting down.
      for (const doc of [...hocuspocus.documents.values()]) {
        try {
          await saveState(doc.name, Y.encodeStateAsUpdate(doc));
        } catch (err) {
          log.error({ err, project: doc.name }, 'failed to persist document on shutdown');
        }
      }
      closing = true;
      hocuspocus.closeConnections();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
