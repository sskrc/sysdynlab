import { existsSync } from 'node:fs';
import { buildApp } from './app';
import { loadConfig } from './config';

async function main() {
  // Settings from ./.env (e.g. apps/server/.env in development); variables already
  // set in the environment take precedence.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const config = loadConfig();
  const server = await buildApp(config);
  const { app } = server;

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info(`${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await server.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    `SysDynLab server ready on http://${config.host}:${config.port} (public URL ${config.publicUrl}, ` +
      `db ${server.database.driver}, collab ws path /collab, OIDC providers: ${config.oidcProviders.map((p) => p.id).join(', ') || 'none'})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
