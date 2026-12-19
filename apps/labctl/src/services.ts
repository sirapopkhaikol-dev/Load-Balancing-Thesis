import { setTimeout as sleep } from 'node:timers/promises';
import type { BackendConfig, Cluster, HostConfig } from '#shared/cluster.ts';
import { quote, runOn } from './shell.ts';

/** โปรแกรมหนึ่งตัวที่ labctl เปิดและปิดได้ */
export interface Service {
  id: string;
  host: HostConfig;
  entry: string;
  args: string[];
  /** 0 = ปกติ, มากกว่า 0 = ยอมให้โปรแกรมอื่นใช้ CPU ก่อน */
  nice: number;
  cores: string | null;
  /** ตอบ JSON ที่มี pid ของตัวเอง */
  healthUrl: string;
}

export function backendService(b: BackendConfig): Service {
  const args = ['--id', b.id, '--host', b.host.address, '--port', String(b.port), '--workers', String(b.workers)];
  if (b.cores) args.push('--cores', b.cores);
  return {
    id: b.id,
    host: b.host,
    entry: 'apps/backend/src/main.ts',
    args,
    nice: 10, // เครื่องนี้ใช้ร่วมกัน ถ้าไม่มีใครใช้อยู่ ความเร็วเท่าเดิม
    cores: b.cores,
    healthUrl: `http://${b.host.address}:${b.port}/healthz`,
  };
}

export function lbService(cluster: Cluster, clusterFile: string, policy: string): Service {
  const { host, bind, port, cores } = cluster.lb;
  if (host.ssh) throw new Error('lb.host must be the machine that runs labctl');
  return {
    id: 'lb',
    host,
    entry: 'apps/lb/src/main.ts',
    args: ['--cluster', clusterFile, '--policy', policy],
    nice: 0,
    cores,
    healthUrl: `http://${bind}:${port}/__lb/metrics`,
  };
}

/**
 * ส่วนหัวของทุก script ฟังก์ชัน ours ตอบว่า PID นี้เป็นโปรแกรมของเราจริงไหม
 * เช็กแค่เลข PID ไม่พอ เพราะหลังเครื่องรีบูต เลขเดิมอาจกลายเป็นโปรแกรมของรุ่นน้อง
 */
function prelude(s: Service): string {
  const marker = s.id === 'lb' ? s.entry : `${s.entry} --id ${s.id} `;
  return `
set -u
root=${quote(s.host.root)} app=${quote(s.host.app)} marker=${quote(marker)}
pidfile="$root/run/${s.id}.pid" log="$root/logs/${s.id}.log"
ours() { [ -n "$1" ] && [ -r "/proc/$1/cmdline" ] && tr '\\0' ' ' < "/proc/$1/cmdline" | grep -qF -- "$marker"; }
pid=$(cat "$pidfile" 2>/dev/null)
`;
}

export async function start(s: Service): Promise<void> {
  const command = [
    ...(s.nice ? ['nice', '-n', String(s.nice)] : []),
    ...(s.cores ? ['taskset', '-c', s.cores] : []),
    s.host.node, s.entry, ...s.args,
  ].map(quote).join(' ');
  const pid = await runOn(s.host, `${prelude(s)}
if ours "$pid"; then echo "$pid"; exit 0; fi
cd "$app" || exit 1
mkdir -p "$root/run" "$root/logs"
commit=$(git rev-parse --short HEAD 2>/dev/null)
git diff --quiet HEAD 2>/dev/null || commit="$commit-dirty"
setsid nohup ${command} --commit "$commit" >> "$log" 2>&1 < /dev/null &
echo $! | tee "$pidfile"
`);
  await waitHealthy(s, Number(pid));
}

/** คืน true ถ้ามีตัวที่กำลังทำงานอยู่และถูกปิด */
export async function stop(s: Service): Promise<boolean> {
  const out = await runOn(s.host, `${prelude(s)}
if ! ours "$pid"; then rm -f "$pidfile"; echo idle; exit 0; fi
kill "$pid"
for _ in $(seq 50); do ours "$pid" || break; sleep 0.1; done
if ours "$pid"; then kill -9 "$pid"; fi
rm -f "$pidfile"
echo stopped
`);
  return out === 'stopped';
}

export async function getJson<T>(url: string, timeoutMs = 2000): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return (await res.json()) as T;
}

async function waitHealthy(s: Service, pid: number, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let reason = `not answering at ${s.healthUrl}`;
  while (Date.now() < deadline) {
    try {
      // มีคนตอบอย่างเดียวไม่พอ อาจเป็นโปรแกรมอื่นที่ใช้พอร์ตเดียวกันอยู่ก่อน
      if ((await getJson<{ pid: number }>(s.healthUrl, 1000)).pid === pid) return;
    } catch {
      // ยังเปิดไม่เสร็จ
    }
    // ถ้าโปรแกรมล้มไปแล้วให้แจ้งทันที ไม่ต้องรอจนหมดเวลา
    if ((await runOn(s.host, `${prelude(s)}\nours "$pid" && echo alive || echo dead`)) === 'dead') {
      reason = 'crashed on startup';
      break;
    }
    await sleep(100);
  }
  const log = await runOn(s.host, `tail -n 12 ${quote(`${s.host.root}/logs/${s.id}.log`)}`).catch(() => '(no log)');
  throw new Error(`${s.id} on ${s.host.name}: ${reason}\n${log}`);
}
