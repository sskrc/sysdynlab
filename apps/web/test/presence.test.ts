import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorSession, type PeerState } from '../src/editor/session/collab';

const USER = { id: 'u', name: 'Alice', email: '', color: '#000', avatarUrl: null };

/** A session with a real awareness and no server. */
class TestSession extends EditorSession {
  readonly provider = new HocuspocusProvider({
    name: 'p',
    document: this.doc,
    websocketProvider: new HocuspocusProviderWebsocket({ url: 'ws://127.0.0.1:9', autoConnect: false }),
  });

  constructor() {
    super('p', USER, false);
    this.startPresence();
  }

  get awareness() {
    return this.provider.awareness;
  }

  override destroy() {
    this.provider.destroy();
    super.destroy();
  }
}

const g = globalThis as unknown as { window?: EventTarget; document?: { visibilityState: string } };
const had = { window: g.window, document: g.document };
let session: TestSession;

beforeAll(() => {
  // the activity of the window: what the page listens to
  g.window = new EventTarget();
  g.document = { visibilityState: 'visible' };
});

afterEach(() => {
  session?.destroy();
  vi.useRealTimers();
});

afterAll(() => {
  g.window = had.window;
  g.document = had.document;
});

const local = () => session.awareness!.getLocalState() as PeerState;

describe('presence of this window', () => {
  it('tells when the window was last used', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    session = new TestSession();
    expect(local().activeAt).toBe(1_000_000);
    vi.setSystemTime(1_010_000);
    g.window!.dispatchEvent(new Event('pointerdown'));
    expect(local().activeAt).toBe(1_010_000);
    // not for every key press
    vi.setSystemTime(1_010_500);
    g.window!.dispatchEvent(new Event('keydown'));
    expect(local().activeAt).toBe(1_010_000);
    // nor while the tab is in the background
    vi.setSystemTime(1_020_000);
    g.document!.visibilityState = 'hidden';
    g.window!.dispatchEvent(new Event('visibilitychange'));
    expect(local().activeAt).toBe(1_010_000);
    g.document!.visibilityState = 'visible';
  });

  it('does not adopt a state that another client sent for it', () => {
    session = new TestSession();
    session.setPresence({ view: 'v1', layout: 'diagram' });
    const aw = session.awareness! as unknown as {
      clientID: number;
      states: Map<number, unknown>;
      meta: Map<number, { clock: number; lastUpdated: number }>;
      emit(name: string, args: unknown[]): void;
    };
    // what y-protocols does with a (forged) remote update for our client id
    aw.states.set(aw.clientID, { user: USER, view: 'forged', activeAt: Date.now() + 1e9 });
    aw.meta.set(aw.clientID, { clock: 1000, lastUpdated: Date.now() });
    aw.emit('update', [{ added: [], updated: [aw.clientID], removed: [] }, 'remote']);

    expect(local()).toMatchObject({ view: 'v1', layout: 'diagram' });
    expect(local().activeAt).toBeLessThanOrEqual(Date.now());
    // published again, newer than the forged one
    expect(aw.meta.get(aw.clientID)!.clock).toBeGreaterThan(1000);
    session.setPresence({ notebook: 'n1' });
    expect(local()).toMatchObject({ view: 'v1', notebook: 'n1' });
  });
});
