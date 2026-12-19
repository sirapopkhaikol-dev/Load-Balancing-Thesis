import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadWorkload } from '#shared/workload.ts';
import { Client } from './client.ts';
import { runOpenLoop } from './open-loop.ts';
import { writeCsv } from './output.ts';
import { buildSchedule } from './schedule.ts';
import { summarize } from './summary.ts';

const { values: v } = parseArgs({
  options: {
    target: { type: 'string', multiple: true, default: ['http://127.0.0.1:8080'] },
    workload: { type: 'string' },
    rps: { type: 'string', default: '50' },
    seconds: { type: 'string', default: '10' },
    warmup: { type: 'string', default: '0' },
    seed: { type: 'string', default: '1' },
    out: { type: 'string' },
  },
});
if (!v.workload) throw new Error('--workload <file.yaml> is required');

const workload = loadWorkload(v.workload);
const seconds = Number(v.seconds);
const warmupS = Number(v.warmup);
const startedAt = new Date().toISOString();

const client = new Client(v.target.map((t) => new URL(t)));
const samples = await runOpenLoop(client, buildSchedule(workload, { seed: Number(v.seed), rps: Number(v.rps), seconds }));
client.close();

const summary = {
  workload: workload.name, target: v.target, rps: Number(v.rps), seconds, warmupS, seed: Number(v.seed), startedAt,
  ...summarize(samples, { warmupS, seconds }),
};
if (v.out) {
  mkdirSync(v.out, { recursive: true });
  writeCsv(join(v.out, 'requests.csv.gz'), samples);
  writeFileSync(join(v.out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
}
console.log(JSON.stringify(summary));
