import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

/**
 * ผังของ cluster อยู่ในไฟล์ YAML ไฟล์เดียว ทุกโปรแกรมอ่านจากที่นี่
 * ไฟล์ของแล็บจริงมี IP จึงเก็บไว้นอก repo ดูตัวอย่างที่ configs/cluster.example.yaml
 */

export interface HostConfig {
  name: string;
  /** IP ที่เครื่องอื่นใช้เรียก */
  address: string;
  /** ค่าที่ต่อท้ายคำสั่ง ssh เพื่อเข้าเครื่องนั้น ถ้าเป็น null แปลว่าเป็นเครื่องที่รันคำสั่งอยู่ */
  ssh: string[] | null;
  /** โฟลเดอร์ทำงานบนเครื่องนั้น ไฟล์ run/ และ logs/ จะอยู่ในนี้ */
  root: string;
  /** โฟลเดอร์ของโค้ดที่จะรัน */
  app: string;
  node: string;
}

export interface BackendConfig {
  id: string;
  host: HostConfig;
  port: number;
  workers: number;
  /** ความเร็วต่อ worker เทียบกับเครื่องที่ช้าที่สุด (1.0) */
  speed: number;
  cores: string | null;
}

export interface Cluster {
  name: string;
  /** URL ที่ทุกเครื่องใช้ดึงโค้ด */
  repo: string | null;
  hosts: HostConfig[];
  lb: { host: HostConfig; bind: string; port: number; cores: string | null };
  loadgen: { host: HostConfig; cores: string | null };
  backends: BackendConfig[];
  /** จำนวน request ต่อวินาทีสูงสุดที่ระบบรับได้ ของแต่ละ workload (ได้จาก labctl calibrate) */
  capacityRps: Record<string, number>;
}

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export function loadCluster(path: string): Cluster {
  try {
    return parseCluster(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`${path}: ${err instanceof Error ? err.message : err}`, { cause: err });
  }
}

export function parseCluster(yaml: string): Cluster {
  const raw = section(parse(yaml), 'cluster');
  const sshConfig = optionalText(raw.ssh_config);
  const hosts = Object.entries(section(raw.hosts, 'hosts')).map(([name, value]) => parseHost(name, value, sshConfig));
  const hostOf = (value: unknown, where: string) => {
    const host = hosts.find((h) => h.name === value);
    if (!host) throw new Error(`${where}: unknown host "${String(value)}"`);
    return host;
  };

  const lb = section(raw.lb, 'lb');
  const loadgen = section(raw.loadgen, 'loadgen');
  if (!Array.isArray(raw.backends) || raw.backends.length === 0) throw new Error('backends: need at least one');
  const backends = raw.backends.map((value, i): BackendConfig => {
    const where = `backends[${i}]`;
    const b = section(value, where);
    return {
      id: text(b.id, `${where}.id`),
      host: hostOf(b.host, where),
      port: positive(b.port, `${where}.port`),
      workers: positive(b.workers, `${where}.workers`),
      speed: positive(b.speed, `${where}.speed`),
      cores: optionalText(b.cores),
    };
  });
  for (const [what, values] of [
    ['id', backends.map((b) => b.id)],
    ['address', backends.map((b) => `${b.host.address}:${b.port}`)],
  ] as const) {
    if (new Set(values).size !== values.length) throw new Error(`backends: two backends share the same ${what}`);
  }

  return {
    name: text(raw.name, 'name'),
    repo: optionalText(raw.repo),
    hosts,
    lb: {
      host: hostOf(lb.host, 'lb'),
      bind: text(lb.bind, 'lb.bind'),
      port: positive(lb.port, 'lb.port'),
      cores: optionalText(lb.cores),
    },
    loadgen: { host: hostOf(loadgen.host, 'loadgen'), cores: optionalText(loadgen.cores) },
    backends,
    capacityRps: (raw.capacity_rps ?? {}) as Record<string, number>,
  };
}

function parseHost(name: string, value: unknown, sshConfig: string | null): HostConfig {
  const h = section(value, `hosts.${name}`);
  const sshName = optionalText(h.ssh);
  const ssh = sshName ? [...(sshConfig ? ['-F', sshConfig] : []), sshName] : null;
  // path บนเครื่องอื่นต้องเขียนเต็ม ส่วนเครื่องนี้เขียนแบบเทียบกับโฟลเดอร์ repo ได้
  const path = (p: string) => (ssh ? p : resolve(repoRoot, p));
  const root = path(text(h.root, `hosts.${name}.root`));
  const app = optionalText(h.app);
  return {
    name,
    address: text(h.address, `hosts.${name}.address`),
    ssh,
    root,
    app: app ? path(app) : `${root}/app`,
    node: optionalText(h.node) ?? `${root}/tools/node/bin/node`,
  };
}

function section(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where}: missing section`);
  return value as Record<string, unknown>;
}

function text(value: unknown, where: string): string {
  if (typeof value !== 'string' || value === '') throw new Error(`${where}: missing text`);
  return value;
}

function optionalText(value: unknown): string | null {
  // ใน YAML คอร์เดียวเช่น "cores: 2" ถูกอ่านเป็นตัวเลข
  return value === undefined || value === null ? null : String(value);
}

function positive(value: unknown, where: string): number {
  if (typeof value !== 'number' || !(value > 0)) throw new Error(`${where}: must be a number above 0`);
  return value;
}
