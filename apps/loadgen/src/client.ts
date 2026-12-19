import { Agent, request } from 'node:http';
import { Rng } from '#shared/rng.ts';
import { hasBody, LIMITS, taskPath, type Task } from '#shared/tasks.ts';

export interface Reply {
  /** 0 = ไม่ได้คำตอบเลย (ดู error) */
  status: number;
  error: string;
  backend: string;
  serviceMs: number;
  queueMs: number;
  decisionUs: number;
}

/** สร้าง body ของ request เก็บตัวที่เคยสร้างแล้วไว้ใช้ซ้ำ จะได้ไม่เสียเวลาตอนยิง */
export class Payloads {
  #log = sensorLog(LIMITS.bodyBytes);
  #telemetry = new Map<number, Buffer>();

  for(task: Task): Buffer | null {
    if (task.type === 'compress') return this.#log.subarray(0, task.size);
    if (task.type !== 'telemetry') return null;
    let body = this.#telemetry.get(task.size);
    if (!body) {
      const rng = new Rng(task.size);
      const readings = Array.from({ length: task.size }, (_, i) =>
        Number((Math.sin((2 * Math.PI * 7 * i) / task.size) + rng.next() * 0.2).toFixed(3)));
      body = Buffer.from(JSON.stringify(readings));
      this.#telemetry.set(task.size, body);
    }
    return body;
  }
}

/** ข้อความแบบไฟล์ log ของเซนเซอร์ บีบอัดได้พอสมควรเหมือนข้อมูลจริง */
function sensorLog(bytes: number): Buffer {
  const rng = new Rng(7);
  const lines: string[] = [];
  for (let size = 0, t = 1_800_000_000; size < bytes; t++) {
    const line = `${t},sensor-${Math.floor(rng.next() * 64)},${(20 + rng.next() * 10).toFixed(2)},${(40 + rng.next() * 30).toFixed(1)}\n`;
    lines.push(line);
    size += line.length;
  }
  return Buffer.from(lines.join('')).subarray(0, bytes);
}

export class Client {
  #agent = new Agent({ keepAlive: true, maxFreeSockets: 4096 });
  #payloads = new Payloads();
  #next = 0;
  readonly #targets: URL[];
  readonly #timeoutMs: number;

  /** ใส่หลายปลายทางได้ จะวนส่งทีละตัว (ใช้ตอนยิงตรงไปที่ backend โดยไม่ผ่าน LB) */
  constructor(targets: URL | URL[], timeoutMs = 15_000) {
    this.#targets = [targets].flat();
    this.#timeoutMs = timeoutMs;
  }

  /** เตรียม body ของทุกงานไว้ก่อนเริ่มจับเวลา */
  prepare(tasks: Iterable<Task>): void {
    for (const task of tasks) this.#payloads.for(task);
  }

  send(task: Task, done: (reply: Reply) => void): void {
    const body = this.#payloads.for(task);
    const target = this.#targets[this.#next++ % this.#targets.length]!;
    let finished = false;
    const finish = (status: number, error: string, headers: NodeJS.Dict<string | string[]> = {}) => {
      if (finished) return;
      finished = true;
      const number = (name: string) => Number(headers[name] ?? NaN);
      done({
        status,
        error,
        backend: String(headers['x-backend'] ?? ''),
        serviceMs: number('x-service-ms'),
        queueMs: number('x-queue-ms'),
        decisionUs: number('x-decision-us'),
      });
    };
    const req = request({
      agent: this.#agent,
      host: target.hostname,
      port: target.port,
      method: hasBody(task.type) ? 'POST' : 'GET',
      path: taskPath(task),
      headers: body ? { 'content-type': 'application/octet-stream', 'content-length': body.length } : {},
      timeout: this.#timeoutMs,
    });
    req.on('response', (res) => {
      res.on('end', () => finish(res.statusCode!, '', res.headers));
      res.on('error', (err: NodeJS.ErrnoException) => finish(0, err.code ?? err.message));
      res.resume();
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })));
    req.on('error', (err: NodeJS.ErrnoException) => finish(0, err.code ?? err.message));
    req.end(body ?? undefined);
  }

  close(): void {
    this.#agent.destroy();
  }
}
