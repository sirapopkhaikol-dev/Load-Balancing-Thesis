import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { repoRoot, type BackendConfig, type HostConfig } from '#shared/cluster.ts';
import { backendService, start, stop } from './services.ts';

const root = mkdtempSync(join(tmpdir(), 'labctl-'));
const host: HostConfig = { name: 'local', address: '127.0.0.1', ssh: null, root, app: repoRoot, node: process.execPath };
const backend = (id: string, port: number): BackendConfig => ({ id, host, port, workers: 1, speed: 1, cores: null });
const pidOf = (id: string) => Number(readFileSync(join(root, 'run', `${id}.pid`), 'utf8'));
const alive = (pid: number) => {
  try {
    return !readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z ');
  } catch {
    return false;
  }
};

const b1 = backendService(backend('B1', 19181));
const b2 = backendService(backend('B2', 19182));
const b10 = backendService(backend('B10', 19190));
after(async () => {
  await Promise.all([b1, b2, b10].map(stop)); // ถ้า test ไหนล้มกลางทาง ก็ไม่ทิ้งโปรแกรมค้าง
  rmSync(root, { recursive: true, force: true });
});

test('เปิดซ้ำไม่ได้ตัวที่สอง และปิดแล้วหายจริง', async () => {
  await start(b1);
  const pid = pidOf('B1');
  assert.ok(alive(pid));
  await start(b1);
  assert.equal(pidOf('B1'), pid);

  assert.equal(await stop(b1), true);
  assert.equal(alive(pid), false);
  assert.equal(await stop(b1), false, 'ปิดซ้ำต้องไม่ error');
});

test('PID เก่าที่กลายเป็นโปรแกรมของคนอื่น ต้องไม่ถูกปิด', async () => {
  const other = spawn('sleep', ['60']);
  try {
    mkdirSync(join(root, 'run'), { recursive: true });
    writeFileSync(join(root, 'run', 'B7.pid'), String(other.pid));
    assert.equal(await stop(backendService(backend('B7', 19187))), false);
    assert.ok(alive(other.pid!), 'โปรแกรมของคนอื่นต้องยังอยู่');
    assert.equal(existsSync(join(root, 'run', 'B7.pid')), false);
  } finally {
    other.kill();
  }
});

test('B1 กับ B10 ไม่ถูกจำสลับกัน', async () => {
  await start(b10);
  writeFileSync(join(root, 'run', 'B1.pid'), String(pidOf('B10')));
  assert.equal(await stop(b1), false);
  assert.ok(alive(pidOf('B10')));
  assert.equal(await stop(b10), true);
});

test('เปิดไม่ขึ้นต้องบอกสาเหตุจาก log ทันที', async () => {
  const samePort = backendService(backend('B3', 19182));
  await start(b2);
  const t0 = performance.now();
  // พอร์ตนี้มีคนตอบอยู่แล้ว จึงต้องเช็กว่าเป็นตัวของเราจริง ไม่ใช่แค่มีใครตอบ
  await assert.rejects(start(samePort), /EADDRINUSE/);
  assert.ok(performance.now() - t0 < 10_000);
});

test('มีโปรแกรมอื่นแย่งคอร์เดียวกัน ต้องเห็นจาก cpuWaitMs', async () => {
  const pinned = backendService({ ...backend('B4', 19184), cores: '0' });
  const url = `http://127.0.0.1:19184`;
  const waitDuring = async (work: () => Promise<unknown>) => {
    const read = async () => ((await (await fetch(`${url}/stats`)).json()) as { cpuWaitMs: number }).cpuWaitMs;
    const before = await read();
    await work();
    return (await read()) - before;
  };
  const load = async () => {
    for (let i = 0; i < 6; i++) await (await fetch(`${url}/image?size=512&kernel=9`)).arrayBuffer();
  };
  await start(pinned);
  const hog = () => spawn('taskset', ['-c', '0', 'sh', '-c', 'while :; do :; done']);
  try {
    const alone = await waitDuring(load);
    const rival = hog();
    const contended = await waitDuring(load).finally(() => rival.kill('SIGKILL'));
    assert.ok(contended > 200 && contended > alone * 5, `ปกติ ${alone.toFixed(0)} ms, ถูกแย่ง ${contended.toFixed(0)} ms`);
  } finally {
    await stop(pinned);
  }
});
