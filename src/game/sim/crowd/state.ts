import type { Body, World } from '../Physics';
import type { Rng } from '../rng';
import type { Agent } from './types';

/**
 * Mutable crowd bag shared by the split modules.
 * `rng` is the single stream CrowdSim was constructed with. Every random
 * call goes through it. Do not replace it or call Math.random.
 */
export interface CrowdState {
  world: World;
  rng: Rng;
  agents: Agent[];
  byBody: Map<number, Agent>;
  /** Scratch buffer for world.query. Never retain it across calls. */
  tmp: Body[];
  /** Last sim time seen in update(). */
  now: number;
  clusterSeq: number;
  spawnAcc: number;
  boardBudget: number;
  boardedCount: number;
}
