import type { Client, Reply } from './client.ts';
import type { Arrival } from './schedule.ts';

export interface Sample extends Reply {
  arrival: Arrival;
  /** ยิงช้ากว่าที่ตั้งใจไปเท่าไหร่ ใช้เช็กว่าตัวยิงโหลดเองไม่ใช่คอขวด */
  lagMs: number;
  /** นับจากเวลาที่ "ตั้งใจยิง" ถึงได้คำตอบครบ ถ้าระบบติดขัดจนยิงช้า เวลาที่เสียไปก็ถูกนับด้วย */
  latencyMs: number;
}

/**
 * เก็บผลระหว่างทดสอบลงในตารางตัวเลขที่จองไว้ล่วงหน้า
 * ถ้าสร้าง object ใหม่ให้ทุก request ตัวเก็บขยะ (GC) ต้องหยุดโปรแกรมครั้งละ 5-7 ms แล้วไปโผล่เป็น latency ปลอม
 */
class Recorder {
  readonly #arrivals: readonly Arrival[];
  readonly #numbers: Float64Array;
  readonly #backends: string[] = [];
  readonly #errors: string[] = [];

  constructor(arrivals: readonly Arrival[]) {
    this.#arrivals = arrivals;
    this.#numbers = new Float64Array(arrivals.length * 8);
  }

  write(i: number, lagMs: number, latencyMs: number, r: Reply): void {
    const backend = indexIn(this.#backends, r.backend);
    const error = indexIn(this.#errors, r.error);
    this.#numbers.set([lagMs, latencyMs, r.status, r.serviceMs, r.queueMs, r.decisionUs, backend, error], i * 8);
  }

  samples(): Sample[] {
    return this.#arrivals.map((arrival, i) => {
      const [lagMs, latencyMs, status, serviceMs, queueMs, decisionUs, backend, error] = this.#numbers.subarray(i * 8, i * 8 + 8) as unknown as number[];
      return {
        arrival, lagMs: lagMs!, latencyMs: latencyMs!, status: status!, serviceMs: serviceMs!, queueMs: queueMs!,
        decisionUs: decisionUs!, backend: this.#backends[backend!]!, error: this.#errors[error!]!,
      };
    });
  }
}

/** ตำแหน่งของข้อความในรายการ (เพิ่มให้ถ้ายังไม่มี) ใช้เก็บข้อความซ้ำๆ เป็นตัวเลข */
function indexIn(list: string[], text: string): number {
  const i = list.indexOf(text);
  return i === -1 ? list.push(text) - 1 : i;
}

/**
 * ยิงตามตารางโดยไม่รอคำตอบของ request ก่อนหน้า (open-loop)
 *
 *   open-loop    ผู้ใช้จริงไม่รู้ว่า server ช้า จึงเข้ามาเรื่อยๆ     <- ใช้แบบนี้
 *   closed-loop  รอคำตอบก่อนค่อยยิงตัวถัดไป พอ server ช้า โหลดก็ลดลงเอง ผลจึงดูดีเกินจริง
 */
export function runOpenLoop(client: Client, arrivals: readonly Arrival[]): Promise<Sample[]> {
  if (arrivals.length === 0) return Promise.resolve([]);
  const recorder = new Recorder(arrivals);
  client.prepare(arrivals.map((a) => a.task));

  return new Promise((resolve) => {
    let next = 0;
    let answered = 0;
    const start = performance.now() + 50;

    const fire = (index: number) => {
      const arrival = arrivals[index]!;
      const due = start + arrival.atMs;
      const lagMs = performance.now() - due;
      client.send(arrival.task, (reply) => {
        recorder.write(index, lagMs, performance.now() - due, reply);
        if (++answered === arrivals.length) resolve(recorder.samples());
      });
    };

    const tick = () => {
      while (next < arrivals.length && start + arrivals[next]!.atMs <= performance.now()) fire(next++);
      if (next === arrivals.length) return;
      const wait = start + arrivals[next]!.atMs - performance.now();
      // setTimeout คลาดเคลื่อนได้ราว 1 ms จึงตื่นก่อนเวลาเล็กน้อยแล้ววนรอจนถึงเวลาจริง
      if (wait > 3) setTimeout(tick, wait - 2);
      else setImmediate(tick);
    };
    tick();
  });
}
