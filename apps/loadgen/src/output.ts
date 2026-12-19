import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { Sample } from './open-loop.ts';

const HEADER = 'at_ms,type,size,kernel,lag_ms,latency_ms,status,error,backend,service_ms,cpu_ms,queue_ms,decision_us';

const n = (value: number, digits = 3) => (Number.isNaN(value) ? '' : value.toFixed(digits));

export function toCsv(samples: readonly Sample[]): string {
  const rows = samples.map((s) => [
    n(s.arrival.atMs), s.arrival.task.type, s.arrival.task.size, s.arrival.task.kernel,
    n(s.lagMs), n(s.latencyMs), s.status, s.error, s.backend,
    n(s.serviceMs), n(s.cpuMs), n(s.queueMs), n(s.decisionUs, 1),
  ].join(','));
  return `${HEADER}\n${rows.join('\n')}\n`;
}

/** เก็บผลดิบทุก request ไว้ วันหลังคิดตัวชี้วัดใหม่ได้โดยไม่ต้องทดลองซ้ำ */
export function writeCsv(path: string, samples: readonly Sample[]): void {
  writeFileSync(path, gzipSync(toCsv(samples)));
}
