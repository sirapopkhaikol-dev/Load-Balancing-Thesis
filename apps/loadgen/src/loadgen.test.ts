import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import type { Task } from '#shared/tasks.ts';
import { parseWorkload } from '#shared/workload.ts';
import { Client } from './client.ts';
import { runOpenLoop, type Sample } from './open-loop.ts';
import { toCsv } from './output.ts';
import { buildSchedule } from './schedule.ts';
import { quantiles, summarize } from './summary.ts';

const workload = parseWorkload(`
name: t
mix:
  - { type: query, weight: 1, size: [10, 20, 30] }
  - { type: telemetry, weight: 1, size: [50] }
`);
const query: Task = { type: 'query', size: 10, kernel: 0 };

const servers: ReturnType<typeof createServer>[] = [];
after(() => servers.forEach((s) => (s.closeAllConnections(), s.close())));
async function serve(handler: RequestListener): Promise<Client> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return new Client(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`), 1000);
}
const every = (ms: number, count: number) => Array.from({ length: count }, (_, i) => ({ atMs: i * ms, task: query }));

test('seed เดิมได้ตารางเดิม และจำนวนตรงกับอัตราที่ขอ', () => {
  const opts = { seed: 5, rps: 400, seconds: 50 };
  const a = buildSchedule(workload, opts);
  assert.deepEqual(a, buildSchedule(workload, opts));
  assert.notDeepEqual(a, buildSchedule(workload, { ...opts, seed: 6 }));
  assert.ok(Math.abs(a.length - 20_000) < 4 * Math.sqrt(20_000));
  const gaps = a.slice(1).map((x, i) => x.atMs - a[i]!.atMs);
  const mean = gaps.reduce((x, y) => x + y) / gaps.length;
  const sd = Math.sqrt(gaps.reduce((s, g) => s + (g - mean) ** 2, 0) / gaps.length);
  assert.ok(Math.abs(sd / mean - 1) < 0.05, 'Poisson มีส่วนเบี่ยงเบนเท่ากับค่าเฉลี่ย');
});

test('เปลี่ยนอัตรายิงแล้วลำดับงานยังเหมือนเดิม', () => {
  const slow = buildSchedule(workload, { seed: 5, rps: 10, seconds: 20 });
  const fast = buildSchedule(workload, { seed: 5, rps: 100, seconds: 20 });
  assert.deepEqual(slow.map((a) => a.task), fast.slice(0, slow.length).map((a) => a.task));
});

test('server ช้าแล้วอัตรายิงไม่ตก', async () => {
  let inflight = 0;
  let peak = 0;
  const client = await serve((_req, res) => {
    peak = Math.max(peak, ++inflight);
    setTimeout(() => (inflight--, res.end()), 250);
  });
  const samples = await runOpenLoop(client, every(5, 100));
  client.close();
  assert.ok(peak >= 40, `ควรมีงานค้างพร้อมกันราว 50 ได้ ${peak}`);
  // ถ้ารอคำตอบก่อนยิงตัวถัดไป lag จะสะสมเป็นหลักหมื่น ms
  assert.ok(quantiles(samples.map((s) => s.lagMs)).p95 < 100);
  assert.ok(samples.every((s) => s.status === 200 && s.latencyMs >= 249));
});

test('ถ้าตัวยิงเองสะดุด เวลาที่เสียไปต้องถูกนับใน latency', async () => {
  const client = await serve((_req, res) => void res.end());
  setTimeout(() => {
    const until = performance.now() + 150;
    while (performance.now() < until);
  }, 100);
  const samples = await runOpenLoop(client, every(5, 60));
  client.close();
  const worst = Math.max(...samples.map((s) => s.lagMs));
  assert.ok(worst > 100, `lag ${worst}`);
  assert.ok(samples.every((s) => s.latencyMs >= s.lagMs));
});

test('ต่อไม่ได้ หมดเวลา และถูกตัดสาย ถูกบันทึกเป็น error ไม่ใช่หายไป', async () => {
  const replies: string[] = [];
  const once = (client: Client) => new Promise<void>((r) => client.send(query, (x) => (replies.push(`${x.status} ${x.error}`), client.close(), r())));
  await Promise.all([
    once(new Client(new URL('http://127.0.0.1:1'), 1000)),
    once(await serve(() => {})),
    once(await serve((_req, res) => void res.destroy())),
  ]);
  assert.deepEqual(replies.sort(), ['0 ECONNREFUSED', '0 ECONNRESET', '0 TIMEOUT']);
});

test('สรุปผลตัด warm-up นับ error แยก และ percentile ถูกต้อง', () => {
  const sample = (atMs: number, latencyMs: number, status = 200): Sample => ({
    arrival: { atMs, task: query }, lagMs: 0, latencyMs, status, error: '', backend: 'B1',
    serviceMs: 1, cpuMs: 1, queueMs: 0, decisionUs: NaN,
  });
  const samples = [sample(10, 9999), ...Array.from({ length: 100 }, (_, i) => sample(1000 + i, i + 1)), sample(1500, 5, 503)];
  const s = summarize(samples, { warmupS: 1, seconds: 3 });
  assert.equal(s.requests, 101);
  assert.equal(s.ok, 100);
  assert.deepEqual(s.errors, { 503: 1 });
  assert.equal(s.throughputRps, 50);
  assert.deepEqual([s.latencyMs.p50, s.latencyMs.p95, s.latencyMs.p99, s.latencyMs.max], [50, 95, 99, 100]);

  const lines = toCsv(samples).trim().split('\n');
  assert.equal(lines.length, samples.length + 1);
  assert.ok(lines.every((l) => l.split(',').length === lines[0]!.split(',').length));
});
