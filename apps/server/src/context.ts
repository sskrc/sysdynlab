import type { FastifyBaseLogger } from 'fastify';
import type { Config } from './config';
import type { Collab } from './collab/hocuspocus';
import type { Db } from './db';
import type { OidcManager } from './auth/oidc';
import type { EventHub } from './events/hub';
import type { NotebookRuns } from './notebooks/runs';

/** Shared services handed to all route modules. */
export interface AppContext {
  config: Config;
  db: Db;
  log: FastifyBaseLogger;
  collab: Collab;
  oidc: OidcManager;
  /** pushes events to the users' browsers (GET /api/events) */
  events: EventHub;
  /** notebook cells run for scripts and AI assistants in the users' browsers */
  notebookRuns: NotebookRuns;
}
