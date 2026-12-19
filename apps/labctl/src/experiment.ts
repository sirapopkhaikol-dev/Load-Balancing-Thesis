import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parse } from 'yaml';
import type { Cluster } from '#shared/cluster.ts';
import { Rng } from '#shared/rng.ts';
import { loadWorkload } from '#shared/workload.ts';
import { getJson, lbService, start, stop } from './services.ts';

export interface Experiment {
  name: string;
  policies: string[];
  /** ไฟล์ workload เทียบกับโฟลเดอร์ configs/workloads */
  workloads: string[];
  /** ระดับโหลด เทียบกับกำลังสูงสุดของระบบ เช่น 0.7 = 70% */
  loads: number[];
  repeats: number;
  seconds: number;
  warmup: number;
}

/** การรันหนึ่งครั้งของการทดลอง */
export interface Cell {
  policy: string;
  workload: string;
  load: number;
  rep: number;
}

export function loadExperiment(path: string): Experiment {
  const raw = parse(readFileSync(path, 'utf8')) as Partial<Experiment>;
  const e = { repeats: 1, seconds: 60, warmup: 10, ...raw, name: raw.name ?? basename(path).replace(/\.ya?ml$/, '') };
  for (const key of ['policies', 'workloads', 'loads'] as const) {
    if (!Array.isArray(e[key]) || e[key].length === 0) throw new Error(`${path}: "${key}" must be a non-empty list`);
  }
  if (!(e.warmup < e.seconds)) throw new Error(`${path}: warmup must be shorter than seconds`);
  return e as Experiment;
}

/**
 * เรียงลำดับการรัน: ทำครบทุกแบบใน 1 รอบก่อนขึ้นรอบใหม่ และสลับลำดับในแต่ละรอบ
 * ถ้ารันเรียงทีละอัลกอริทึม เครื่องที่ค่อยๆ ร้อนขึ้นหรือมีคนมาใช้ช่วงท้าย จะทำให้ตัวท้ายๆ ดูแย่โดยไม่ยุติธรรม
 */
export function planCells(e: Experiment): Cell[] {
  const cells: Cell[] = [];
  for (let rep = 1; rep <= e.repeats; rep++) {
    const round = e.workloads.flatMap((workload) =>
      e.loads.flatMap((load) => e.policies.map((policy): Cell => ({ policy, workload, load, rep }))));
    const rng = new Rng(rep);
    for (let i = round.length - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [round[i], round[j]] = [round[j]!, round[i]!];
    }
    cells.push(...round);
  }
  return cells;
}

export function cellDir(root: string, e: Experiment, c: Cell): string {
  return join(root, 'results', e.name, c.workload, `load${Math.round(c.load * 100)}`, c.policy, `rep${c.rep}`);
}

interface BackendStats {
  cpu: number;
  cpuWaitMs: number;
  memory: number;
  busy: number;
  queued: number;
}

export interface CellSummary {
  latencyMs: { p50: number; p95: number; p99: number };
  lagMs: { p99: number };
  throughputRps: number;
  errorRate: number;
}

export async function runCell(cluster: Cluster, clusterFile: string, e: Experiment, cell: Cell, signal: AbortSignal): Promise<CellSummary> {
  const { host, cores } = cluster.loadgen;
  const capacity = cluster.capacityRps[cell.workload];
  if (!capacity) throw new Error(`cluster file has no capacity_rps for "${cell.workload}", run labctl calibrate first`);
  const rps = Math.round(capacity * cell.load * 10) / 10;
  const workloadFile = resolve(host.app, 'configs/workloads', `${cell.workload}.yaml`);

  // เริ่ม LB ใหม่ทุกครั้ง ไม่ให้สถานะของรอบก่อน (เช่น ตัวนับของ rr) ติดมา
  const lb = lbService(cluster, clusterFile, cell.policy);
  await stop(lb);
  await start(lb);
  await waitIdle(cluster);

  const final = cellDir(host.root, e, cell);
  const partial = `${final}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });

  const resources = ['at_ms,id,cpu,cpu_wait_ms,memory,busy,queued'];
  const t0 = performance.now();
  const sampler = setInterval(async () => {
    const at = (performance.now() - t0).toFixed(0);
    await Promise.allSettled(cluster.backends.map(async (b) => {
      const s = await getJson<BackendStats>(`http://${b.host.address}:${b.port}/stats`);
      resources.push([at, b.id, s.cpu.toFixed(3), s.cpuWaitMs.toFixed(1), s.memory.toFixed(3), s.busy, s.queued].join(','));
    }));
  }, 1000);

  try {
    await runLoadgen(cluster, [
      '--target', `http://${cluster.lb.bind}:${cluster.lb.port}`, '--workload', workloadFile,
      '--rps', String(rps), '--seconds', String(e.seconds), '--warmup', String(e.warmup),
      '--seed', String(cell.rep), '--out', partial,
    ], cores, signal);
  } finally {
    clearInterval(sampler);
  }

  const lbMetrics = await getJson<object>(lb.healthUrl);
  writeFileSync(join(partial, 'resources.csv'), `${resources.join('\n')}\n`);
  writeFileSync(join(partial, 'meta.json'), `${JSON.stringify({
    ...cell,
    rps,
    experiment: e,
    workloadSpec: loadWorkload(workloadFile),
    backends: cluster.backends.map((b) => ({ id: b.id, host: b.host.name, workers: b.workers, speed: b.speed, cores: b.cores })),
    lb: lbMetrics,
    finishedAt: new Date().toISOString(),
  }, null, 2)}\n`);
  // เปลี่ยนชื่อเป็นขั้นสุดท้าย โฟลเดอร์ที่ชื่อสมบูรณ์จึงแปลว่าผลครบเสมอ แม้เครื่องดับกลางคัน
  rmSync(final, { recursive: true, force: true });
  renameSync(partial, final);
  return JSON.parse(readFileSync(join(final, 'summary.json'), 'utf8')) as CellSummary;
}

export function isDone(root: string, e: Experiment, cell: Cell): boolean {
  return existsSync(join(cellDir(root, e, cell), 'summary.json'));
}

/** รอจนงานที่ค้างจากรอบก่อนหมด รอบใหม่จะได้เริ่มจากศูนย์เหมือนกันทุกครั้ง */
async function waitIdle(cluster: Cluster, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const all = await Promise.all(cluster.backends.map((b) => getJson<BackendStats>(`http://${b.host.address}:${b.port}/stats`)));
    if (all.every((s) => s.busy === 0 && s.queued === 0)) return;
    if (Date.now() > deadline) throw new Error('backends still have work after 30 s, is someone else sending requests?');
    await sleep(200);
  }
}

/** รันสคริปต์ของตัวยิงโหลดบนคอร์ที่กันไว้ คืน stdout */
export function runLoadgen(cluster: Cluster, args: string[], cores: string | null, signal: AbortSignal, entry = 'main.ts'): Promise<string> {
  const { host } = cluster.loadgen;
  if (host.ssh) throw new Error('loadgen.host must be the machine that runs labctl');
  const command = [...(cores ? ['taskset', '-c', cores] : []), host.node, `apps/loadgen/src/${entry}`, ...args];
  return new Promise((done, reject) => {
    const child = spawn(command[0]!, command.slice(1), { cwd: host.app, stdio: ['ignore', 'pipe', 'inherit'], signal });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (s: string) => (stdout += s));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? done(stdout) : reject(new Error(`load generator exited with ${code}`))));
  });
}

export const resultsRoot = (cluster: Cluster) => join(cluster.loadgen.host.root, 'results');
export const configDirOf = (path: string) => dirname(resolve(path));
