import { connect, type AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { createTestApp } from './helpers';

it('stops although a client keeps a connection open that never sent a request', async () => {
  const server = await createTestApp();
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const socket = connect((server.app.server.address() as AddressInfo).port, '127.0.0.1');
  socket.on('error', () => {});
  await new Promise<void>((r) => socket.once('connect', () => r()));
  const cut = new Promise<void>((r) => socket.once('close', () => r()));
  const started = Date.now();
  await server.close();
  await cut;
  expect(Date.now() - started).toBeLessThan(10_000);
}, 30_000);
