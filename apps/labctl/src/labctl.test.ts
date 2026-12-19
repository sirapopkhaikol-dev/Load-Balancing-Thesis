import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planCells, type Experiment } from './experiment.ts';
import { judge, type HostFacts } from './inspect.ts';
import { quote, runOn } from './shell.ts';
import { displayWidth, table } from './table.ts';

const experiment: Experiment = {
  name: 't', policies: ['rr', 'wrr', 'wlc'], workloads: ['a', 'b'], loads: [0.5, 0.9], repeats: 3, seconds: 10, warmup: 1,
};

const capacity = { a: 1000, b: 200 };

test('แต่ละรอบรันครบทุกแบบ ลำดับต่างกัน และได้ลำดับเดิมเมื่อสั่งใหม่', () => {
  const cells = planCells(experiment, capacity);
  assert.deepEqual(cells, planCells(experiment, capacity));
  const rounds = [1, 2, 3].map((rep) => cells.filter((c) => c.rep === rep).map((c) => `${c.policy}${c.workload}${c.level}`));
  assert.deepEqual(cells.map((c) => c.rep), [...Array(12).fill(1), ...Array(12).fill(2), ...Array(12).fill(3)]);
  for (const round of rounds) assert.equal(new Set(round).size, 12);
  assert.notDeepEqual(rounds[0], rounds[1]);
});

test('อัตรายิงคิดจากกำลังสูงสุดของ workload นั้น หรือใช้ค่าที่ระบุตรงๆ', () => {
  const rates = new Set(planCells(experiment, capacity).map((c) => `${c.workload} ${c.level} ${c.rps}`));
  assert.deepEqual([...rates].sort(), ['a load50 500', 'a load90 900', 'b load50 100', 'b load90 180']);
  const { loads: _, ...rest } = experiment;
  assert.deepEqual(planCells({ ...rest, policies: ['direct'], workloads: ['a'], rps: [3000], repeats: 1 }, {}),
    [{ policy: 'direct', workload: 'a', level: 'rps3000', rps: 3000, rep: 1 }]);
  assert.throws(() => planCells(experiment, { a: 1000 }), /"b", run labctl calibrate/);
});

const idle: HostFacts = {
  commit: 'abc1234', dirty: false, clockOffsetMs: 5, cpuBusy: 0.01, topProcess: '', memoryFreeMb: 4000,
  diskFreeGb: 80, slurmJobs: 0, ollamaModels: '',
};
const levels = (change: Partial<HostFacts>) => judge('n1', { ...idle, ...change }).map((c) => c.level);

test('เครื่องว่างผ่าน ส่วนเครื่องที่มีคนใช้อยู่ต้องไม่ให้เริ่มทดลอง', () => {
  assert.deepEqual(levels({}), ['ok']);
  assert.deepEqual(levels({ slurmJobs: 1 }), ['fail']);
  assert.deepEqual(levels({ ollamaModels: 'llama3' }), ['fail']);
  assert.deepEqual(levels({ cpuBusy: 0.5, topProcess: 'python3 400%' }), ['fail']);
  assert.deepEqual(levels({ dirty: true }), ['fail']);
  assert.deepEqual(levels({ commit: '' }), ['fail']);
  assert.deepEqual(levels({ clockOffsetMs: -60_000 }), ['warn', 'ok']);
});

test('quote ทำให้ข้อความแปลกๆ ไม่กลายเป็นคำสั่ง', async () => {
  const nasty = `a'; echo hacked; '$(whoami) "x"`;
  const here = { name: 'here', address: '', ssh: null, root: '', app: '', node: '' };
  assert.equal(await runOn(here, `printf %s ${quote(nasty)}`), nasty);
  await assert.rejects(runOn(here, 'echo พัง >&2; exit 3'), /here: พัง/);
});

test('ตารางภาษาไทยเรียงคอลัมน์ตรง', () => {
  assert.equal(displayWidth('ที่นี่'), 2);
  const lines = table([['ที่นี่', 'x'], ['abc', 'y']]).split('\n');
  assert.equal(displayWidth(lines[0]!), displayWidth(lines[1]!));
});
