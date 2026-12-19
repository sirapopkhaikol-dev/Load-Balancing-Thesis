import type { Cluster, HostConfig } from '#shared/cluster.ts';
import { quote, runOn } from './shell.ts';

/** ข้อมูลของเครื่องหนึ่งเครื่อง อ่านอย่างเดียว ไม่แก้อะไร */
export interface HostFacts {
  commit: string;
  dirty: boolean;
  /** นาฬิกาเครื่องนั้นเร็วกว่าเครื่องนี้กี่ ms (ติดลบ = ช้ากว่า) */
  clockOffsetMs: number;
  /** CPU ที่ถูกใช้ทั้งเครื่อง 0-1 */
  cpuBusy: number;
  topProcess: string;
  memoryFreeMb: number;
  diskFreeGb: number;
  slurmJobs: number;
  ollamaModels: string;
}

export async function inspectHost(host: HostConfig, sampleSeconds = 1): Promise<HostFacts> {
  const sent = Date.now();
  const out = await runOn(host, `
echo "epoch=$(date +%s%3N)"
cd ${quote(host.app)} 2>/dev/null && {
  echo "commit=$(git rev-parse --short HEAD 2>/dev/null)"
  echo "dirty=$(git status --porcelain 2>/dev/null | head -c1 | wc -c)"
}
ticks() { awk '/^cpu /{idle=$5+$6; for(i=2;i<=9;i++) total+=$i; print total, idle}' /proc/stat; }
read t0 i0 <<< "$(ticks)"; sleep ${sampleSeconds}; read t1 i1 <<< "$(ticks)"
echo "busy=$(awk -v t=$((t1-t0)) -v i=$((i1-i0)) 'BEGIN{print (t ? 1-i/t : 0)}')"
# ปกติ top จะสร้างโฟลเดอร์ ~/.config/procps เอง จึงชี้ไปที่อื่นที่เขียนไม่ได้
echo "top=$(XDG_CONFIG_HOME=/nonexistent top -b -n1 -w 200 | awk 'NR>7 && $9>0 {print $12" "$9"%"; exit}')"
echo "mem=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)"
echo "disk=$(df -P -BG ${quote(host.root)} 2>/dev/null | awk 'NR==2{print int($4)}')"
echo "slurm=$(command -v squeue >/dev/null && timeout 5 squeue -h -t R 2>/dev/null | wc -l)"
echo "ollama=$(timeout 2 curl -s http://127.0.0.1:11434/api/ps 2>/dev/null | grep -o '"name":"[^"]*"' | cut -d'"' -f4 | tr '\\n' ' ')"
`);
  const value = Object.fromEntries(out.split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  const num = (key: string) => Number(value[key] || 0);
  return {
    commit: value.commit ?? '',
    dirty: num('dirty') > 0,
    // epoch ถูกอ่านตั้งแต่บรรทัดแรก ความคลาดเคลื่อนจึงเหลือแค่เวลาเปิดสาย ssh
    clockOffsetMs: num('epoch') - sent,
    cpuBusy: num('busy'),
    topProcess: value.top ?? '',
    memoryFreeMb: num('mem'),
    diskFreeGb: num('disk'),
    slurmJobs: num('slurm'),
    ollamaModels: (value.ollama ?? '').trim(),
  };
}

export interface Check {
  level: 'ok' | 'warn' | 'fail';
  host: string;
  message: string;
}

/** ตัดสินว่าเครื่องพร้อมทดลองไหม แยกจากการอ่านข้อมูลเพื่อให้ test ได้ */
export function judge(host: string, f: HostFacts): Check[] {
  const checks: Check[] = [];
  const add = (level: Check['level'], message: string) => checks.push({ level, host, message });

  if (!f.commit) add('fail', 'ยังไม่มีโค้ด สั่ง labctl deploy ก่อน');
  else if (f.dirty) add('fail', `โค้ดใน app ถูกแก้โดยตรง (commit ${f.commit})`);
  if (f.slurmJobs > 0) add('fail', `มีงาน Slurm กำลังรัน ${f.slurmJobs} งาน`);
  if (f.ollamaModels) add('fail', `มีคนใช้ Ollama อยู่ (${f.ollamaModels})`);
  if (f.cpuBusy > 0.1) add('fail', `มีโปรแกรมอื่นใช้ CPU ${(f.cpuBusy * 100).toFixed(0)}% ของเครื่อง (${f.topProcess})`);
  else if (f.cpuBusy > 0.04) add('warn', `CPU ไม่ว่างสนิท ${(f.cpuBusy * 100).toFixed(0)}% (${f.topProcess})`);
  if (f.memoryFreeMb < 700) add('fail', `หน่วยความจำเหลือ ${f.memoryFreeMb} MB`);
  if (f.diskFreeGb < 5) add('fail', `ดิสก์เหลือ ${f.diskFreeGb} GB`);
  if (Math.abs(f.clockOffsetMs) > 2000) {
    add('warn', `นาฬิกาต่างจากเครื่องนี้ ${(f.clockOffsetMs / 1000).toFixed(1)} วินาที (ไม่กระทบ latency เพราะจับเวลาที่เครื่องเดียว แต่ log จะเทียบกันยาก)`);
  }
  if (checks.every((c) => c.level !== 'fail')) add('ok', `พร้อม (commit ${f.commit}, CPU ว่าง ${((1 - f.cpuBusy) * 100).toFixed(0)}%)`);
  return checks;
}

export async function preflight(cluster: Cluster): Promise<Check[]> {
  const facts = await Promise.all(cluster.hosts.map(async (host) => {
    try {
      return { host, facts: await inspectHost(host, 2) };
    } catch (err) {
      return { host, error: err instanceof Error ? err.message : String(err) };
    }
  }));
  const checks = facts.flatMap(({ host, facts: f, error }): Check[] =>
    f ? judge(host.name, f) : [{ level: 'fail', host: host.name, message: `ต่อไม่ได้: ${error}` }]);
  const commits = new Set(facts.flatMap(({ facts: f }) => (f?.commit ? [f.commit] : [])));
  if (commits.size > 1) checks.push({ level: 'fail', host: 'ทุกเครื่อง', message: `commit ไม่ตรงกัน: ${[...commits].join(', ')}` });
  return checks;
}
