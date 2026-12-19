import type { Sample } from './open-loop.ts';

export interface Quantiles {
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface Summary {
  requests: number;
  ok: number;
  errorRate: number;
  errors: Record<string, number>;
  /** จำนวนคำตอบสำเร็จต่อวินาที */
  throughputRps: number;
  latencyMs: Quantiles;
  lagMs: Quantiles;
  backends: Record<string, number>;
}

/** ค่าที่ p% ของข้อมูลไม่เกิน (nearest-rank) รับข้อมูลที่เรียงแล้ว */
export function percentile(sorted: Float64Array, p: number): number {
  if (sorted.length === 0) return NaN;
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

export function quantiles(values: Iterable<number>): Quantiles {
  const sorted = Float64Array.from(values).sort();
  const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
  return { mean, p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99), max: percentile(sorted, 100) };
}

/** สรุปผลหลังตัดช่วง warm-up latency คิดจาก request ที่สำเร็จ ส่วนที่พลาดรายงานแยกเป็น error rate */
export function summarize(samples: readonly Sample[], opts: { warmupS: number; seconds: number }): Summary {
  const measured = samples.filter((s) => s.arrival.atMs >= opts.warmupS * 1000);
  const ok = measured.filter((s) => s.status === 200);
  const errors: Record<string, number> = {};
  for (const s of measured) {
    if (s.status === 200) continue;
    const reason = s.error || String(s.status);
    errors[reason] = (errors[reason] ?? 0) + 1;
  }
  const backends: Record<string, number> = {};
  for (const s of ok) backends[s.backend] = (backends[s.backend] ?? 0) + 1;
  return {
    requests: measured.length,
    ok: ok.length,
    errorRate: measured.length ? 1 - ok.length / measured.length : 0,
    errors,
    throughputRps: ok.length / (opts.seconds - opts.warmupS),
    latencyMs: quantiles(ok.map((s) => s.latencyMs)),
    lagMs: quantiles(measured.map((s) => s.lagMs)),
    backends: Object.fromEntries(Object.entries(backends).sort()),
  };
}
