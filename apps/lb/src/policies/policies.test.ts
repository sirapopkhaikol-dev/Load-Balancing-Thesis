import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Policy, RequestInfo } from '../policy.ts';
import { createPolicy, policyNames } from './index.ts';

const request: RequestInfo = { task: null, bodyBytes: 0 };
const server = (id: string, workers: number, speed: number, inflight = 0) => ({ id, workers, speed, inflight });
const picks = (policy: Policy, servers: ReturnType<typeof server>[], n: number) =>
  Array.from({ length: n }, () => servers[policy.pick(request, servers)]!.id).join('');

test('rr แบ่งเท่ากันทุกเครื่องตามลำดับ', () => {
  assert.equal(picks(createPolicy('rr'), [server('a', 3, 1), server('b', 3, 9), server('c', 1, 1)], 7), 'abcabca');
});

test('wrr แบ่งตามน้ำหนักและไม่กองเป็นชุด (ตัวอย่างเดียวกับเอกสารของ nginx)', () => {
  assert.equal(picks(createPolicy('wrr'), [server('a', 5, 1), server('b', 1, 1), server('c', 1, 1)], 7), 'aabacaa');
});

test('wrr ได้สัดส่วนตาม workers x speed แม้น้ำหนักเป็นทศนิยม', () => {
  const servers = [server('a', 3, 1), server('b', 3, 1.36)];
  const sequence = picks(createPolicy('wrr'), servers, 2360);
  assert.equal(sequence.split('a').length - 1, 1000);
});

test('wlc เลือกเครื่องที่งานค้างต่อกำลังน้อยที่สุด', () => {
  // (5+1)/3 = 2.0   (6+1)/(3x1.36) = 1.7   เครื่องเร็วยังคุ้มกว่าแม้มีงานค้างมากกว่า
  assert.equal(createPolicy('wlc').pick(request, [server('slow', 3, 1, 5), server('fast', 3, 1.36, 6)]), 1);
  assert.equal(createPolicy('wlc').pick(request, [server('slow', 3, 1, 2), server('fast', 3, 1.36, 6)]), 0);
});

test('wlc คะแนนเท่ากันแล้วไม่เทไปเครื่องแรกเครื่องเดียว', () => {
  assert.equal(picks(createPolicy('wlc'), [server('a', 3, 1), server('b', 3, 1), server('c', 3, 1)], 6), 'abcabc');
});

test('ชื่อ policy ที่ไม่มีต้องแจ้งรายชื่อที่ใช้ได้', () => {
  assert.throws(() => createPolicy('magic'), new RegExp(policyNames.join(', ')));
});
