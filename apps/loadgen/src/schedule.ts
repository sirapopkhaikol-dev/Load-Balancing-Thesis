import { Rng } from '#shared/rng.ts';
import type { Task } from '#shared/tasks.ts';
import { drawTask, type Workload } from '#shared/workload.ts';

export interface Arrival {
  /** ต้องยิงเมื่อผ่านไปกี่ ms นับจากเริ่ม */
  atMs: number;
  task: Task;
}

/**
 * สร้างตารางยิงล่วงหน้าทั้งหมดจาก seed
 * ทุกอัลกอริทึมที่ใช้ seed เดียวกันจึงเจอ request ชุดเดียวกัน ณ เวลาเดียวกัน ผลต่างมาจากอัลกอริทึมเท่านั้น
 *
 * ระยะห่างระหว่าง request สุ่มแบบ exponential (Poisson process)
 * เพราะผู้ใช้จำนวนมากที่ไม่รู้จักกันจะเข้ามาแบบนี้ คือบางช่วงมากองพร้อมกัน บางช่วงว่าง
 */
export function buildSchedule(workload: Workload, opts: { seed: number; rps: number; seconds: number }): Arrival[] {
  // แยกตัวสุ่มเวลากับตัวสุ่มงาน เปลี่ยนอัตรายิงแล้วลำดับงานยังเหมือนเดิม
  const times = new Rng(opts.seed);
  const tasks = new Rng(opts.seed + 0x5eed);
  const arrivals: Arrival[] = [];
  const endMs = opts.seconds * 1000;
  for (let atMs = times.exponential(1000 / opts.rps); atMs < endMs; atMs += times.exponential(1000 / opts.rps)) {
    arrivals.push({ atMs, task: drawTask(workload, tasks) });
  }
  return arrivals;
}
