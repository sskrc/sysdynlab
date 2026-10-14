import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/sessions';
import type { AppContext } from '../context';
import { parseBody, parseUuid } from '../lib/validation';
import { requireRole } from '../projects/access';

const tokenBody = z.object({ projectId: z.string() });

export function registerCollabRoutes(app: FastifyInstance, ctx: AppContext) {
  app.post('/api/collab/token', async (req) => {
    const user = requireUser(req);
    const body = parseBody(tokenBody, req.body);
    const projectId = parseUuid(body.projectId, 'project_not_found');
    const role = await requireRole(ctx.db, projectId, user.id, 'viewer');
    return { token: ctx.collab.issueToken(projectId, user.id, role), role };
  });
}
