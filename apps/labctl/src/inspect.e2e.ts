import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { HostConfig } from '#shared/cluster.ts';
import { inspectHost } from './inspect.ts';

const root = mkdtempSync(join(tmpdir(), 'inspect-'));
after(() => rmSync(root, { recursive: true, force: true }));
const host: HostConfig = { name: 'local', address: '', ssh: null, root, app: root, node: process.execPath };

test('เห็นโปรแกรมที่กำลังใช้ CPU และไม่ทิ้งไฟล์ไว้', async () => {
  const before = await inspectHost(host);
  const hog = spawn('sh', ['-c', 'while :; do :; done']);
  try {
    const busy = await inspectHost(host);
    // โปรแกรมเดียวกินเต็ม 1 คอร์ ตัวเลขรวมต้องเพิ่มราว 1/จำนวนคอร์
    assert.ok(busy.cpuBusy > 0.7 / availableParallelism(), `cpuBusy ${busy.cpuBusy}`);
    assert.match(busy.topProcess, /%$/);
  } finally {
    hog.kill('SIGKILL');
  }
  assert.ok(before.memoryFreeMb > 0 && before.diskFreeGb > 0);
  assert.ok(Math.abs(before.clockOffsetMs) < 1000);
  assert.deepEqual(readdirSync(root), []);
});
