import { parseArgs } from 'node:util';
import { startBackend } from './server.ts';

const { values: v } = parseArgs({
  options: {
    id: { type: 'string', default: 'B0' },
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '9100' },
    workers: { type: 'string', default: '3' },
    'max-queue': { type: 'string', default: '2000' },
    cores: { type: 'string' },
    commit: { type: 'string' },
  },
});

const backend = await startBackend({
  id: v.id,
  host: v.host,
  port: Number(v.port),
  workers: Number(v.workers),
  maxQueue: Number(v['max-queue']),
  cores: v.cores,
  commit: v.commit,
});
console.log(`${new Date().toISOString()} backend ${v.id} ready on ${v.host}:${backend.port} with ${v.workers} workers`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => backend.close().then(() => process.exit(0)));
}
