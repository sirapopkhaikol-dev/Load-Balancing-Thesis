import type { Policy } from '../policy.ts';
import { roundRobin } from './round-robin.ts';
import { weightedLeastConnections } from './weighted-least-connections.ts';
import { weightedRoundRobin } from './weighted-round-robin.ts';

const factories: Record<string, () => Policy> = {
  rr: roundRobin,
  wrr: weightedRoundRobin,
  wlc: weightedLeastConnections,
};

export const policyNames = Object.keys(factories);

export function createPolicy(name: string): Policy {
  const factory = factories[name];
  if (!factory) throw new Error(`unknown policy "${name}", choose one of: ${policyNames.join(', ')}`);
  return factory();
}
