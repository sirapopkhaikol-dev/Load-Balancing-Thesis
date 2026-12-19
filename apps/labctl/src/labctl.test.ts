import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planCells, type Experiment } from './experiment.ts';
import { judge, type HostFacts } from './inspect.ts';
import { quote, runOn } from './shell.ts';
import { displayWidth, table } from './table.ts';

const experiment: Experiment = {
  name: 't', policies: ['rr', 'wrr', 'wlc'], workloads: ['a', 'b'], loads: [0.5, 0.9], repeats: 3, seconds: 10, warmup: 1,
};

test('แต่ละรอบรันครบทุกแบบ ลำดับต่างกัน และได้ลำดับเดิมเมื่อสั่งใหม่', () => {
  const cells = planCells(experiment);
  assert.deepEqual(cells, planCells(experiment));
  const rounds = [1, 2, 3].map((rep) => cells.filter((c) => c.rep === rep).map((c) => `${c.policy}${c.workload}${c.load}`));
  assert.deepEqual(cells.map((c) => c.rep), [...Array(12).fill(1), ...Array(12).fill(2), ...Array(12).fill(3)]);
  for (const round of rounds) assert.equal(new Set(round).size, 12);
  assert.notDeepEqual(rounds[0], rounds[1]);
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
