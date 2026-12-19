import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Rng } from './rng.ts';
import { drawTask, parseWorkload } from './workload.ts';

const yaml = `
name: t
mix:
  - { type: telemetry, weight: 3, size: [100, 200] }
  - { type: image, weight: 1, size: [128], kernel: [3, 5] }
  - { type: compress, weight: 1, size: { median: 1000, sigma: 1.5, max: 50000 } }
`;

test('สุ่มงานได้ตามสัดส่วน และขนาดอยู่ในที่กำหนด', () => {
  const workload = parseWorkload(yaml);
  const rng = new Rng(1);
  const tasks = Array.from({ length: 20_000 }, () => drawTask(workload, rng));
  const of = (type: string) => tasks.filter((t) => t.type === type);
  assert.ok(Math.abs(of('telemetry').length / 20_000 - 0.6) < 0.02);
  assert.deepEqual([...new Set(of('telemetry').map((t) => t.size))].sort(), [100, 200]);
  assert.deepEqual([...new Set(of('image').map((t) => t.kernel))].sort(), [3, 5]);
  const sizes = of('compress').map((t) => t.size).sort((a, b) => a - b);
  assert.ok(Math.abs(sizes[sizes.length >> 1]! - 1000) < 100, 'median');
  assert.ok(sizes.at(-1)! <= 50_000 && sizes.at(-1)! > 20_000, 'มีตัวใหญ่จริงแต่ไม่เกินเพดาน');
});

test('workload ที่ผิดต้องบอกว่าผิดตรงไหน', () => {
  assert.throws(() => parseWorkload(yaml.replace('type: image', 'type: video')), /mix\[1\]: type/);
  assert.throws(() => parseWorkload(yaml.replace('max: 50000', 'max: 99000000')), /mix\[2\]: size/);
  assert.throws(() => parseWorkload(yaml.replace('sigma: 1.5, ', '')), /mix\[2\]: size/);
  assert.throws(() => parseWorkload('name: x'), /mix/);
});
