import type { Policy } from '../policy.ts';

/**
 * วนส่งตามกำลังของเครื่อง ใช้วิธี smooth ของ nginx
 * ทุกรอบ: ทุกเครื่องได้แต้มเพิ่มเท่าน้ำหนักของตัวเอง เครื่องที่แต้มสูงสุดได้งาน แล้วถูกหักแต้มเท่าน้ำหนักรวม
 * ผลคือเครื่องเร็วได้งานบ่อยกว่า แต่งานไม่กองติดกันเป็นชุด
 */
export function weightedRoundRobin(): Policy {
  let points: number[] = [];
  return {
    name: 'wrr',
    pick(_request, servers) {
      if (points.length !== servers.length) points = servers.map(() => 0);
      let total = 0;
      let best = 0;
      for (let i = 0; i < servers.length; i++) {
        const weight = servers[i]!.workers * servers[i]!.speed;
        points[i]! += weight;
        total += weight;
        if (points[i]! > points[best]!) best = i;
      }
      points[best]! -= total;
      return best;
    },
  };
}
