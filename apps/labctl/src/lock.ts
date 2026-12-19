import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** กันไม่ให้ deploy หรือ stop ระหว่างที่การทดลองกำลังรัน */
export class ExperimentLock {
  readonly #path: string;

  constructor(root: string) {
    this.#path = `${root}/run/experiment.lock`;
  }

  /** PID ของการทดลองที่กำลังรัน หรือ null */
  holder(): number | null {
    try {
      const pid = Number(readFileSync(this.#path, 'utf8'));
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('labctl') ? pid : null;
    } catch {
      return null; // ไม่มีไฟล์ หรือ process นั้นจบไปแล้ว เช่น เครื่องดับกลางคัน
    }
  }

  assertFree(): void {
    const pid = this.holder();
    if (pid !== null && pid !== process.pid) throw new Error(`an experiment is running (pid ${pid}), wait for it or press Ctrl+C there first`);
  }

  acquire(): void {
    this.assertFree();
    mkdirSync(dirname(this.#path), { recursive: true });
    writeFileSync(this.#path, String(process.pid));
  }

  release(): void {
    rmSync(this.#path, { force: true });
  }
}
