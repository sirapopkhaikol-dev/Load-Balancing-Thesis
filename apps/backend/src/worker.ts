import { parentPort, workerData } from 'node:worker_threads';
import type { Task } from '#shared/tasks.ts';
import { createRunner, type DatasetBuffers } from './compute.ts';

export interface Job {
  task: Task;
  body: Uint8Array | null;
  salt: number;
}

export type WorkerReply =
  | { kind: 'ready' }
  | { kind: 'done'; result: number; serviceMs: number; cpuMs: number }
  | { kind: 'failed'; error: string };

const port = parentPort!;
const run = createRunner(workerData as DatasetBuffers);
const reply = (message: WorkerReply) => port.postMessage(message);

/** รันงานเล็กๆ ซ้ำจน V8 แปลเป็นโค้ดเครื่องเต็มที่ ไม่งั้น request แรกๆ จะช้าผิดปกติ */
function warmUp(): void {
  const readings = Buffer.from(JSON.stringify(Array.from({ length: 256 }, (_, i) => i % 17)));
  const text = Buffer.alloc(8192, 'sensor,23.5;');
  const until = performance.now() + 400;
  for (let i = 0; performance.now() < until; i++) {
    run({ type: 'telemetry', size: 0, kernel: 0 }, readings, i);
    run({ type: 'image', size: 64, kernel: 3 + 2 * (i % 4) }, null, i);
    run({ type: 'query', size: 5000, kernel: 0 }, null, i);
    run({ type: 'compress', size: 0, kernel: 0 }, text, i);
  }
}

port.on('message', (job: Job) => {
  const t0 = performance.now();
  const c0 = process.threadCpuUsage();
  try {
    const result = run(job.task, job.body, job.salt);
    const cpu = process.threadCpuUsage(c0);
    reply({ kind: 'done', result, serviceMs: performance.now() - t0, cpuMs: (cpu.user + cpu.system) / 1000 });
  } catch (err) {
    reply({ kind: 'failed', error: err instanceof Error ? err.message : String(err) });
  }
});

warmUp();
reply({ kind: 'ready' });
