import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { Rng } from './rng.ts';
import { LIMITS, TASK_TYPES, type Task, type TaskType } from './tasks.ts';

/** ขนาดงาน: สุ่มจากรายการ หรือแบบหางยาว (ส่วนใหญ่เล็ก นานๆ ทีใหญ่มาก) */
export type SizeSpec = { choices: number[] } | { median: number; sigma: number; max: number };

export interface MixEntry {
  type: TaskType;
  /** สัดส่วนของ request ประเภทนี้ (ไม่จำเป็นต้องรวมกันได้ 100) */
  weight: number;
  size: SizeSpec;
  kernels: number[];
}

export interface Workload {
  name: string;
  description: string;
  mix: MixEntry[];
}

const LARGEST: Record<TaskType, number> = {
  telemetry: 20_000,
  image: LIMITS.imageSize,
  query: LIMITS.queryRows,
  compress: LIMITS.bodyBytes,
};

export function loadWorkload(path: string): Workload {
  try {
    return parseWorkload(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`${path}: ${err instanceof Error ? err.message : err}`, { cause: err });
  }
}

export function parseWorkload(yaml: string): Workload {
  const raw = parse(yaml) as { name?: unknown; description?: unknown; mix?: unknown };
  if (typeof raw?.name !== 'string' || !Array.isArray(raw.mix) || raw.mix.length === 0) {
    throw new Error('workload needs "name" and a non-empty "mix"');
  }
  return {
    name: raw.name,
    description: String(raw.description ?? ''),
    mix: raw.mix.map((entry, i) => parseEntry(entry, `mix[${i}]`)),
  };
}

function parseEntry(raw: Record<string, unknown>, where: string): MixEntry {
  const type = TASK_TYPES.find((t) => t === raw.type);
  if (!type) throw new Error(`${where}: type must be one of ${TASK_TYPES.join(', ')}`);
  if (typeof raw.weight !== 'number' || !(raw.weight > 0)) throw new Error(`${where}: weight must be above 0`);

  let size: SizeSpec;
  if (Array.isArray(raw.size)) {
    size = { choices: raw.size as number[] };
  } else {
    const { median, sigma, max } = (raw.size ?? {}) as Record<string, number>;
    size = { median: median!, sigma: sigma!, max: max! };
  }
  const numbers = 'choices' in size ? size.choices : [size.median, size.sigma, size.max];
  const largest = Math.max(...('choices' in size ? size.choices : [size.max]));
  if (numbers.length === 0 || numbers.some((n) => typeof n !== 'number' || !(n > 0)) || largest > LARGEST[type]) {
    throw new Error(`${where}: size must be positive and at most ${LARGEST[type]}`);
  }
  return { type, weight: raw.weight, size, kernels: (raw.kernel as number[] | undefined) ?? [0] };
}

/** สุ่มงานหนึ่งชิ้นตามสัดส่วนของ workload */
export function drawTask(workload: Workload, rng: Rng): Task {
  const entry = workload.mix[rng.weighted(workload.mix.map((m) => m.weight))]!;
  return drawFrom(entry, rng);
}

function drawFrom(entry: MixEntry, rng: Rng): Task {
  const pick = (list: number[]) => list[Math.floor(rng.next() * list.length)]!;
  const size = 'choices' in entry.size
    ? pick(entry.size.choices)
    : Math.max(1, Math.min(entry.size.max, Math.round(rng.lognormal(entry.size.median, entry.size.sigma))));
  return { type: entry.type, size, kernel: pick(entry.kernels) };
}
