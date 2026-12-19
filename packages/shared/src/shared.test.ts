import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Rng } from './rng.ts';
import { BadRequestError, parseTask, taskPath } from './tasks.ts';

test('seed เดิมได้ลำดับเลขเดิม และ seed ต่างกันได้ลำดับต่างกัน', () => {
  const seq = (seed: number) => Array.from({ length: 5 }, ((r) => () => r.next())(new Rng(seed)));
  assert.deepEqual(seq(42), seq(42));
  assert.notDeepEqual(seq(42), seq(43));
});

test('exponential และ weighted มีค่าเฉลี่ยตรงตามที่ตั้ง', () => {
  const r = new Rng(1);
  const n = 100_000;
  let sum = 0;
  const hits = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    sum += r.exponential(10);
    hits[r.weighted([70, 20, 10])]!++;
  }
  assert.ok(Math.abs(sum / n - 10) < 0.15, `mean ${sum / n}`);
  assert.ok(Math.abs(hits[0]! / n - 0.7) < 0.01, `share ${hits[0]! / n}`);
});

test('parseTask กับ taskPath แปลงไปกลับได้ค่าเดิม', () => {
  for (const url of ['/image?size=512&kernel=7', '/query?rows=5000', '/telemetry', '/compress']) {
    assert.equal(taskPath(parseTask(url)!), url);
  }
  assert.equal(parseTask('/nope'), null);
});

test('parseTask ปฏิเสธค่าที่เกินเพดานหรือไม่ใช่ตัวเลข', () => {
  for (const url of ['/image?size=99999', '/image?kernel=4', '/query?rows=abc', '/query?rows=-1', '/query?rows=1.5']) {
    assert.throws(() => parseTask(url), BadRequestError, url);
  }
});
