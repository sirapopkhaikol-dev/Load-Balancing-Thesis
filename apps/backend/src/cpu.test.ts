import assert from 'node:assert/strict';
import { test } from 'node:test';
import { busyTicks, parseCores } from './cpu.ts';

test('อ่านรายชื่อคอร์แบบเดียวกับ taskset', () => {
  assert.deepEqual(parseCores('3-5,15-17'), [3, 4, 5, 15, 16, 17]);
  assert.deepEqual(parseCores('0'), [0]);
  assert.throws(() => parseCores('a-b'));
});

test('นับเฉพาะเวลาที่ไม่ว่าง และเฉพาะคอร์ที่ระบุ', () => {
  // user nice system idle iowait irq softirq steal guest guest_nice
  const stat = [
    'cpu  999 0 0 0 0 0 0 0 0 0',
    'cpu0 10 1 5 900 50 2 3 0 0 0',
    'cpu1 100 0 0 900 0 0 0 0 0 0',
    'cpu10 7 0 0 900 0 0 0 0 0 0',
  ].join('\n');
  assert.equal(busyTicks(stat, [0]), 21);
  assert.equal(busyTicks(stat, [0, 10]), 28);
});
