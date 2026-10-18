import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { pythonClient } from './pythonClient';
import { skillZip } from './skill';

/**
 * Downloads for connecting AI agents and scripts. They contain no secrets
 * (only the server's URL), so they are public: the API token stays with the user.
 */
export function registerIntegrationRoutes(app: FastifyInstance, ctx: AppContext) {
  const url = ctx.config.publicUrl;
  let zip: Buffer | null = null;

  app.get('/api/integrations/skill.zip', async (_req, reply) => {
    zip ??= skillZip(url);
    return reply
      .header('content-type', 'application/zip')
      .header('content-disposition', 'attachment; filename="webvensim-skill.zip"')
      .header('cache-control', 'no-cache')
      .send(zip);
  });

  app.get('/api/integrations/webvensim.py', async (_req, reply) =>
    reply
      .header('content-type', 'text/x-python; charset=utf-8')
      .header('content-disposition', 'attachment; filename="webvensim.py"')
      .header('cache-control', 'no-cache')
      .send(pythonClient(url)),
  );
}
