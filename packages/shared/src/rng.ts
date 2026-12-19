/**
 * ตัวสุ่มที่กำหนด seed ได้ (mulberry32)
 * ใช้แทน Math.random() เพราะ seed เดิมต้องได้ลำดับเลขเดิมเสมอ
 * ทุกอัลกอริทึมจึงเจอ request ชุดเดียวกัน และทำการทดลองซ้ำได้
 */
export class Rng {
  #state: number;

  constructor(seed: number) {
    this.#state = seed >>> 0;
  }

  /** เลขสุ่มในช่วง [0, 1) */
  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** ระยะห่างระหว่าง request แบบ Poisson (exponential) */
  exponential(mean: number): number {
    return -Math.log(1 - this.next()) * mean;
  }

  /** ค่าที่ส่วนใหญ่เล็ก แต่มีบางตัวใหญ่มาก (หางยาว) */
  lognormal(median: number, sigma: number): number {
    const u = 1 - this.next();
    const v = this.next();
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    return median * Math.exp(sigma * z);
  }

  /** เลือก index ตามน้ำหนัก เช่น [70, 30] จะได้ 0 ประมาณ 70% */
  weighted(weights: readonly number[]): number {
    const total = weights.reduce((a, b) => a + b, 0);
    let r = this.next() * total;
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i]!;
      if (r < 0) return i;
    }
    return weights.length - 1;
  }
}
