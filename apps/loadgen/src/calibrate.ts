import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { loadCluster, type BackendConfig } from '#shared/cluster.ts';
import { Rng } from '#shared/rng.ts';
import type { Task } from '#shared/tasks.ts';
import { drawTask, loadWorkload } from '#shared/workload.ts';
import { Client } from './client.ts';

/**
 * วัดว่าแต่ละ backend ทำงานได้เร็วแค่ไหน โดยยิงตรงไม่ผ่าน LB ทุกตัวพร้อมกัน
 *
 *   idle  ทีละ 1 request ต่อ backend                เวลาของงานเมื่อเครื่องว่าง
 *   full  worker ไม่มีเวลาว่างเลย (ส่งเกินไว้ 2 เท่า)   เวลาของงานเมื่อเครื่องเต็ม และกำลังสูงสุด
 *
 * ต้องวัดแบบ full ด้วย เพราะ backend บนเครื่องเดียวกันแย่ง memory และความร้อนกัน งานจึงช้าลงเมื่อเครื่องเต็ม
 */
const { values: v } = parseArgs({
  options: {
    cluster: { type: 'string' },
    workload: { type: 'string', multiple: true },
    seconds: { type: 'string', default: '15' },
    out: { type: 'string' },
  },
});
if (!v.cluster || !v.workload || !v.out) throw new Error('--cluster, --workload and --out are required');

const cluster = loadCluster(v.cluster);
const seconds = Number(v.seconds);
const rows = ['workload,mode,backend,type,size,kernel,service_ms,cpu_ms'];
const capacity: Record<string, { total: number; perBackend: Record<string, number> }> = {};

for (const file of v.workload) {
  const workload = loadWorkload(file);
  for (const mode of ['idle', 'full'] as const) {
    const perBackend = await Promise.all(cluster.backends.map(async (b) => {
      const rng = new Rng(99);
      const record = (task: Task, serviceMs: number, cpuMs: number) =>
        rows.push([workload.name, mode, b.id, task.type, task.size, task.kernel, serviceMs.toFixed(3), cpuMs.toFixed(3)].join(','));
      const rps = await closedLoop(b, mode === 'idle' ? 1 : b.workers * 2, seconds, () => drawTask(workload, rng), record);
      return [b.id, rps] as const;
    }));
    if (mode === 'full') {
      capacity[workload.name] = { total: perBackend.reduce((sum, [, rps]) => sum + rps, 0), perBackend: Object.fromEntries(perBackend) };
    }
  }
}

mkdirSync(v.out, { recursive: true });
writeFileSync(join(v.out, 'service-times.csv.gz'), gzipSync(`${rows.join('\n')}\n`));
writeFileSync(join(v.out, 'capacity.json'), `${JSON.stringify(capacity, null, 2)}\n`);
console.log(JSON.stringify(capacity));

/** ให้มี request ค้างอยู่ที่ backend จำนวนคงที่ตลอดเวลา คืนจำนวนงานที่เสร็จต่อวินาที (ไม่นับช่วง 20% แรก) */
function closedLoop(
  backend: BackendConfig, concurrency: number, duration: number,
  draw: () => Task, record: (task: Task, serviceMs: number, cpuMs: number) => void,
): Promise<number> {
  const client = new Client(new URL(`http://${backend.host.address}:${backend.port}`));
  const start = performance.now();
  const measureFrom = start + duration * 200;
  const stopAt = start + duration * 1000;
  let completed = 0;
  let active = concurrency;
  return new Promise((resolve, reject) => {
    const next = () => {
      if (performance.now() >= stopAt) {
        if (--active === 0) {
          client.close();
          resolve(completed / (duration * 0.8));
        }
        return;
      }
      const task = draw();
      client.send(task, (reply) => {
        if (reply.status !== 200) return reject(new Error(`${backend.id}: ${task.type} answered ${reply.status} ${reply.error}`));
        const now = performance.now();
        if (now >= measureFrom && now < stopAt) {
          completed++;
          record(task, reply.serviceMs, reply.cpuMs);
        }
        next();
      });
    };
    for (let i = 0; i < concurrency; i++) next();
  });
}
