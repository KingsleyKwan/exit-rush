import type { World } from './Physics';
import type { PassengerKind } from '../PassengerTypes';
import type { BossKind } from '../bosses';
import type { LevelDef } from '../levels';
import { TUNING } from './tuning';
import type { Rng } from './rng';
import type { CrowdState } from './crowd/state';
import type { Agent, AgentMode, CrowdCtx } from './crowd/types';
import { spawnGroup as spawnGroupUnit } from './crowd/agents';
import { spawnInitial as placeInitial } from './crowd/crowdSpawn';
import { activeBoardersNearDoor as countBoarders, tickBoarding as stepBoarding } from './crowd/doorFlow';
import { bosses as listBosses, hitBoss as chipBoss, spawnBoss as placeBoss } from './crowd/bosses';
import {
  annoy as pokeAngry,
  auraSlowAt as auraAt,
  isSplit as coupleSplit,
  noiseAt as noiseLevel,
  shakeOffBrats as dazeBrats,
  splitCouple as breakCouple,
  squatLateralDrag as squatDrag,
} from './crowd/specialPassengers';
import { update as stepCrowd } from './crowd/crowdForces';

export type { Agent, AgentMode, BossState, CrowdCtx } from './crowd/types';
export { resetAgentIds } from './crowd/ids';

/**
 * Crowd orchestrator. Spawning, door flow, boss wear, and steering live in
 * `sim/crowd/*`. This class keeps the public API and the one injected rng.
 */
export class CrowdSim {
  readonly agents: Agent[];
  readonly byBody: Map<number, Agent>;
  private readonly cs: CrowdState;

  constructor(world: World, rng: Rng) {
    this.agents = [];
    this.byBody = new Map();
    this.cs = {
      world,
      rng,
      agents: this.agents,
      byBody: this.byBody,
      tmp: [],
      now: 0,
      clusterSeq: 0,
      spawnAcc: 0,
      boardBudget: 0,
      boardedCount: 0,
    };
  }

  /** Sim time of the last update (views use it for boss yield state). */
  get time(): number {
    return this.cs.now;
  }

  get bodyCount(): number {
    return this.cs.world.bodies.length;
  }

  get boardBudget(): number {
    return this.cs.boardBudget;
  }

  set boardBudget(v: number) {
    this.cs.boardBudget = v;
  }

  get boardedCount(): number {
    return this.cs.boardedCount;
  }

  set boardedCount(v: number) {
    this.cs.boardedCount = v;
  }

  /** Spawn one "unit" of a kind (families = 3, couples = 2, luggage = owner + case). */
  spawnGroup(kind: PassengerKind, x: number, z: number, mode: AgentMode, spread = 0.5): Agent[] {
    return spawnGroupUnit(this.cs, kind, x, z, mode, spread);
  }

  spawnInitial(level: LevelDef, openBays: readonly number[], avoidX: number, avoidZ: number): void {
    placeInitial(this.cs, level, openBays, avoidX, avoidZ);
  }

  /** Spawn one boss (public for scripted tests). */
  spawnBoss(kind: BossKind, x: number, z: number, size: number = TUNING.boss.scale): void {
    placeBoss(this.cs, kind, x, z, size);
  }

  /** Boss agents (both couple halves included). */
  bosses(): Agent[] {
    return listBosses(this.cs);
  }

  /** Called when the player's shove lands on a boss: chips the stubbornness bar. */
  hitBoss(a: Agent, power: number): void {
    chipBoss(this.cs, a, power);
  }

  /** Counterflow: boarders stream in from the platform while the doors are open. */
  tickBoarding(dt: number, level: LevelDef, openBays: readonly number[], time: number, doorOpen: number): void {
    stepBoarding(this.cs, dt, level, openBays, time, doorOpen);
  }

  activeBoardersNearDoor(wallX: number, openBays: readonly number[]): number {
    return countBoarders(this.cs, wallX, openBays);
  }

  /**
   * Extra crowd-drag when weaving laterally past a planted squat
   * (low body, hard to slip past). A walking squatter does not drag.
   */
  squatLateralDrag(px: number, pz: number, aimX: number, aimZ: number): number {
    return squatDrag(this.cs, px, pz, aimX, aimZ);
  }

  /**
   * 大聲公 noise intensity at a point: 0 outside every loudmouth's radius, else the summed
   * falloff (edge → 1 at the centre), capped at `stackCap`. Multiply by `drainPeak` for stamina/s.
   */
  noiseAt(x: number, z: number): number {
    return noiseLevel(this.cs, x, z);
  }

  /** Combined stench slow (0–1, before WIS resist) at a point. */
  auraSlowAt(x: number, z: number): number {
    return auraAt(this.cs, x, z);
  }

  /** STR Split: a shove breaks this couple's hand-hold for a while and pops them apart. */
  splitCouple(a: Agent): boolean {
    return breakCouple(this.cs, a);
  }

  isSplit(a: Agent): boolean {
    return coupleSplit(this.cs, a);
  }

  /** STA Second Wind: knock nearby brats away and daze them (no darting) for a while. */
  shakeOffBrats(x: number, z: number): number {
    return dazeBrats(this.cs, x, z);
  }

  /** Called when the player shoves an angry man: he retaliates fast. */
  annoy(a: Agent): void {
    pokeAngry(a);
  }

  update(dt: number, ctx: CrowdCtx): void {
    stepCrowd(this.cs, dt, ctx);
  }
}
