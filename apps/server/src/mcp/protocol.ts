import { z } from 'zod';

/**
 * A minimal Model Context Protocol server: JSON-RPC 2.0 over the "Streamable
 * HTTP" transport, stateless (every POST is answered with a JSON response; no
 * sessions, no server-initiated messages), offering tools only.
 * See https://modelcontextprotocol.io/specification
 */

/** Newest first; the first one is offered to clients that ask for an unknown version. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export const JSONRPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

type JsonRpcId = string | number | null;

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** A tool; `C` is what the transport hands to every call (the user, ...). */
export interface Tool<C, A = Record<string, unknown>> {
  name: string;
  title: string;
  description: string;
  /** validates the arguments */
  input: z.ZodType<A>;
  /** advertised JSON schema (default: generated from `input`) */
  schema?: z.ZodType;
  /** changes data: hidden from clients that may only read */
  write?: boolean;
  annotations?: Omit<ToolAnnotations, 'title'>;
  run(args: A, ctx: C): Promise<unknown>;
}

/** An error the model should see as the tool's result (so it can correct itself). */
export class ToolError extends Error {}

/** A tool result with its own content blocks (e.g. images) next to the structured data. */
export class ToolContent {
  constructor(
    readonly content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[],
    readonly structured?: Record<string, unknown>,
  ) {}
}

export interface ServerInfo {
  name: string;
  title: string;
  version: string;
  instructions: string;
}

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const s = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function issueText(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`)
    .join('; ');
}

export class McpServer<C> {
  private readonly tools = new Map<string, Tool<C, never>>();
  private listCache = new Map<boolean, unknown[]>();

  constructor(
    private readonly info: ServerInfo,
    /** how a thrown error is shown to the model (null: not an expected error, report it as internal) */
    private readonly describeError: (e: unknown) => string | null,
  ) {}

  tool<A>(t: Tool<C, A>): void {
    this.tools.set(t.name, t as unknown as Tool<C, never>);
    this.listCache.clear();
  }

  private listTools(canWrite: boolean): unknown[] {
    let list = this.listCache.get(canWrite);
    if (!list) {
      list = [...this.tools.values()]
        .filter((t) => canWrite || !t.write)
        .map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: jsonSchema(t.schema ?? t.input),
          annotations: { title: t.title, openWorldHint: false, ...t.annotations },
        }));
      this.listCache.set(canWrite, list);
    }
    return list;
  }

  private async callTool(params: unknown, ctx: C, canWrite: boolean): Promise<unknown> {
    if (!isObject(params) || typeof params.name !== 'string') throw new RpcError(JSONRPC.INVALID_PARAMS, 'params.name is required');
    const tool = this.tools.get(params.name);
    if (!tool || (tool.write && !canWrite)) {
      throw new RpcError(JSONRPC.INVALID_PARAMS, tool ? `Tool ${params.name} needs an API token that may change data` : `Unknown tool: ${params.name}`);
    }
    const parsed = tool.input.safeParse(params.arguments ?? {});
    if (!parsed.success) return toolError(`Invalid arguments: ${issueText(parsed.error)}`);
    try {
      const out = await tool.run(parsed.data as never, ctx);
      if (out instanceof ToolContent) return { content: out.content, ...(out.structured ? { structuredContent: out.structured } : {}) };
      if (typeof out === 'string') return { content: [{ type: 'text', text: out }] };
      return { content: [{ type: 'text', text: JSON.stringify(out) }], ...(isObject(out) ? { structuredContent: out } : {}) };
    } catch (e) {
      const message = e instanceof ToolError ? e.message : this.describeError(e);
      if (message === null) throw e;
      return toolError(message);
    }
  }

  private async dispatch(msg: Record<string, unknown>, ctx: C, canWrite: boolean): Promise<unknown> {
    const params = msg.params;
    switch (msg.method) {
      case 'initialize': {
        const requested = isObject(params) && typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        return {
          protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: this.info.name, title: this.info.title, version: this.info.version },
          instructions: this.info.instructions,
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: this.listTools(canWrite) };
      case 'tools/call':
        return this.callTool(params, ctx, canWrite);
      default:
        throw new RpcError(JSONRPC.METHOD_NOT_FOUND, `Method not found: ${String(msg.method)}`);
    }
  }

  private async handleOne(msg: unknown, ctx: C, canWrite: boolean): Promise<JsonRpcResponse | null> {
    if (!isObject(msg) || msg.jsonrpc !== '2.0') {
      return { jsonrpc: '2.0', id: null, error: { code: JSONRPC.INVALID_REQUEST, message: 'Invalid JSON-RPC message' } };
    }
    const id = msg.id;
    const isRequest = typeof msg.method === 'string' && (typeof id === 'string' || typeof id === 'number');
    if (!isRequest) {
      // notifications (e.g. notifications/initialized) and responses need no answer
      if (typeof msg.method === 'string' || 'result' in msg || 'error' in msg) return null;
      return { jsonrpc: '2.0', id: null, error: { code: JSONRPC.INVALID_REQUEST, message: 'Invalid JSON-RPC message' } };
    }
    try {
      return { jsonrpc: '2.0', id: id as JsonRpcId, result: await this.dispatch(msg, ctx, canWrite) };
    } catch (e) {
      if (e instanceof RpcError) return { jsonrpc: '2.0', id: id as JsonRpcId, error: { code: e.code, message: e.message } };
      throw e;
    }
  }

  /**
   * Handles the body of a POST: one message or a batch. Returns the response
   * body, or null when there is nothing to answer (HTTP 202).
   */
  async handle(body: unknown, ctx: C, canWrite: boolean): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
    if (Array.isArray(body)) {
      if (!body.length) return { jsonrpc: '2.0', id: null, error: { code: JSONRPC.INVALID_REQUEST, message: 'Empty batch' } };
      const out: JsonRpcResponse[] = [];
      for (const m of body) {
        const r = await this.handleOne(m, ctx, canWrite);
        if (r) out.push(r);
      }
      return out.length ? out : null;
    }
    return this.handleOne(body, ctx, canWrite);
  }
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function toolError(message: string) {
  return { content: [{ type: 'text', text: message }], isError: true };
}
