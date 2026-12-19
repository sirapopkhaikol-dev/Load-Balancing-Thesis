import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parseDocument } from 'yaml';
import { loadCluster, repoRoot, type Cluster } from '#shared/cluster.ts';
import { deploy, resolveRef } from './deploy.ts';
import { assertSameSetup, isDone, loadExperiment, planCells, resultsRoot, runCell, runLoadgen } from './experiment.ts';
import { inspectHost, preflight } from './inspect.ts';
import { ExperimentLock } from './lock.ts';
import { backendService, getJson, lbService, start, stop } from './services.ts';
import { quote, runOn } from './shell.ts';
import { table } from './table.ts';

const USAGE = `วิธีใช้: labctl <คำสั่ง> [--cluster ไฟล์.yaml]

  status                   ดูสถานะทุกเครื่อง
  deploy [branch|commit]   เอาโค้ดจาก GitHub ลงทุกเครื่อง (ไม่ระบุ = main)
  start [--policy ชื่อ]     เปิด backend ทุกตัวและ LB (ไม่ระบุ = rr)
  stop                     ปิดทุกอย่างที่ labctl เปิดไว้
  preflight                ตรวจว่าเครื่องว่างและพร้อมทดลอง
  calibrate <workload...>  วัดความเร็วและกำลังสูงสุดของระบบ
  run <experiment.yaml>    รันการทดลอง หยุดด้วย Ctrl+C แล้วสั่งซ้ำได้ จะทำต่อจากเดิม

ไฟล์ cluster: ใช้ --cluster ก่อน ถ้าไม่ระบุใช้ cluster.yaml ที่อยู่ข้างโฟลเดอร์ repo`;

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cluster: { type: 'string' },
    policy: { type: 'string', default: 'rr' },
    seconds: { type: 'string', default: '15' },
    'skip-preflight': { type: 'boolean', default: false },
  },
});
const [command, ...args] = positionals;

async function main(): Promise<void> {
  if (!command || command === 'help') return console.log(USAGE);
  const clusterFile = resolve(flags.cluster ?? process.env.LAB_CLUSTER ?? join(repoRoot, '../cluster.yaml'));
  if (!existsSync(clusterFile)) {
    throw new Error(`ไม่พบไฟล์ cluster ที่ ${clusterFile}\nรันในเครื่องเดียวให้ใช้ --cluster configs/local.yaml`);
  }
  const cluster = loadCluster(clusterFile);
  const lock = new ExperimentLock(cluster.loadgen.host.root);
  const backends = cluster.backends.map(backendService);
  const stopAll = () => Promise.all([lbService(cluster, clusterFile, 'rr'), ...backends].map(stop));

  switch (command) {
    case 'status':
      return showStatus(cluster);

    case 'deploy': {
      lock.assertFree();
      const sha = await resolveRef(repoRoot, args[0] ?? 'main');
      const wasRunning = (await stopAll()).some(Boolean);
      await deploy(cluster, sha);
      console.log(`deploy ${sha.slice(0, 7)} ครบ ${cluster.hosts.length} เครื่อง${wasRunning ? ' (โปรแกรมที่เปิดอยู่ถูกปิด สั่ง labctl start เพื่อเปิดใหม่)' : ''}`);
      return;
    }

    case 'start':
      lock.assertFree();
      await stopAll(); // ตัวที่เปิดค้างอยู่อาจใช้ค่าเก่าจาก cluster.yaml
      await Promise.all(backends.map(start));
      await start(lbService(cluster, clusterFile, flags.policy));
      return showStatus(cluster);

    case 'stop': {
      lock.assertFree();
      const stopped = (await stopAll()).filter(Boolean).length;
      console.log(`ปิดแล้ว ${stopped} โปรแกรม`);
      return;
    }

    case 'preflight':
      if (!(await checkReady(cluster))) process.exitCode = 1;
      return;

    case 'calibrate':
      return withLock(lock, stopAll, async (signal) => {
        if (args.length === 0) throw new Error('ระบุชื่อ workload อย่างน้อยหนึ่งชื่อ เช่น labctl calibrate light mixed');
        if (!flags['skip-preflight'] && !(await checkReady(cluster))) throw new Error('เครื่องยังไม่พร้อม');
        await Promise.all(backends.map(start));
        const out = join(resultsRoot(cluster), 'calibration', new Date().toISOString().slice(0, 19).replaceAll(':', ''));
        const files = args.flatMap((name) => ['--workload', join(cluster.loadgen.host.app, 'configs/workloads', `${name}.yaml`)]);
        const stdout = await runLoadgen(cluster, ['--cluster', clusterFile, ...files, '--seconds', flags.seconds, '--out', out], cluster.loadgen.cores, signal, 'calibrate.ts');
        const capacity = JSON.parse(stdout) as Record<string, { total: number; perBackend: Record<string, number> }>;
        const ids = cluster.backends.map((b) => b.id);
        console.log(table([
          ['workload', ...ids, 'รวม (request/วินาที)'],
          ...Object.entries(capacity).map(([name, c]) => [name, ...ids.map((id) => c.perBackend[id]!.toFixed(0)), c.total.toFixed(0)]),
        ]));
        const doc = parseDocument(readFileSync(clusterFile, 'utf8'));
        for (const [name, c] of Object.entries(capacity)) doc.setIn(['capacity_rps', name], Math.round(c.total));
        writeFileSync(clusterFile, doc.toString({ lineWidth: 0 }));
        console.log(`บันทึก capacity_rps ลง ${clusterFile} แล้ว ผลดิบอยู่ที่ ${out}`);
      });

    case 'run':
      return withLock(lock, stopAll, async (signal) => {
        if (!args[0]) throw new Error('ระบุไฟล์การทดลอง เช่น labctl run configs/experiments/smoke.yaml');
        const experiment = loadExperiment(args[0]);
        const root = cluster.loadgen.host.root;
        const cells = planCells(experiment, cluster.capacityRps);
        assertSameSetup(root, experiment, {
          commit: await runOn(cluster.loadgen.host, `git -C ${quote(cluster.loadgen.host.app)} rev-parse --short HEAD`),
          cells,
          backends: cluster.backends.map((b) => ({ id: b.id, workers: b.workers, speed: b.speed, cores: b.cores })),
        });
        const todo = cells.filter((c) => !isDone(root, experiment, c));
        console.log(`${experiment.name}: ทั้งหมด ${cells.length} รอบ เสร็จแล้ว ${cells.length - todo.length} เหลือ ${todo.length} (ราว ${Math.ceil((todo.length * (experiment.seconds + 4)) / 60)} นาที)`);
        if (todo.length === 0) return;
        if (!flags['skip-preflight'] && !(await checkReady(cluster))) throw new Error('เครื่องยังไม่พร้อม');
        await Promise.all(backends.map(start));
        for (const [i, cell] of todo.entries()) {
          const s = await runCell(cluster, clusterFile, experiment, cell, signal);
          console.log([
            `[${i + 1}/${todo.length}]`, cell.workload, cell.level, cell.policy, `รอบ ${cell.rep}`,
            `| p50 ${s.latencyMs.p50.toFixed(1)}  p95 ${s.latencyMs.p95.toFixed(1)}  p99 ${s.latencyMs.p99.toFixed(1)} ms`,
            `| ${s.throughputRps.toFixed(0)} req/s  error ${(s.errorRate * 100).toFixed(2)}%  ยิงช้า p99 ${s.lagMs.p99.toFixed(2)} ms`,
          ].join(' '));
        }
        console.log(`ผลอยู่ที่ ${join(resultsRoot(cluster), experiment.name)}`);
      });

    default:
      throw new Error(`ไม่รู้จักคำสั่ง "${command}"\n\n${USAGE}`);
  }
}

async function checkReady(cluster: Cluster): Promise<boolean> {
  const checks = await preflight(cluster);
  const mark = { ok: '✔', warn: '!', fail: '✖' };
  for (const c of checks) console.log(`${mark[c.level]} ${c.host}: ${c.message}`);
  return checks.every((c) => c.level !== 'fail');
}

/**
 * รันงานโดยถือ lock ไว้ ปิดโปรแกรมทุกตัวก่อนเริ่ม (ตัวที่ค้างอยู่อาจใช้โค้ดหรือค่าเก่า)
 * และปิดอีกครั้งเมื่อจบเสมอ ไม่ทิ้งอะไรไว้บนเครื่องที่ใช้ร่วมกัน
 */
async function withLock(lock: ExperimentLock, stopAll: () => Promise<unknown>, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
  lock.acquire();
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt).once('SIGTERM', interrupt);
  try {
    await stopAll();
    await work(controller.signal);
  } catch (err) {
    if (!controller.signal.aborted) throw err;
    console.log('\nหยุดแล้ว สั่งคำสั่งเดิมอีกครั้งเพื่อทำต่อ');
    process.exitCode = 130;
  } finally {
    await stopAll();
    lock.release();
  }
}

async function showStatus(cluster: Cluster): Promise<void> {
  const down = (err: unknown) => `ต่อไม่ได้: ${err instanceof Error ? err.message.split('\n')[0] : err}`;
  const hosts = await Promise.all(cluster.hosts.map(async (h) => {
    try {
      const f = await inspectHost(h);
      return [h.name, f.commit ? f.commit + (f.dirty ? ' (ถูกแก้)' : '') : 'ยังไม่ deploy', `${((1 - f.cpuBusy) * 100).toFixed(0)}%`,
        `${(f.memoryFreeMb / 1024).toFixed(1)} GB`, `${f.diskFreeGb} GB`, `${f.clockOffsetMs} ms`];
    } catch (err) {
      return [h.name, down(err), '', '', '', ''];
    }
  }));
  console.log(table([['เครื่อง', 'commit', 'CPU ว่าง', 'RAM ว่าง', 'ดิสก์ว่าง', 'นาฬิกาต่าง'], ...hosts]));

  const services = await Promise.all([
    ...cluster.backends.map(async (b) => {
      try {
        const s = await getJson<Record<string, number | string>>(`http://${b.host.address}:${b.port}/stats`, 1500);
        return [b.id, b.host.name, 'ทำงาน', String(s.commit), `worker ${s.busy}/${s.workers}  คิว ${s.queued}  เสร็จแล้ว ${s.completed}`];
      } catch {
        return [b.id, b.host.name, 'ปิดอยู่', '', ''];
      }
    }),
    (async () => {
      const { host, bind, port } = cluster.lb;
      try {
        const m = await getJson<{ policy: string; commit: string; requests: number }>(`http://${bind}:${port}/__lb/metrics`, 1500);
        return ['lb', host.name, 'ทำงาน', m.commit, `policy ${m.policy}  ส่งต่อแล้ว ${m.requests}`];
      } catch {
        return ['lb', host.name, 'ปิดอยู่', '', ''];
      }
    })(),
  ]);
  console.log(`\n${table([['โปรแกรม', 'เครื่อง', 'สถานะ', 'commit', 'รายละเอียด'], ...services])}`);
}

main().catch((err: unknown) => {
  console.error(`ผิดพลาด: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
});
