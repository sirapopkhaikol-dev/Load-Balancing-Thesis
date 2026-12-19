import assert from 'node:assert/strict';
import { Agent, request } from 'node:http';
import { after, before, test } from 'node:test';
import { createDataset } from './compute.ts';
import { startBackend, type Backend } from './server.ts';

const dataset = createDataset(1 << 16);
let backend: Backend;
let base: string;

before(async () => {
  backend = await startBackend({ id: 'T1', host: '127.0.0.1', port: 0, workers: 2, maxQueue: 4, dataset });
  base = `http://127.0.0.1:${backend.port}`;
});
after(() => backend.close());

const stats = async () => (await (await fetch(`${base}/stats`)).json()) as Record<string, number>;
/** งานที่ใช้เวลานานพอให้คิวเต็มได้ในการทดสอบ */
const slow = '/image?size=1024&kernel=9';

test('ตอบผลลัพธ์พร้อมเวลาที่ใช้จริงใน header', async () => {
  const res = await fetch(`${base}/image?size=256&kernel=5`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-backend'), 'T1');
  const service = Number(res.headers.get('x-service-ms'));
  const cpu = Number(res.headers.get('x-cpu-ms'));
  assert.ok(service > 0);
  assert.ok(cpu > 0);
  assert.ok(Number(res.headers.get('x-queue-ms')) >= 0);
});

test('request ที่ผิดรูปแบบได้ 4xx และไม่ทำให้ server ล่ม', async () => {
  const status = async (path: string, init?: RequestInit) => {
    const res = await fetch(base + path, init);
    await res.arrayBuffer();
    return res.status;
  };
  assert.equal(await status('/nothing'), 404);
  assert.equal(await status('/image?size=99999&kernel=3'), 400);
  assert.equal(await status('/telemetry'), 405);
  assert.equal(await status('/telemetry', { method: 'POST', body: '{oops' }), 400);
  assert.equal(await status('/compress', { method: 'POST', body: Buffer.alloc(2 << 20) }), 413);
  assert.equal(await status('/healthz'), 200);
});

test('สายที่เคยส่ง body ใหญ่เกินเพดานยังใช้ต่อได้', async () => {
  // agent ที่มีสายเดียว บังคับให้ request ที่สองใช้สายเดิม
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const call = (method: string, path: string, body?: Buffer) =>
    new Promise<number>((resolve, reject) => {
      const req = request(base + path, { method, agent }, (res) => {
        res.resume().on('end', () => resolve(res.statusCode!));
      });
      req.on('error', reject).end(body);
    });
  assert.equal(await call('POST', '/compress', Buffer.alloc(3 << 20)), 413);
  assert.equal(await call('GET', '/healthz'), 200);
  agent.destroy();
});

test('คนเรียกหายไประหว่างส่ง body นับเป็นยกเลิก ไม่ใช่ความผิดพลาด', async () => {
  const start = await stats();
  const req = request(`${base}/compress`, { method: 'POST', headers: { 'content-length': 1000 } });
  req.on('error', () => {});
  req.write('ส่งมาแค่นี้');
  await new Promise((r) => setTimeout(r, 30));
  req.destroy();
  await new Promise((r) => setTimeout(r, 30));
  const end = await stats();
  assert.equal(end.cancelled! - start.cancelled!, 1);
  assert.equal(end.failed, start.failed);
});

test('คิวเต็มแล้วตอบ 503 และยอดรวมทุกแบบตรงกับที่ส่ง', async () => {
  const start = await stats();
  const codes = await Promise.all(
    Array.from({ length: 12 }, async () => {
      const res = await fetch(base + slow);
      await res.arrayBuffer();
      return res.status;
    }),
  );
  const ok = codes.filter((c) => c === 200).length;
  const rejected = codes.filter((c) => c === 503).length;
  assert.equal(ok, 6, 'worker 2 ตัว + คิว 4 ช่อง');
  assert.equal(rejected, 6);
  const end = await stats();
  assert.equal(end.completed! - start.completed!, 6);
  assert.equal(end.rejected! - start.rejected!, 6);
  assert.equal(end.busy, 0);
  assert.equal(end.queued, 0);
});

test('คนเรียกตัดสายระหว่างรอคิว งานนั้นต้องไม่ถูกทำ', async () => {
  const start = await stats();
  const running = [fetch(base + slow), fetch(base + slow)];
  await new Promise((r) => setTimeout(r, 30));
  const controller = new AbortController();
  const waiting = fetch(base + slow, { signal: controller.signal }).catch(() => 'aborted');
  await new Promise((r) => setTimeout(r, 20));
  controller.abort();
  assert.equal(await waiting, 'aborted');
  for (const r of await Promise.all(running)) await r.arrayBuffer();
  const end = await stats();
  assert.equal(end.completed! - start.completed!, 2);
  assert.equal(end.cancelled! - start.cancelled!, 1);
  assert.equal(end.queued, 0);
});
