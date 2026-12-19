import { spawn } from 'node:child_process';
import type { HostConfig } from '#shared/cluster.ts';

/** ใส่ quote ให้ค่าที่จะฝังใน script ช่องว่างหรืออักขระพิเศษจะได้ไม่กลายเป็นคำสั่ง */
export function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** รัน bash script บนเครื่องที่ระบุ (เครื่องนี้หรือผ่าน ssh) แล้วคืน stdout */
export function runOn(host: HostConfig, script: string, timeoutMs = 60_000): Promise<string> {
  const [command, args] = host.ssh
    ? ['ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', ...host.ssh, 'bash -s']] as const
    : ['bash', ['-s']] as const;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'pipe', timeout: timeoutMs });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (s: string) => (stdout += s));
    child.stderr.setEncoding('utf8').on('data', (s: string) => (stderr += s));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) return resolve(stdout.trim());
      const reason = signal ? `killed by ${signal} after ${timeoutMs} ms` : `exit ${code}`;
      reject(new Error(`${host.name}: ${stderr.trim() || stdout.trim() || reason}`));
    });
    child.stdin.on('error', () => {}); // ssh ต่อไม่ติดแล้วปิด stdin ก่อน ให้ไปรายงานที่ close
    child.stdin.end(script);
  });
}
