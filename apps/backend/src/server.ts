import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { availableParallelism, freemem, totalmem } from 'node:os';
import { BadRequestError, hasBody, LIMITS, parseTask } from '#shared/tasks.ts';
import { createDataset, type DatasetBuffers } from './compute.ts';
import { cpuWaitMs, CpuSampler, parseCores } from './cpu.ts';
import { CancelledError, QueueFullError, TaskFailedError, WorkerPool } from './pool.ts';

export interface BackendOptions {
  id: string;
  host: string;
  port: number;
  workers: number;
  maxQueue: number;
  /** คอร์ที่ถูกตรึงไว้ ใช้คำนวณ CPU utilization เท่านั้น (การตรึงจริงทำด้วย taskset ตอนสั่งรัน) */
  cores?: string;
  commit?: string;
  dataset?: DatasetBuffers;
}

export interface Backend {
  port: number;
  close: () => Promise<void>;
}

class TooLargeError extends Error {}

export async function startBackend(opts: BackendOptions): Promise<Backend> {
  const pool = await WorkerPool.create(opts.workers, opts.maxQueue, opts.dataset ?? createDataset());
  const cores = opts.cores ? parseCores(opts.cores) : Array.from({ length: availableParallelism() }, (_, i) => i);
  const cpu = new CpuSampler(cores, opts.workers);
  const counts = { received: 0, completed: 0, failed: 0, rejected: 0, cancelled: 0 };
  const startedAt = Date.now();
  let salt = 0;

  const sendJson = (res: ServerResponse, status: number, body: object) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'x-backend': opts.id });
    res.end(text);
  };

  const server = createServer(async (req, res) => {
    const url = req.url ?? '/';
    if (url === '/healthz') return sendJson(res, 200, { id: opts.id, pid: process.pid });
    if (url === '/stats') {
      return sendJson(res, 200, {
        id: opts.id,
        commit: opts.commit ?? null,
        workers: pool.size,
        busy: pool.busy,
        queued: pool.queued,
        cpu: cpu.utilization,
        cpuWaitMs: cpuWaitMs(),
        memory: 1 - freemem() / totalmem(),
        uptimeS: (Date.now() - startedAt) / 1000,
        ...counts,
      });
    }

    let finished = false;
    try {
      const task = parseTask(url);
      if (!task) return sendJson(res, 404, { error: 'unknown endpoint' });
      const expected = hasBody(task.type) ? 'POST' : 'GET';
      if (req.method !== expected) return sendJson(res, 405, { error: `use ${expected}` });

      counts.received++;
      const body = hasBody(task.type) ? await readBody(req) : null;
      const { promise, cancel } = pool.submit({ task, body, salt: salt++ });
      // ถ้าคนเรียกตัดสายไปแล้วระหว่างรอคิว ก็ไม่ต้องเสีย CPU ทำงานนั้น
      res.on('close', () => { if (!finished) cancel(); });
      const r = await promise;
      finished = true;
      counts.completed++;
      const text = JSON.stringify({ result: r.result });
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(text),
        'x-backend': opts.id,
        'x-service-ms': r.serviceMs.toFixed(3),
        'x-queue-ms': r.queueMs.toFixed(3),
        'x-load': String(pool.busy + pool.queued),
      });
      res.end(text);
    } catch (err) {
      finished = true;
      if (err instanceof CancelledError) return void counts.cancelled++;
      if (err instanceof QueueFullError) {
        counts.rejected++;
        return sendJson(res, 503, { error: err.message });
      }
      counts.failed++;
      if (err instanceof TooLargeError) return sendJson(res, 413, { error: err.message });
      if (err instanceof BadRequestError || err instanceof TaskFailedError) return sendJson(res, 400, { error: err.message });
      console.error(err);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    }
  });

  // ต้องนานกว่าเวลาที่ LB ถือสายว่างไว้ ไม่งั้นอาจปิดสายพอดีกับที่ LB กำลังส่ง request ใหม่
  server.keepAliveTimeout = 75_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host, resolve);
  });

  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      cpu.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await pool.close();
    },
  };
}

async function readBody(req: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  // อ่านให้จบแม้จะเกินเพดานแล้ว ถ้าหยุดกลางคัน สายนี้จะค้าง และ request ถัดไปที่ใช้สายเดิมจะไม่ได้คำตอบ
  try {
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size <= LIMITS.bodyBytes) chunks.push(chunk);
    }
  } catch {
    throw new CancelledError('client went away while sending the body');
  }
  if (size > LIMITS.bodyBytes) throw new TooLargeError(`body is larger than ${LIMITS.bodyBytes} bytes`);
  return new Uint8Array(Buffer.concat(chunks));
}
