import { readdirSync, readFileSync } from 'node:fs';

/** แปลง "3-5,15-17" เป็น [3, 4, 5, 15, 16, 17] */
export function parseCores(spec: string): number[] {
  return spec.split(',').filter(Boolean).flatMap((part) => {
    const [a, b = a] = part.split('-').map(Number);
    if (a === undefined || b === undefined || Number.isNaN(a) || Number.isNaN(b) || b < a) {
      throw new Error(`invalid core list "${spec}"`);
    }
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  });
}

/** รวมเวลาที่คอร์เหล่านี้ไม่ว่าง หน่วยเป็น tick (1/100 วินาที) */
export function busyTicks(stat: string, cores: readonly number[]): number {
  const wanted = new Set(cores.map((c) => `cpu${c}`));
  let busy = 0;
  for (const line of stat.split('\n')) {
    const f = line.split(/\s+/);
    if (!wanted.has(f[0]!)) continue;
    const [user, nice, system, , , irq, softirq, steal] = f.slice(1).map(Number);
    busy += user! + nice! + system! + irq! + softirq! + steal!;
  }
  return busy;
}

/**
 * วัดว่าคอร์ของ backend นี้ยุ่งแค่ไหน โดยเทียบกับจำนวน worker (1 = worker ทำงานเต็มทุกตัว)
 * อ่านจาก /proc/stat จึงเห็นโปรแกรมอื่นที่มาแย่งคอร์เดียวกันด้วย
 */
export class CpuSampler {
  utilization = 0;
  #last: { ticks: number; at: number };
  #timer: NodeJS.Timeout;

  constructor(cores: readonly number[], workers: number, intervalMs = 200) {
    const read = () => ({ ticks: busyTicks(readFileSync('/proc/stat', 'utf8'), cores), at: performance.now() });
    this.#last = read();
    this.#timer = setInterval(() => {
      const now = read();
      const busySeconds = (now.ticks - this.#last.ticks) / 100;
      this.utilization = Math.min(1, busySeconds / ((now.at - this.#last.at) / 1000) / workers);
      this.#last = now;
    }, intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
  }
}

/**
 * เวลารวมที่เธรดของ backend นี้พร้อมทำงานแต่ไม่ได้ CPU เพราะมีโปรแกรมอื่นใช้คอร์อยู่ (สะสมตั้งแต่เปิด)
 * ปกติแทบไม่เพิ่มเลย ถ้าเพิ่มเร็วระหว่างทดลอง แปลว่ารอบนั้นถูกรบกวนและควรรันใหม่
 */
export function cpuWaitMs(): number {
  let ns = 0;
  for (const tid of readdirSync('/proc/self/task')) {
    try {
      // schedstat: เวลาที่ได้รัน, เวลาที่รอคิว CPU (นาโนวินาที), จำนวนครั้งที่ได้รัน
      ns += Number(readFileSync(`/proc/self/task/${tid}/schedstat`, 'utf8').split(' ')[1]);
    } catch {
      // เธรดนั้นเพิ่งจบไป
    }
  }
  return ns / 1e6;
}
