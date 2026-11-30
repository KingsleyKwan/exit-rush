import type { LevelDef } from '../../levels';
import { CAR_Z_MAX, CAR_Z_MIN, TUNING, doorWallX, nearestDoorBay } from '../tuning';
import type { CrowdState } from './state';
import { clamp, pickKind } from './util';
import { removeAgent, spawnGroup } from './agents';
import { groupCoversGap, shapedCar } from './crowdPathing';

export function spawnBoarderUnit(cs: CrowdState, level: LevelDef, openBays: readonly number[]): number {
  const shaped = shapedCar(level);
  for (let attempt = 0; attempt < 4; attempt++) {
    let kind = pickKind(level.mix, cs.rng);
    // 大聲公 are riders already mid-call; boarders streaming through the door would park the
    // noise zone on the exit itself (unavoidable), so they board as plain commuters.
    if (kind === 'loud') kind = 'normal';
    // Same for stench once the car is shaped: a cloud waiting on the platform
    // sits on the opening, so the squeeze is unavoidable. Before L20 they still board.
    if (kind === 'stench' && shaped) kind = 'normal';
    const wall = doorWallX();
    const bay = openBays[Math.floor(cs.rng() * openBays.length)] ?? 0;
    // Platform side (−X), lined up on a door bay.
    const x = wall - 0.55 - cs.rng() * 1.6;
    const z = bay + (cs.rng() - 0.5) * 1.1;
    const made = spawnGroup(cs, kind, x, z, 'boarder', 0.6);
    if (made.length === 0) return 0;
    // A child or suitcase can step off the platform into the opening. They still
    // walk in during the round; they must not spawn already filling the squeeze.
    if (shaped && groupCoversGap(made, openBays)) {
      for (const a of made) removeAgent(cs, a);
      continue;
    }
    // Goal deep toward the far (+X) side of the car.
    const gx = 0.4 + cs.rng() * 1.2;
    const gz = bay + (cs.rng() - 0.5) * 2.4;
    const doorZAim = bay + (cs.rng() - 0.5) * 0.5;
    for (const a of made) {
      a.goalX = clamp(gx + (a.body.x - made[0].body.x), -TUNING.car.halfWidth + 0.4, TUNING.car.halfWidth - 0.35);
      a.goalZ = clamp(gz + (a.body.z - made[0].body.z), CAR_Z_MIN + 0.4, CAR_Z_MAX - 0.4);
      a.doorX = doorZAim; // reuse field: Z aim through the doorway
    }
    return made.length;
  }
  return 0;
}

/** Counterflow: boarders stream in from the platform while the doors are open. */
export function tickBoarding(cs: CrowdState, dt: number, level: LevelDef, openBays: readonly number[], time: number, doorOpen: number): void {
  const C = TUNING.crowd;
  if (doorOpen < 0.95 || cs.boardBudget <= 0) return;
  const t = time - C.boardDelay;
  if (t < 0) return;
  const ramp = Math.min(1, t / C.boardRamp);
  cs.spawnAcc += dt * (C.boardRateBase + level.pressure * C.boardRatePerPressure) * ramp;
  let guard = 0;
  while (cs.spawnAcc >= 1 && cs.boardBudget > 0 && guard++ < 4) {
    if (cs.world.bodies.length >= TUNING.physics.maxBodies - 1) {
      cs.spawnAcc = Math.min(cs.spawnAcc, 1);
      return;
    }
    const made = spawnBoarderUnit(cs, level, openBays);
    if (made === 0) return; // platform jammed — try next step
    cs.spawnAcc -= 1;
    cs.boardBudget = Math.max(0, cs.boardBudget - made);
  }
}

export function activeBoardersNearDoor(cs: CrowdState, wallX: number, openBays: readonly number[]): number {
  let n = 0;
  for (const a of cs.agents) {
    if (a.mode !== 'boarder') continue;
    if (a.body.x > wallX + 2.2) continue;
    const bay = nearestDoorBay(a.body.z, openBays);
    if (Math.abs(a.body.z - bay) < 2.2) n++;
  }
  return n;
}
