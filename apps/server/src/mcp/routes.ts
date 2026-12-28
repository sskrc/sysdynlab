import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { mcpInstructions } from '../integrations/guide';
import { JSONRPC } from './protocol';
import { createMcpServer } from './tools';

export const MCP_PATH = '/api/mcp';
const VERSION = '0.1.0';

/**
 * MCP endpoint for AI assistants (Claude, ChatGPT, Cursor, ...), authenticated
 * with a personal API token: `Authorization: Bearer sdlt_...`. Read-only
 * tokens only see the tools that do not change anything.
 */
export function registerMcpRoutes(app: FastifyInstance, ctx: AppContext) {
  const server = createMcpServer(ctx, VERSION, mcpInstructions(ctx.config.publicUrl));

  app.post(MCP_PATH, async (req, reply) => {
    const user = req.user;
    if (!user) {
      reply.header('www-authenticate', 'Bearer realm="SysDynLab"');
      return reply.status(401).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Authentication required: send a SysDynLab API token as "Authorization: Bearer sdlt_..."' },
      });
    }
    try {
      const out = await server.handle(req.body, { app: ctx, user }, !req.apiToken?.readOnly);
      if (out === null) return reply.status(202).send();
      return reply.header('content-type', 'application/json; charset=utf-8').send(out);
    } catch (err) {
      req.log.error({ err }, 'MCP request failed');
      return reply.status(500).send({ jsonrpc: '2.0', id: null, error: { code: JSONRPC.INTERNAL_ERROR, message: 'Internal server error' } });
    }
  });

  // no server-initiated messages (stateless): there is no event stream to open and no session to end
  const notAllowed = async (_req: unknown, reply: import('fastify').FastifyReply) =>
    reply.status(405).header('allow', 'POST').send({ error: { code: 'method_not_allowed', message: 'Use POST' } });
  app.get(MCP_PATH, notAllowed);
  app.delete(MCP_PATH, notAllowed);
}
