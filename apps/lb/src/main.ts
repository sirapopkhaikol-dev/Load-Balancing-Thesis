import { parseArgs } from 'node:util';
import { loadCluster } from '#shared/cluster.ts';
import { createPolicy } from './policies/index.ts';
import { startLoadBalancer } from './proxy.ts';

const { values: v } = parseArgs({
  options: {
    cluster: { type: 'string' },
    policy: { type: 'string', default: 'rr' },
    'timeout-ms': { type: 'string', default: '10000' },
    commit: { type: 'string', default: '' },
  },
});
if (!v.cluster) throw new Error('--cluster <file.yaml> is required');

const cluster = loadCluster(v.cluster);
const lb = await startLoadBalancer({
  bind: cluster.lb.bind,
  port: cluster.lb.port,
  targets: cluster.backends.map((b) => ({ ...b, address: b.host.address })),
  policy: createPolicy(v.policy),
  timeoutMs: Number(v['timeout-ms']),
  commit: v.commit,
});
console.log(`${new Date().toISOString()} lb ready on ${cluster.lb.bind}:${lb.port} policy=${v.policy} backends=${cluster.backends.map((b) => b.id)}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => lb.close().then(() => process.exit(0)));
}
