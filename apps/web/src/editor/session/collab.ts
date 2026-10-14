import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { api, type Role, type User } from '@/lib/api';
import { ModelStore } from './ModelStore';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface PeerState {
  user: { id: string; name: string; color: string };
  view?: string;
  cursor?: { x: number; y: number } | null;
  selection?: string[];
  editing?: string | null;
}

export interface Peer extends PeerState {
  clientId: number;
}

/** Everything that belongs to one open project. */
export class CollabSession {
  readonly doc = new Y.Doc();
  readonly store: ModelStore;
  readonly provider: HocuspocusProvider;
  status: ConnectionStatus = 'connecting';
  synced = false;
  readOnly: boolean;
  authError: string | null = null;
  /** number of local updates not yet acknowledged by the server */
  unsynced = 0;
  private listeners = new Set<() => void>();
  private peersCache: Peer[] = [];

  constructor(
    readonly projectId: string,
    readonly user: User,
    role: Role,
  ) {
    this.readOnly = role === 'viewer';
    this.store = new ModelStore(this.doc);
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
    });
    const awareness = this.provider.awareness;
    awareness?.setLocalState({
      user: { id: user.id, name: user.name || user.email, color: user.color },
    } satisfies PeerState);
    awareness?.on('change', () => {
      this.peersCache = this.computePeers();
      this.emit();
    });
  }

  private computePeers(): Peer[] {
    const aw = this.provider.awareness;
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
    const aw = this.provider.awareness;
    if (!aw) return;
    const cur = (aw.getLocalState() ?? {}) as PeerState;
    aw.setLocalState({ ...cur, ...patch });
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private version = 0;
  getVersion = () => this.version;

  private emit() {
    this.version++;
    this.listeners.forEach((l) => l());
  }

  destroy(): void {
    this.provider.destroy();
    this.store.destroy();
    this.doc.destroy();
    this.listeners.clear();
  }
}
