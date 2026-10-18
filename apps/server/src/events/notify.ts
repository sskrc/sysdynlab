import type { UserRow } from '../auth/users';
import type { AppContext } from '../context';
import { memberIds } from '../projects/access';
import type { EventActor, UserEvent } from './hub';

export const actor = (user: Pick<UserRow, 'id' | 'name' | 'email'>): EventActor => ({ id: user.id, name: user.name || user.email || '' });

/**
 * Tells everybody who sees the project that its details (name, members, roles)
 * changed: the open editors over their collaboration connection, and all
 * members' project lists over the event stream.
 */
export async function notifyProjectChanged(ctx: Pick<AppContext, 'db' | 'events' | 'log' | 'collab'>, projectId: string, reason: 'meta' | 'members', except: string[] = []) {
  ctx.collab.notify(projectId, { type: 'project-updated', reason });
  await notifyMembers(ctx, projectId, { type: 'project-updated', projectId, reason }, except);
}

/**
 * Sends `event` to every current member of the project. Never throws: a failed
 * notification must not fail the request that caused it.
 */
export async function notifyMembers(ctx: Pick<AppContext, 'db' | 'events' | 'log'>, projectId: string, event: UserEvent, except: string[] = []) {
  try {
    const ids = await memberIds(ctx.db, projectId);
    ctx.events.publish(
      ids.filter((id) => !except.includes(id)),
      event,
    );
  } catch (err) {
    ctx.log.warn({ err, projectId }, 'failed to notify project members');
  }
}
