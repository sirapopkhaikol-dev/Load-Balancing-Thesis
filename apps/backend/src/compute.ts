import { deflateSync } from 'node:zlib';
import { LIMITS, type Task } from '#shared/tasks.ts';
import { Rng } from '#shared/rng.ts';

/**
 * งานคำนวณจริงของแต่ละ endpoint (ไม่ใช้ sleep)
 * ถ้าใช้ sleep เครื่องช้ากับเครื่องเร็วจะใช้เวลาเท่ากัน และการทดลองจะไม่เห็นความต่างของเครื่อง
 */

/** 2^23 แถว = 32 MB ใหญ่กว่า L3 cache ของทุกเครื่อง การอ่านแบบสุ่มจึงต้องไปถึง RAM */
const DATASET_ROWS = 1 << 23;

export interface DatasetBuffers {
  values: SharedArrayBuffer;
  order: SharedArrayBuffer;
}

/** สร้างครั้งเดียวต่อ backend แล้วให้ worker ทุกตัวอ่านร่วมกัน */
export function createDataset(rows = DATASET_ROWS): DatasetBuffers {
  const values = new SharedArrayBuffer(rows * 4);
  const order = new SharedArrayBuffer(rows * 4);
  const v = new Float32Array(values);
  const o = new Int32Array(order);
  const rng = new Rng(2026);
  for (let i = 0; i < rows; i++) {
    v[i] = i % 1000;
    o[i] = i;
  }
  for (let i = rows - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    const tmp = o[i]!;
    o[i] = o[j]!;
    o[j] = tmp;
  }
  return { values, order };
}

export type Runner = (task: Task, body: Uint8Array | null, salt: number) => number;

/** คืนฟังก์ชันที่ทำงานหนึ่งชิ้นและให้ผลลัพธ์เป็นตัวเลข (ใช้เช็กว่าทุกเครื่องคำนวณได้ตรงกัน) */
export function createRunner(dataset: DatasetBuffers): Runner {
  const values = new Float32Array(dataset.values);
  const order = new Int32Array(dataset.order);
  const mask = order.length - 1;
  const src = new Float32Array(LIMITS.imageSize * LIMITS.imageSize);
  const dst = new Float32Array(LIMITS.imageSize * LIMITS.imageSize);

  return (task, body, salt) => {
    switch (task.type) {
      case 'telemetry':
        return spectrumPeak(body);
      case 'image':
        return blur(src, dst, task.size, task.kernel);
      case 'query':
        return randomRead(values, order, mask, task.size, salt);
      case 'compress':
        return body ? deflateSync(body, { level: 6 }).length : 0;
    }
  };
}

/** telemetry: หาความถี่หลักของสัญญาณสั่นสะเทือน (Goertzel) เวลาที่ใช้โตแบบ n^2 */
function spectrumPeak(body: Uint8Array | null): number {
  const parsed: unknown = JSON.parse(Buffer.from(body ?? []).toString('utf8') || '[]');
  if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== 'number')) {
    throw new Error('telemetry body must be a JSON array of numbers');
  }
  const x = Float64Array.from(parsed as number[]);
  const n = x.length;
  let bestPower = 0;
  let bestBin = 0;
  for (let bin = 1; bin < n / 2; bin++) {
    const coeff = 2 * Math.cos((2 * Math.PI * bin) / n);
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < n; i++) {
      const s0 = x[i]! + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
    if (power > bestPower) {
      bestPower = power;
      bestBin = bin;
    }
  }
  return bestBin;
}

/** image: เบลอภาพขนาด size x size ด้วย kernel x kernel */
function blur(src: Float32Array, dst: Float32Array, size: number, kernel: number): number {
  for (let i = 0; i < size * size; i++) src[i] = Math.imul(i, 0x9e3779b1) >>> 24;
  const half = kernel >> 1;
  const weight = 1 / (kernel * kernel);
  let total = 0;
  for (let y = half; y < size - half; y++) {
    for (let x = half; x < size - half; x++) {
      let sum = 0;
      for (let ky = -half; ky <= half; ky++) {
        const row = (y + ky) * size + x;
        for (let kx = -half; kx <= half; kx++) sum += src[row + kx]!;
      }
      const out = sum * weight;
      dst[y * size + x] = out;
      total += out;
    }
  }
  return Math.round(total);
}

/** query: อ่านข้อมูลกระจัดกระจายทั่ว RAM เหมือนค้นผ่าน index ใช้ salt เลื่อนจุดเริ่มไม่ให้ cache ช่วย */
function randomRead(values: Float32Array, order: Int32Array, mask: number, rows: number, salt: number): number {
  let sum = 0;
  const start = Math.imul(salt, 0x9e3779b1) >>> 0;
  for (let i = 0; i < rows; i++) sum += values[order[(start + i) & mask]!]!;
  return Math.round(sum / rows);
}
