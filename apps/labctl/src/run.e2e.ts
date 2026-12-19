import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { repoRoot } from '#shared/cluster.ts';

// ทดสอบคำสั่งจริงทั้งเส้น: labctl -> loadgen -> LB -> backend -> ไฟล์ผล
const root = mkdtempSync(join(tmpdir(), 'run-'));
after(() => rmSync(root, { recursive: true, force: true }));
const clusterFile = join(root, 'cluster.yaml');
writeFileSync(clusterFile, `
name: e2e
hosts: { local: { address: 127.0.0.1, root: "${root}", app: "${repoRoot}", node: "${process.execPath}" } }
lb: { host: local, bind: 127.0.0.1, port: 19280 }
loadgen: { host: local }
backends:
  - { id: B1, host: local, port: 19281, workers: 1, speed: 1 }
  - { id: B2, host: local, port: 19282, workers: 1, speed: 1 }
capacity_rps: { tiny: 500 }
`);
const experimentFile = join(root, 'short.yaml');
writeFileSync(experimentFile, 'name: short\npolicies: [rr, direct]\nworkloads: [tiny]\nloads: [1]\nrepeats: 2\nseconds: 1\nwarmup: 0.2\n');

function labctl(args: string[], onOutput: (text: string, kill: () => void) => void = () => {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(repoRoot, 'apps/labctl/src/main.ts'), '--cluster', clusterFile, ...args]);
    let out = '';
    const add = (chunk: Buffer) => {
      out += chunk;
      onOutput(out, () => child.kill('SIGINT'));
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.on('close', (code) => resolve({ code: code ?? -1, out }));
  });
}
const run = () => ['run', experimentFile, '--skip-preflight'];
const services = () => readdirSync(join(root, 'run')).filter((f) => f.endsWith('.pid') || f.endsWith('.lock'));
const cell = (policy: string, rep: number) => join(root, 'results/short/tiny/load100', policy, `rep${rep}`);

test('หยุดกลางคันแล้วสั่งใหม่ ทำต่อเฉพาะที่เหลือ และไม่ทิ้งโปรแกรมค้าง', async () => {
  let interrupted = false;
  const first = await labctl(run(), (out, kill) => {
    if (!interrupted && out.includes('[1/4]')) {
      interrupted = true;
      setTimeout(kill, 800); // กลางรอบที่สอง
    }
  });
  assert.equal(first.code, 130, first.out);
  assert.deepEqual(services(), [], 'ต้องปิดโปรแกรมและปลด lock แล้ว');

  const second = await labctl(run());
  assert.equal(second.code, 0, second.out);
  assert.match(second.out, /เสร็จแล้ว 1 เหลือ 3/);
  assert.deepEqual(services(), []);

  // ทุกรอบมีผลครบ และสองอัลกอริทึมในรอบเดียวกันเจอ request ชุดเดียวกัน
  const schedule = (dir: string) => gunzipSync(readFileSync(join(dir, 'requests.csv.gz'))).toString()
    .trim().split('\n').map((l) => l.split(',').slice(0, 4).join());
  for (const rep of [1, 2]) {
    assert.deepEqual(schedule(cell('rr', rep)), schedule(cell('direct', rep)));
    const meta = (policy: string) =>
      JSON.parse(readFileSync(join(cell(policy, rep), 'meta.json'), 'utf8')) as { lb: { policy: string; requests: number } | null };
    assert.deepEqual([meta('rr').lb?.policy, meta('rr').lb?.requests], ['rr', schedule(cell('rr', rep)).length - 1]);
    assert.equal(meta('direct').lb, null, 'direct ต้องไม่ผ่าน LB');
    for (const policy of ['rr', 'direct']) assert.ok(existsSync(join(cell(policy, rep), 'resources.csv')));
  }
  assert.notDeepEqual(schedule(cell('rr', 1)), schedule(cell('rr', 2)));

  const third = await labctl(run());
  assert.match(third.out, /เสร็จแล้ว 4 เหลือ 0/);

  // แก้การทดลองแต่ใช้ชื่อเดิม ต้องไม่ยอมให้ผลใหม่ไปปนกับผลเก่า
  writeFileSync(experimentFile, readFileSync(experimentFile, 'utf8').replace('seconds: 1', 'seconds: 3'));
  const mixed = await labctl(run());
  assert.equal(mixed.code, 1);
  assert.match(mixed.out, /คนละแบบ \(ต่างที่: experiment\)/);
});

test('start ใช้ค่าล่าสุดใน cluster.yaml แม้โปรแกรมเดิมยังเปิดอยู่', async () => {
  const workers = async () => ((await (await fetch('http://127.0.0.1:19281/stats')).json()) as { workers: number }).workers;
  try {
    const first = await labctl(['start']);
    assert.equal(first.code, 0, first.out);
    assert.equal(await workers(), 1);

    writeFileSync(clusterFile, readFileSync(clusterFile, 'utf8').replaceAll('workers: 1', 'workers: 2'));
    const second = await labctl(['start']);
    assert.equal(second.code, 0, second.out);
    assert.equal(await workers(), 2);
  } finally {
    await labctl(['stop']);
  }
  assert.deepEqual(services(), []);
});
