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
 * ยิงตามตารางโดยไม่รอคำตอบของ request ก่อนหน้า (open-loop)
 *
 *   open-loop    ผู้ใช้จริงไม่รู้ว่า server ช้า จึงเข้ามาเรื่อยๆ     <- ใช้แบบนี้
 *   closed-loop  รอคำตอบก่อนค่อยยิงตัวถัดไป พอ server ช้า โหลดก็ลดลงเอง ผลจึงดูดีเกินจริง
 */
export function runOpenLoop(client: Client, arrivals: readonly Arrival[]): Promise<Sample[]> {
  const samples = new Array<Sample>(arrivals.length);
  if (arrivals.length === 0) return Promise.resolve(samples);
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
        samples[index] = { ...reply, arrival, lagMs, latencyMs: performance.now() - due };
        if (++answered === arrivals.length) resolve(samples);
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
