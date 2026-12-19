import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDataset, createRunner } from './compute.ts';

const run = createRunner(createDataset(1 << 16));
const signal = (n: number, cycles: number) =>
  Buffer.from(JSON.stringify(Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * cycles * i) / n))));

test('telemetry หาความถี่หลักของสัญญาณได้ถูกต้อง', () => {
  assert.equal(run({ type: 'telemetry', size: 0, kernel: 0 }, signal(256, 12), 0), 12);
});

test('telemetry ไม่รับ body ที่ไม่ใช่ array ของตัวเลข', () => {
  assert.throws(() => run({ type: 'telemetry', size: 0, kernel: 0 }, Buffer.from('["a"]'), 0));
  assert.throws(() => run({ type: 'telemetry', size: 0, kernel: 0 }, Buffer.from('{oops'), 0));
});

test('งานเดิมให้ผลเดิม ไม่ขึ้นกับงานที่ทำก่อนหน้า', () => {
  const first = run({ type: 'image', size: 64, kernel: 5 }, null, 1);
  run({ type: 'image', size: 200, kernel: 9 }, null, 2);
  assert.equal(run({ type: 'image', size: 64, kernel: 5 }, null, 3), first);
});

test('query ที่อ่านครบทุกแถวได้ค่าเฉลี่ยของข้อมูลทั้งชุด', () => {
  const rows = 1 << 16;
  let sum = 0;
  for (let i = 0; i < rows; i++) sum += i % 1000;
  assert.equal(run({ type: 'query', size: rows, kernel: 0 }, null, 7), Math.round(sum / rows));
});

test('compress คืนขนาดหลังบีบอัด ซึ่งเล็กกว่าต้นฉบับเมื่อข้อมูลซ้ำ', () => {
  const body = Buffer.alloc(50_000, 'sensor,23.5;');
  assert.ok(run({ type: 'compress', size: 0, kernel: 0 }, body, 0) < body.length / 10);
});
