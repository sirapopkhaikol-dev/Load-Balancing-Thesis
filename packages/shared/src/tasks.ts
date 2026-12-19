/**
 * นิยามของ request 4 ประเภท ใช้ร่วมกันทั้ง backend (ตรวจค่า), LB (อ่านลักษณะ request)
 * และตัวยิงโหลด (สร้าง request) จึงแก้ที่นี่ที่เดียว
 *
 * telemetry  เซนเซอร์ส่งค่ามา        ขนาด = จำนวนค่า (อยู่ใน body)        งานเบา
 * image      ประมวลผลภาพ             ขนาด = size x size x kernel^2       หนัก CPU
 * query      ค้นข้อมูลย้อนหลัง        ขนาด = จำนวนแถวที่อ่านแบบสุ่ม        หนัก memory
 * compress   บีบอัดไฟล์              ขนาด = จำนวน byte (อยู่ใน body)     ขึ้นกับขนาดไฟล์
 */
export const TASK_TYPES = ['telemetry', 'image', 'query', 'compress'] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export interface Task {
  type: TaskType;
  /**
   * image: ความกว้างภาพ, query: จำนวนแถว, telemetry: จำนวนค่า, compress: จำนวน byte
   * สองตัวหลังอยู่ใน body ฝั่งที่อ่านจาก URL (parseTask) จึงได้ 0
   */
  size: number;
  /** image: ขนาด kernel, ประเภทอื่นไม่ใช้ */
  kernel: number;
}

/** เพดานของค่าที่รับ กัน request เดียวกินเครื่องจนรุ่นน้องใช้งานไม่ได้ */
export const LIMITS = {
  bodyBytes: 1024 * 1024,
  imageSize: 1024,
  imageKernel: 9,
  queryRows: 8_000_000,
} as const;

export class BadRequestError extends Error {}

function intParam(q: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const raw = q.get(name);
  const value = raw === null ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new BadRequestError(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/** แปลง URL เป็น Task คืน null ถ้าไม่ใช่ endpoint ของงาน */
export function parseTask(url: string): Task | null {
  const cut = url.indexOf('?');
  const path = cut === -1 ? url : url.slice(0, cut);
  const type = TASK_TYPES.find((t) => path === `/${t}`);
  if (!type) return null;
  const q = new URLSearchParams(cut === -1 ? '' : url.slice(cut + 1));
  switch (type) {
    case 'image': {
      const kernel = intParam(q, 'kernel', 5, 3, LIMITS.imageKernel);
      if (kernel % 2 === 0) throw new BadRequestError('kernel must be odd');
      return { type, size: intParam(q, 'size', 256, 16, LIMITS.imageSize), kernel };
    }
    case 'query':
      return { type, size: intParam(q, 'rows', 100_000, 1, LIMITS.queryRows), kernel: 0 };
    default:
      return { type, size: 0, kernel: 0 };
  }
}

/** สร้าง path ของ Task (ใช้ในตัวยิงโหลด) */
export function taskPath(task: Task): string {
  if (task.type === 'image') return `/image?size=${task.size}&kernel=${task.kernel}`;
  if (task.type === 'query') return `/query?rows=${task.size}`;
  return `/${task.type}`;
}

export function hasBody(type: TaskType): boolean {
  return type === 'telemetry' || type === 'compress';
}
