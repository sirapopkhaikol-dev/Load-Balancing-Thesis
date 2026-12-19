import assert from 'node:assert/strict';
import { createServer, request, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';
import { createPolicy } from './policies/index.ts';
import { startLoadBalancer, type LoadBalancer } from './proxy.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function fakeBackend(handler: RequestListener): Promise<number> {
  const server: Server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

async function start(ports: number[], policy = 'rr', timeoutMs = 1000): Promise<{ lb: LoadBalancer; base: string }> {
  const targets = ports.map((port, i) => ({ id: `B${i + 1}`, address: '127.0.0.1', port, workers: 1, speed: 1 }));
  const lb = await startLoadBalancer({ bind: '127.0.0.1', port: 0, targets, policy: createPolicy(policy), timeoutMs });
  cleanup.push(() => lb.close());
  return { lb, base: `http://127.0.0.1:${lb.port}` };
}

/** กฎที่ต้องจริงเสมอหลังทุกอย่างสงบ: ไม่มีงานค้าง และทุก request ที่ส่งไปมีบทสรุป */
function assertSettled(lb: LoadBalancer): void {
  for (const s of lb.metrics().servers) {
    assert.equal(s.inflight, 0, `${s.id} inflight`);
    assert.equal(s.sent, s.ok + s.failed + s.cancelled, `${s.id} total`);
  }
}

const unusedPort = async () => {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  await new Promise((r) => server.close(r));
  return port;
};

test('ส่งต่อ method, path, body และ header ไปกลับครบ', async () => {
  const port = await fakeBackend(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    res.writeHead(201, { 'x-service-ms': '1.5' });
    res.end(`${req.method} ${req.url} ${Buffer.concat(chunks).length} ${req.headers['x-test']}`);
  });
  const { lb, base } = await start([port]);
  const res = await fetch(`${base}/compress?a=1`, { method: 'POST', body: Buffer.alloc(300_000), headers: { 'x-test': 'hi' } });
  assert.equal(res.status, 201);
  assert.equal(await res.text(), 'POST /compress?a=1 300000 hi');
  assert.equal(res.headers.get('x-service-ms'), '1.5');
  assert.ok(Number(res.headers.get('x-decision-us')) >= 0);
  assertSettled(lb);
});

test('header ของสาย LB-backend ไม่หลุดไปถึง client', async () => {
  const port = await fakeBackend((_req, res) => {
    res.writeHead(200, { 'keep-alive': 'timeout=999' });
    res.end('ok');
  });
  const { base } = await start([port]);
  const res = await fetch(base);
  await res.text();
  assert.notEqual(res.headers.get('keep-alive'), 'timeout=999');
});

test('backend ปิดอยู่ ตอบ 502 และ inflight กลับเป็น 0', async () => {
  const { lb, base } = await start([await unusedPort()]);
  const res = await fetch(base);
  await res.text();
  assert.equal(res.status, 502);
  assert.equal(lb.metrics().servers[0]!.failed, 1);
  assertSettled(lb);
});

test('backend ไม่ตอบในเวลาที่กำหนด ตอบ 504', async () => {
  const port = await fakeBackend(() => {});
  const { lb, base } = await start([port], 'rr', 80);
  const res = await fetch(`${base}/compress`, { method: 'POST', body: Buffer.alloc(500_000) });
  await res.text();
  assert.equal(res.status, 504);
  assertSettled(lb);
});

test('backend ตายกลางคำตอบ client ต้องรู้ว่าไม่ครบ', async () => {
  const port = await fakeBackend((_req, res) => {
    res.writeHead(200, { 'content-length': 100 });
    res.write('ครึ่งเดียว');
    setTimeout(() => res.destroy(), 20);
  });
  const { lb, base } = await start([port]);
  await assert.rejects(async () => (await fetch(base)).text());
  assert.equal(lb.metrics().servers[0]!.failed, 1);
  assertSettled(lb);
});

test('client ตัดสาย งานที่ backend ถูกยกเลิกด้วย', async () => {
  let backendSawClose = false;
  const port = await fakeBackend((_req, res) => {
    res.on('close', () => (backendSawClose = true));
  });
  const { lb, base } = await start([port]);
  const req = request(base);
  req.on('error', () => {});
  req.end();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(lb.metrics().servers[0]!.inflight, 1);
  req.destroy();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(backendSawClose, true);
  assert.equal(lb.metrics().servers[0]!.cancelled, 1);
  assertSettled(lb);
});

test('wlc เลี่ยงเครื่องที่ติดงานอยู่', async () => {
  const hits = { slow: 0, fast: 0 };
  const slow = await fakeBackend((_req, res) => {
    hits.slow++;
    setTimeout(() => res.end('slow'), 300);
  });
  const fast = await fakeBackend((_req, res) => {
    hits.fast++;
    res.end('fast');
  });
  const { lb, base } = await start([slow, fast], 'wlc');
  const first = fetch(base);
  await new Promise((r) => setTimeout(r, 30));
  for (let i = 0; i < 10; i++) await (await fetch(base)).text();
  await (await first).text();
  assert.deepEqual(hits, { slow: 1, fast: 10 });
  assertSettled(lb);
});

test('ส่งพร้อมกัน 500 request ปนสำเร็จกับล้มเหลว ยอดยังตรง', async () => {
  let n = 0;
  const flaky = await fakeBackend((req, res) => {
    n++;
    if (n % 7 === 0) return void res.destroy();
    if (n % 5 === 0) res.statusCode = 503;
    req.resume();
    res.end('x');
  });
  const good = await fakeBackend((_req, res) => void res.end('x'));
  const { lb, base } = await start([flaky, good], 'wrr');
  const codes = await Promise.all(Array.from({ length: 500 }, async () => {
    const res = await fetch(base);
    await res.text();
    return res.status;
  }));
  assert.equal(codes.length, 500);
  const { servers } = lb.metrics();
  assert.equal(servers[0]!.sent + servers[1]!.sent, 500);
  assert.equal(servers[0]!.ok + servers[1]!.ok, codes.filter((c) => c === 200).length);
  assertSettled(lb);
});
