import type { Policy } from '../policy.ts';

/** วนส่งทีละเครื่องเท่าๆ กัน ไม่สนว่าเครื่องเร็วหรือช้า */
export function roundRobin(): Policy {
  let next = -1;
  return {
    name: 'rr',
    pick(_request, servers) {
      next = (next + 1) % servers.length;
      return next;
    },
  };
}
