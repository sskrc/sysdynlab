import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/sessions';
import { findUserToken } from '../auth/tokens';
import type { AppContext } from '../context';
import { HttpError } from '../lib/errors';
import { parseBody } from '../lib/validation';
import { pythonClient } from './pythonClient';
import { skillZip, type SkillKey } from './skill';

const ZIP = { type: 'application/zip', name: 'sysdynlab-skill.zip' };
const PY = { type: 'text/x-python; charset=utf-8', name: 'sysdynlab.py' };

const keyBody = z.object({ token: z.string().max(200) });

/**
 * Downloads for connecting AI agents and scripts. `GET` gives them without a
 * token (only the server's URL), publicly. `POST` with `{ token }` writes one
 * of the signed-in user's API tokens into them, so that they work as they are
 * (the settings page offers these right after creating a token).
 */
export function registerIntegrationRoutes(app: FastifyInstance, ctx: AppContext) {
  const url = ctx.config.publicUrl;
  let zip: Buffer | null = null;

  const send = (reply: FastifyReply, file: { type: string; name: string }, data: string | Buffer, secret: boolean) =>
    reply
      .header('content-type', file.type)
      .header('content-disposition', `attachment; filename="${file.name}"`)
      .header('cache-control', secret ? 'no-store' : 'no-cache')
      .send(data);

  /** The token in the request body, if it is one of the user's (from a browser session: tokens do not hand out tokens). */
  async function ownKey(req: FastifyRequest): Promise<SkillKey> {
    const user = requireUser(req);
    if (!req.sessionId) throw new HttpError(403, 'session_required', 'Log in with a browser session to download files with a token');
    const { token } = parseBody(keyBody, req.body);
    const found = await findUserToken(ctx.db, user.id, token);
    if (!found) throw new HttpError(404, 'token_not_found', 'This API token does not exist (any more)');
    return { token, readOnly: found.readOnly };
  }

  app.get('/api/integrations/skill.zip', async (_req, reply) => send(reply, ZIP, (zip ??= skillZip(url)), false));
  app.post('/api/integrations/skill.zip', async (req, reply) => send(reply, ZIP, skillZip(url, await ownKey(req)), true));

  app.get('/api/integrations/sysdynlab.py', async (_req, reply) => send(reply, PY, pythonClient(url), false));
  app.post('/api/integrations/sysdynlab.py', async (req, reply) => send(reply, PY, pythonClient(url, (await ownKey(req)).token), true));
}
