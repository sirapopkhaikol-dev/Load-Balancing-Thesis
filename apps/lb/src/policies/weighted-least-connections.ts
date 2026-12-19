import type { Policy } from '../policy.ts';

/**
 * ส่งไปเครื่องที่งานค้างน้อยที่สุดเมื่อเทียบกับกำลังของเครื่อง
 *
 * มาจากสูตรกลางของงานวิจัย  score = (งานที่ค้าง + cost ของ request นี้) / จำนวน worker
 * โดยถือว่าทุก request หนักเท่ากัน (cost = 1 / speed)  จึงเหลือ  (inflight + 1) / (workers x speed)
 */
export function weightedLeastConnections(): Policy {
  let start = 0;
  return {
    name: 'wlc',
    pick(_request, servers) {
      const n = servers.length;
      let best = start;
      let bestScore = Infinity;
      for (let k = 0; k < n; k++) {
        const i = (start + k) % n;
        const s = servers[i]!;
        const score = (s.inflight + 1) / (s.workers * s.speed);
        if (score < bestScore) {
          best = i;
          bestScore = score;
        }
      }
      // เริ่มไล่จากเครื่องถัดไปเสมอ เวลาคะแนนเท่ากันงานจะได้ไม่ไปกองที่เครื่องแรก
      start = (best + 1) % n;
      return best;
    },
  };
}
