import { Worker } from 'node:worker_threads';
import type { DatasetBuffers } from './compute.ts';
import type { Job, WorkerReply } from './worker.ts';

export class QueueFullError extends Error {}
export class CancelledError extends Error {}
/** ตัวงานเองผิดพลาด เช่น body ไม่ใช่ JSON (ต่างจาก worker ล่ม) */
export class TaskFailedError extends Error {}

export interface JobResult {
  result: number;
  /** เวลาที่ worker ใช้ทำงานนี้ */
  serviceMs: number;
  /** เวลา CPU จริง ถ้าน้อยกว่า serviceMs มาก แปลว่าถูกโปรแกรมอื่นแย่ง CPU */
  cpuMs: number;
  /** เวลาที่รออยู่ในคิว */
  queueMs: number;
}

interface Pending {
  job: Job;
  enqueuedAt: number;
  cancelled: boolean;
  resolve: (r: JobResult) => void;
  reject: (e: Error) => void;
}

interface Slot {
  worker: Worker;
  current: { pending: Pending; startedAt: number } | null;
}

/**
 * คิวเดียว (มาก่อนได้ก่อน) กับ worker จำนวนคงที่
 * ตรงกับแบบจำลองคิว M/G/k ในทฤษฎี จึงใช้เทียบกับ simulator ได้ภายหลัง
 */
export class WorkerPool {
  #slots: Slot[] = [];
  #idle: Slot[] = [];
  #queue: Pending[] = [];
  #head = 0;
  #queued = 0;
  #closing = false;
  readonly #maxQueue: number;
  readonly #dataset: DatasetBuffers;

  private constructor(maxQueue: number, dataset: DatasetBuffers) {
    this.#maxQueue = maxQueue;
    this.#dataset = dataset;
  }

  static async create(workers: number, maxQueue: number, dataset: DatasetBuffers): Promise<WorkerPool> {
    const pool = new WorkerPool(maxQueue, dataset);
    await Promise.all(Array.from({ length: workers }, () => pool.#spawn()));
    return pool;
  }

  get queued(): number {
    return this.#queued;
  }

  get busy(): number {
    return this.#slots.length - this.#idle.length;
  }

  get size(): number {
    return this.#slots.length;
  }

  submit(job: Job): { promise: Promise<JobResult>; cancel: () => void } {
    if (this.#idle.length === 0 && this.#queued >= this.#maxQueue) {
      return { promise: Promise.reject(new QueueFullError('queue is full')), cancel: () => {} };
    }
    const { promise, resolve, reject } = Promise.withResolvers<JobResult>();
    const pending: Pending = { job, enqueuedAt: performance.now(), cancelled: false, resolve, reject };
    this.#queue.push(pending);
    this.#queued++;
    this.#dispatch();
    const cancel = () => {
      const waiting = !pending.cancelled && !this.#slots.some((s) => s.current?.pending === pending);
      if (!waiting) return;
      pending.cancelled = true;
      this.#queued--;
      reject(new CancelledError('client went away'));
    };
    return { promise, cancel };
  }

  async close(): Promise<void> {
    this.#closing = true;
    await Promise.all(this.#slots.map((s) => s.worker.terminate()));
  }

  #dispatch(): void {
    while (this.#idle.length > 0 && this.#head < this.#queue.length) {
      const pending = this.#queue[this.#head++]!;
      if (this.#head > 1024 && this.#head * 2 > this.#queue.length) {
        this.#queue = this.#queue.slice(this.#head);
        this.#head = 0;
      }
      if (pending.cancelled) continue;
      const slot = this.#idle.pop()!;
      this.#queued--;
      slot.current = { pending, startedAt: performance.now() };
      slot.worker.postMessage(pending.job);
    }
  }

  async #spawn(): Promise<void> {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData: this.#dataset });
    const slot: Slot = { worker, current: null };
    this.#slots.push(slot);
    const ready = Promise.withResolvers<void>();

    worker.on('message', (msg: WorkerReply) => {
      if (msg.kind === 'ready') {
        this.#idle.push(slot);
        ready.resolve();
        this.#dispatch();
        return;
      }
      const { pending, startedAt } = slot.current!;
      slot.current = null;
      this.#idle.push(slot);
      if (msg.kind === 'done') {
        pending.resolve({ ...msg, queueMs: startedAt - pending.enqueuedAt });
      } else {
        pending.reject(new TaskFailedError(msg.error));
      }
      this.#dispatch();
    });

    worker.on('error', (err) => {
      ready.reject(err);
      slot.current?.pending.reject(err instanceof Error ? err : new Error(String(err)));
      slot.current = null;
    });

    worker.on('exit', () => {
      this.#slots = this.#slots.filter((s) => s !== slot);
      this.#idle = this.#idle.filter((s) => s !== slot);
      if (!this.#closing) {
        console.error('worker exited unexpectedly, starting a new one');
        this.#spawn().catch((e) => console.error('cannot restart worker', e));
      }
    });

    await ready.promise;
  }
}
