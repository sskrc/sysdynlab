import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { modelToYDoc, type Model } from '@webvensim/model';
import { api, type Role, type User } from '@/lib/api';
import { ModelStore } from './ModelStore';
import { LOAD_ORIGIN } from './origins';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface PeerState {
  user: { id: string; name: string; color: string; avatarUrl?: string | null };
  view?: string;
  cursor?: { x: number; y: number } | null;
  selection?: string[];
  editing?: string | null;
  /** key of the shared SyntheSim slider being moved */
  slider?: string | null;
  /** notebook open in the main area */
  notebook?: string | null;
  /** notebook cell this user's kernel is running */
  nbRun?: string | null;
  /** text selection in a notebook cell (Yjs relative positions, see notebook/CellEditor) */
  textCursor?: { anchor: unknown; head: unknown } | null;
}

/**
 * Message from the server (see apps/server/src/collab/hocuspocus.ts): something outside the
 * document changed, or the model was changed through the API / by an AI assistant (MCP).
 */
export type CollabNotice =
  | { type: 'project-updated'; reason: 'meta' | 'members' }
  | { type: 'model-edited'; by: { id: string; name: string }; via: 'api' | 'mcp'; count: number }
  /** an AI assistant / script of this user wants cells run here (only a hint: the request is claimed through the API) */
  | { type: 'notebook-run'; requestId: string };

export interface Peer extends PeerState {
  clientId: number;
}

/** Who edits in a session: the signed-in user, or the person an embedding page names. */
export type SessionUser = Pick<User, 'id' | 'name' | 'email' | 'color' | 'avatarUrl'>;

type Awareness = NonNullable<HocuspocusProvider['awareness']>;

/**
 * Everything that belongs to one open model: the shared document, its model snapshot, the
 * connection state and the presence of others. The editor only talks to this; where the
 * document comes from is the subclass's business — a WebVensim server ({@link CollabSession})
 * or the page itself ({@link LocalSession}, for an editor embedded in another application).
 */
export abstract class EditorSession {
  readonly doc = new Y.Doc();
  readonly store: ModelStore;
  status: ConnectionStatus = 'connecting';
  synced = false;
  readOnly: boolean;
  authError: string | null = null;
  /** number of local updates not yet acknowledged by the server */
  unsynced = 0;
  private listeners = new Set<() => void>();
  private noticeListeners = new Set<(n: CollabNotice) => void>();
  private peersCache: Peer[] = [];

  protected constructor(
    readonly projectId: string,
    readonly user: SessionUser,
    readOnly: boolean,
  ) {
    this.readOnly = readOnly;
    this.store = new ModelStore(this.doc);
  }

  /** Presence of the other people in the document (none without a server). */
  abstract get awareness(): Awareness | null;

  /** Publishes our own presence and follows the others'. Called by subclasses that have an awareness. */
  protected startPresence(): void {
    const awareness = this.awareness;
    if (!awareness) return;
    const user = this.user;
    awareness.setLocalState({
      user: { id: user.id, name: user.name || user.email, color: user.color, avatarUrl: user.avatarUrl },
    } satisfies PeerState);
    awareness.on('change', () => {
      this.peersCache = this.computePeers();
      this.emit();
    });
  }

  private computePeers(): Peer[] {
    const aw = this.awareness;
    if (!aw) return [];
    const out: Peer[] = [];
    aw.getStates().forEach((state, clientId) => {
      if (clientId === this.doc.clientID) return;
      const s = state as Partial<PeerState>;
      if (s.user) out.push({ ...(s as PeerState), clientId });
    });
    return out;
  }

  get peers(): Peer[] {
    return this.peersCache;
  }

  setPresence(patch: Partial<PeerState>): void {
    const aw = this.awareness;
    if (!aw) return;
    const cur = (aw.getLocalState() ?? {}) as PeerState;
    aw.setLocalState({ ...cur, ...patch });
  }

  /** Server notices, e.g. that the project was renamed. */
  onNotice(l: (n: CollabNotice) => void): () => void {
    this.noticeListeners.add(l);
    return () => this.noticeListeners.delete(l);
  }

  protected notify(n: CollabNotice): void {
    this.noticeListeners.forEach((l) => l(n));
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private version = 0;
  getVersion = () => this.version;

  protected emit() {
    this.version++;
    this.listeners.forEach((l) => l());
  }

  destroy(): void {
    this.store.destroy();
    this.doc.destroy();
    this.listeners.clear();
    this.noticeListeners.clear();
  }
}

/** A project on the WebVensim server, edited together through Hocuspocus. */
export class CollabSession extends EditorSession {
  readonly provider: HocuspocusProvider;

  constructor(projectId: string, user: User, role: Role) {
    super(projectId, user, role === 'viewer');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.provider = new HocuspocusProvider({
      url: `${proto}://${location.host}/collab`,
      name: projectId,
      document: this.doc,
      token: async () => (await api.collabToken(projectId)).token,
      onStatus: ({ status }) => {
        this.status = status as ConnectionStatus;
        this.emit();
      },
      onSynced: ({ state }) => {
        this.synced = state;
        this.emit();
      },
      onAuthenticated: ({ scope }) => {
        this.readOnly = scope === 'readonly';
        this.authError = null;
        this.emit();
      },
      onUnsyncedChanges: ({ number }) => {
        const was = this.unsynced > 0;
        this.unsynced = number;
        if (was !== number > 0) this.emit();
      },
      onAuthenticationFailed: ({ reason }) => {
        this.authError = reason || 'forbidden';
        this.emit();
      },
      onStateless: ({ payload }) => {
        let notice: CollabNotice;
        try {
          notice = JSON.parse(payload) as CollabNotice;
        } catch {
          return;
        }
        this.notify(notice);
      },
    });
    this.startPresence();
  }

  get awareness(): Awareness | null {
    return this.provider.awareness;
  }

  override destroy(): void {
    this.provider.destroy();
    super.destroy();
  }
}

/**
 * A document that lives in this page only: no server, no other people. The page that
 * created it reads and writes the model itself (see `src/embed`). It is synced and
 * "connected" from the start.
 */
export class LocalSession extends EditorSession {
  constructor(projectId: string, user: SessionUser, opts: { readOnly?: boolean; model?: Model } = {}) {
    super(projectId, user, !!opts.readOnly);
    if (opts.model) modelToYDoc(opts.model, this.doc, LOAD_ORIGIN);
    this.status = 'connected';
    this.synced = true;
  }

  get awareness(): Awareness | null {
    return null;
  }
}
