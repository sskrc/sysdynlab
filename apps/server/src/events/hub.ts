/** Who caused an event (null when the user did it themselves, e.g. accepting an invitation). */
export type EventActor = { id: string; name: string } | null;

/**
 * Events pushed to the browsers of a user over Server-Sent Events (GET /api/events),
 * so that lists stay current without polling.
 */
export type UserEvent =
  /** the user gained access to a project (created, duplicated, shared with them, invitation accepted) */
  | { type: 'project-added'; projectId: string; projectName: string; by: EventActor }
  /**
   * something shown in the project list changed:
   * `meta` name/description, `members` members or roles, `content` the model (last update time)
   */
  | { type: 'project-updated'; projectId: string; reason: 'meta' | 'members' | 'content' }
  /** the user lost access to a project (removed from it, left it, or it was deleted) */
  | { type: 'project-removed'; projectId: string; projectName: string; by: EventActor; deleted: boolean };

interface Stream {
  send(event: UserEvent): void;
  end(): void;
}

/**
 * In-process fan-out of user events to their open event streams.
 * With several server instances this would be backed by a pub/sub channel
 * (PostgreSQL LISTEN/NOTIFY, Redis, ...) instead.
 */
export class EventHub {
  private streams = new Map<string, Set<Stream>>();

  /** Registers an open stream of the user; returns the function that removes it. */
  subscribe(userId: string, stream: Stream): () => void {
    let set = this.streams.get(userId);
    if (!set) this.streams.set(userId, (set = new Set()));
    set.add(stream);
    return () => {
      set.delete(stream);
      if (set.size === 0 && this.streams.get(userId) === set) this.streams.delete(userId);
    };
  }

  connectionCount(userId: string): number {
    return this.streams.get(userId)?.size ?? 0;
  }

  publish(userIds: Iterable<string>, event: UserEvent): void {
    for (const id of new Set(userIds)) {
      for (const s of this.streams.get(id) ?? []) s.send(event);
    }
  }

  /** Ends all streams (server shutdown); browsers reconnect to the next server. */
  close(): void {
    for (const set of this.streams.values()) for (const s of set) s.end();
    this.streams.clear();
  }
}
