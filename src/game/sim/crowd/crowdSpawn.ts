import { PASSENGER_DEFS, type PassengerKind } from '../../PassengerTypes';
import { crowdCount, type LevelDef } from '../../levels';
import { TUNING } from '../tuning';
import type { CrowdState } from './state';
import { pickKind } from './util';
import { canFit, clearAround, makeAgent, removeAgent, spawnGroup } from './agents';
import {
  benchPairs,
  doorSideHomes,
  glassFits,
  groupCoversGap,
  hazardPlace,
  packCorridor,
  plantGlass,
  randomCarSpot,
  shapedCar,
  shortHomes,
  trySeatFamily,
} from './crowdPathing';
import { spawnBosses } from './bosses';
import { spawnBoarderUnit } from './doorFlow';

/**
 * Specials that can lean on the door glass without parking a noise ring or a
 * stench cloud on the opening. Loudmouths and stench stay on the short way.
 */
const GLASS_KINDS = new Set<PassengerKind>(['squat', 'angry', 'brat', 'luggage', 'couple', 'family']);

export function spawnInitial(cs: CrowdState, level: LevelDef, openBays: readonly number[], avoidX: number, avoidZ: number): void {
  const n = crowdCount(level.density);
  const shaped = shapedCar(level);
  let people = 0;
  let guard = 0;
  const rNormal = PASSENGER_DEFS.normal.radius;
  const takeHazard = (kind: 'loud' | 'stench'): [number, number] | null => {
    const reach = kind === 'loud' ? TUNING.types.loud.radius : TUNING.types.stench.auraRadius;
    const bodyR = PASSENGER_DEFS[kind].radius;
    for (const home of shortHomes(openBays, avoidZ, kind, shaped)) {
      const spot = hazardPlace(cs, home.x, home.z, avoidX, avoidZ, openBays, reach, bodyR);
      if (spot) return spot;
    }
    return null;
  };
  const queued: PassengerKind[] = [];
  let planned = 0;
  while (people + planned < n && guard++ < n * 4) {
    let kind = pickKind(level.mix, cs.rng);
    // 黎生 (rusher) always waits at the front of the platform door to charge IN, never starts inside as a rider.
    if (kind === 'rusher') kind = 'normal';
    queued.push(kind);
    planned += kind === 'family' ? 3 : kind === 'couple' ? 2 : 1;
  }
  if (shaped) {
    const pairs = benchPairs();
    const used = new Set<number>();
    for (let p = 0; p < pairs.length; p++) {
      const idx = queued.indexOf('family');
      if (idx < 0) break;
      const pair = pairs[p];
      if (!pair) continue;
      const made = trySeatFamily(cs, pair, openBays, avoidZ);
      if (!made) continue;
      queued.splice(idx, 1);
      people += made.length;
      used.add(p);
    }
    for (let p = 0; p < pairs.length; p++) {
      if (used.has(p)) continue;
      const pair = pairs[p];
      if (!pair) continue;
      for (const z of [pair.z0, pair.z1]) {
        if (people >= n) break;
        const ni = queued.indexOf('normal');
        if (ni < 0 || !canFit(cs, pair.x, z, rNormal)) continue;
        queued.splice(ni, 1);
        const a = makeAgent(cs, 'normal', pair.x, z, 'rider');
        a.posted = true;
        a.seated = true;
        a.seatYaw = pair.yaw;
        people++;
      }
    }
  }
  const placeRider = (kind: PassengerKind, x: number, z: number, spread: number, posted = false) => {
    const made = spawnGroup(cs, kind, x, z, 'rider', spread);
    if (posted) for (const a of made) a.posted = true;
    people += made.length;
  };
  const glass: PassengerKind[] = [];
  const later: PassengerKind[] = [];
  for (const kind of queued) {
    if (shaped && GLASS_KINDS.has(kind)) glass.push(kind);
    else later.push(kind);
  }
  if (shaped) {
    // Specials lean on the door glass, upward flank first. Empty sides stay
    // ordinary commuters so every door still has someone on both sides.
    for (const home of doorSideHomes(openBays)) {
      if (people >= n) break;
      const idx = glass.findIndex((kind) => glassFits(cs, kind, home));
      if (idx >= 0) {
        const [kind] = glass.splice(idx, 1);
        if (kind) {
          const made = plantGlass(cs, kind, home);
          if (made > 0) {
            people += made;
            continue;
          }
          glass.unshift(kind);
        }
      }
      const nIdx = later.indexOf('normal');
      if (nIdx >= 0) later.splice(nIdx, 1);
      if (people >= n || !canFit(cs, home.x, home.z, rNormal)) continue;
      const a = makeAgent(cs, 'normal', home.x, home.z, 'rider');
      a.posted = true;
      a.seatYaw = home.yaw;
      people++;
    }
    later.push(...glass);
  }
  if (level.packedCorridor) {
    packCorridor(cs, openBays, n, () => people, (d) => { people += d; }, later, rNormal);
  }
  const rest: PassengerKind[] = [];
  // Hazards first, while the walked-path spots are still empty.
  for (const kind of later) {
    if (people >= n) break;
    // Loudmouths always take a walked-path spot or they are not spawned — a random
    // one lands in the pocket the player skips. Stench does the same once the car is shaped;
    // before L20 it still mixes in at random so the early intro is unchanged.
    const anchored = kind === 'loud' || (kind === 'stench' && shaped);
    if (!anchored) {
      rest.push(kind);
      continue;
    }
    const spot = takeHazard(kind);
    if (!spot) continue;
    placeRider(kind, spot[0], spot[1], 0.08, true);
  }
  for (const kind of rest) {
    if (people >= n) break;
    for (let t = 0; t < 6; t++) {
      const [x, z] = randomCarSpot(cs, openBays);
      if (Math.hypot(x - avoidX, z - avoidZ) < 0.75) continue;
      // Leave the middle of each open door as a squeeze. Glass riders already own the sides.
      const inGap = shaped && openBays.some((bay) => Math.hypot(x + 1.52, z - bay) < 0.85);
      if (inGap) continue;
      const made = spawnGroup(cs, kind, x, z, 'rider', 0.45);
      if (made.length === 0) continue;
      // A lead can clear the gap while a child or suitcase does not.
      if (shaped && groupCoversGap(made, openBays)) {
        for (const a of made) removeAgent(cs, a);
        continue;
      }
      people += made.length;
      break;
    }
  }
  // Intro car: at least two loudmouths on the way to the door, not tucked in the bottom pocket.
  if (level.introKind === 'loud') {
    const homes = shortHomes(openBays, avoidZ, 'loud', shaped);
    for (const home of homes) {
      const have = cs.agents.filter((a) => a.kind === 'loud').length;
      if (have >= 2) break;
      const taken = cs.agents.some((a) => a.kind === 'loud' && Math.hypot(a.body.x - home.x, a.body.z - home.z) < 0.55);
      if (taken) continue;
      const postedThere = cs.agents.some((a) => a.posted && Math.hypot(a.body.x - home.x, a.body.z - home.z) < 0.5);
      if (postedThere) continue;
      clearAround(cs, home.x, home.z, 0.4);
      const spot = hazardPlace(cs, home.x, home.z, avoidX, avoidZ, openBays, TUNING.types.loud.radius, PASSENGER_DEFS.loud.radius);
      if (!spot) continue;
      const a = makeAgent(cs, 'loud', spot[0], spot[1], 'rider', false);
      a.posted = true;
    }
  }
  if (level.boss?.length) spawnBosses(cs, level.boss, openBays, level.boss.length > 1);
  // 黎生 (Mr. Lai): stands dead-center right outside the open door, ready to sprint in the instant doors crack open.
  const rusherWeight = level.mix.rusher ?? 0;
  const rusherCount = level.introKind === 'rusher' ? Math.max(2, Math.min(openBays.length, 3)) : rusherWeight > 0 ? Math.min(openBays.length, rusherWeight >= 4 ? 2 : 1) : 0;
  const wallX = -TUNING.car.halfWidth;
  for (let ri = 0; ri < rusherCount; ri++) {
    const bay = openBays[ri % openBays.length] ?? 0;
    const rx = wallX - 0.48 - ri * 0.14;
    const rz = bay + (cs.rng() - 0.5) * 0.28;
    const made = spawnGroup(cs, 'rusher', rx, rz, 'boarder', 0.25);
    for (const a of made) {
      a.goalX = 0.65 + cs.rng() * 0.85;
      a.goalZ = bay + (cs.rng() - 0.5) * 1.1;
      a.doorX = bay;
    }
  }
  // Boarders waiting on the platform beyond the left wall.
  const C = TUNING.crowd;
  cs.boardBudget = Math.round(C.boardBudgetBase + level.pressure * C.boardBudgetPerPressure);
  const queue = Math.min(cs.boardBudget, Math.round(C.boardQueueBase + level.pressure * C.boardQueuePerPressure));
  let q = 0;
  guard = 0;
  while (q < queue && guard++ < queue * 5) {
    const made = spawnBoarderUnit(cs, level, openBays);
    if (made === 0) break;
    q += made;
  }
  cs.boardBudget = Math.max(0, cs.boardBudget - q);
}
