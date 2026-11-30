import { PASSENGER_DEFS, type PassengerKind } from '../../PassengerTypes';
import type { LevelDef } from '../../levels';
import { CAR_Z_MAX, CAR_Z_MIN, TUNING, doorWallX, nearestDoorBay } from '../tuning';
import type { Agent } from './types';
import type { CrowdState } from './state';
import { attachCase, canFit, makeAgent } from './agents';
import { clamp } from './util';
import { pickStroll } from './specialPassengers';

/** From L20 the car is no longer an empty diagonal: seats, door glass, and the short way are taken. */
export function shapedCar(level: LevelDef): boolean {
  return level.id >= 20 && level.id < 100;
}

/**
 * Both sides of every door, inside the vestibule, backs toward the glass
 * beside the bench. The middle of the opening stays a sideways squeeze.
 * Open doors first, and within a door the upward flank (−Z, the way the
 * player walks up the car) before the bottom flank. Shut doors follow the
 * same way: the far end before the near door the player can skip.
 */
export function doorSideHomes(openBays: readonly number[]): { x: number; z: number; yaw: number }[] {
  const x = -1.52;
  const yaw = Math.PI / 2;
  const open = new Set(openBays);
  const bays = [...TUNING.car.doorBays].sort((a, b) => {
    const ao = open.has(a) ? 0 : 1;
    const bo = open.has(b) ? 0 : 1;
    if (ao !== bo) return ao - bo;
    return a - b;
  });
  const out: { x: number; z: number; yaw: number }[] = [];
  for (const bay of bays) {
    out.push({ x, z: bay - 0.5, yaw }, { x, z: bay + 0.5, yaw });
  }
  return out;
}

/** Nearest door bay to a glass spot (the opening whose middle must stay clear). */
export function bayOf(z: number): number {
  let bay: number = TUNING.car.doorBays[0];
  let best = Infinity;
  for (const z0 of TUNING.car.doorBays) {
    const d = Math.abs(z - z0);
    if (d < best) {
      best = d;
      bay = z0;
    }
  }
  return bay;
}

/** True if this circle covers the middle of a door opening. */
export function coversGap(x: number, z: number, r: number, bay: number): boolean {
  return Math.hypot(x + 1.52, z - bay) < r + 0.18;
}

/** A spawned group (or its suitcase) is standing in an open doorway. */
export function groupCoversGap(made: readonly Agent[], openBays: readonly number[]): boolean {
  for (const a of made) {
    const bodies = a.caseBody ? [a.body, a.caseBody] : [a.body];
    for (const b of bodies) {
      for (const bay of openBays) {
        if (Math.hypot(b.x + 1.52, b.z - bay) < b.r + 0.12) return true;
      }
    }
  }
  return false;
}

/**
 * Suitcase in the aisle, not across the opening. The link rest is shorter
 * than the two radii, so a case at rest distance overlaps its owner and the
 * spawn fallback steps +Z — straight into the door when the owner is on the
 * lower side of the glass.
 */
export function aisleCase(cs: CrowdState, homeX: number, homeZ: number): { x: number; z: number } | null {
  const r = PASSENGER_DEFS.luggage.radius;
  const L = TUNING.types.luggage;
  const x = homeX + r + L.caseRadius + 0.02;
  const z = homeZ;
  if (!canFit(cs, x, z, L.caseRadius) || coversGap(x, z, L.caseRadius, bayOf(z))) return null;
  return { x, z };
}

/** Parent against the glass, both kids in the aisle. The wall side has no room for a child. */
export function familyRow(cs: CrowdState, home: { x: number; z: number }): { x: number; z: number; kid: boolean }[] | null {
  const bay = bayOf(home.z);
  // +Z side only: a child stepping toward −Z would stand in the opening.
  if (!(home.z > bay)) return null;
  const r = PASSENGER_DEFS.family.radius;
  const kidR = r * 0.78;
  const x1 = home.x + r + kidR + 0.04;
  const x2 = x1 + kidR * 2 + 0.04;
  const spots = [
    { x: home.x, z: home.z, kid: false },
    { x: x1, z: home.z, kid: true },
    { x: x2, z: home.z, kid: true },
  ];
  for (const s of spots) {
    const rr = s.kid ? kidR : r;
    if (!canFit(cs, s.x, s.z, rr) || coversGap(s.x, s.z, rr, bay)) return null;
  }
  return spots;
}

/** True if this special can take the spot without standing in the door gap. */
export function glassFits(cs: CrowdState, kind: PassengerKind, home: { x: number; z: number }): boolean {
  const bay = bayOf(home.z);
  if (kind === 'family') return familyRow(cs, home) !== null;
  if (kind === 'couple') {
    const r = PASSENGER_DEFS.couple.radius;
    const x2 = home.x + TUNING.types.couple.rest;
    return canFit(cs, home.x, home.z, r) && canFit(cs, x2, home.z, r) && !coversGap(home.x, home.z, r, bay) && !coversGap(x2, home.z, r, bay);
  }
  if (kind === 'luggage') {
    const r = PASSENGER_DEFS.luggage.radius;
    return canFit(cs, home.x, home.z, r) && !coversGap(home.x, home.z, r, bay) && aisleCase(cs, home.x, home.z) !== null;
  }
  const r = PASSENGER_DEFS[kind].radius;
  return canFit(cs, home.x, home.z, r) && !coversGap(home.x, home.z, r, bay);
}

/** Plant one special against the glass. Caller has already checked glassFits. */
export function plantGlass(cs: CrowdState, kind: PassengerKind, home: { x: number; z: number; yaw: number }): number {
  const stamp = (a: Agent) => {
    a.posted = true;
    a.seatYaw = home.yaw;
  };
  if (kind === 'luggage') {
    const spot = aisleCase(cs, home.x, home.z);
    if (!spot) return 0;
    const owner = makeAgent(cs, 'luggage', home.x, home.z, 'rider');
    attachCase(cs, owner, spot.x, spot.z);
    stamp(owner);
    return 1;
  }
  if (kind === 'family') {
    const spots = familyRow(cs, home);
    if (!spots) return 0;
    const cid = ++cs.clusterSeq;
    for (const s of spots) {
      const a = makeAgent(cs, 'family', s.x, s.z, 'rider', s.kid);
      a.clusterId = cid;
      stamp(a);
    }
    return spots.length;
  }
  if (kind === 'couple') {
    const r = PASSENGER_DEFS.couple.radius;
    const x2 = home.x + TUNING.types.couple.rest;
    const a = makeAgent(cs, 'couple', home.x, home.z, 'rider');
    const b = makeAgent(cs, 'couple', x2, home.z, 'rider');
    a.partner = b;
    b.partner = a;
    stamp(a);
    stamp(b);
    return 2;
  }
  const a = makeAgent(cs, kind, home.x, home.z, 'rider');
  stamp(a);
  // Posted after makeAgent, so the first stroll was a free one. Keep him on the glass.
  if (a.kind === 'squat') pickStroll(a);
  return 1;
}

/**
 * Two seats per bench side. Collision sits just in front of the cushion
 * (a body inside the bench box does not fit). Door-wall benches first.
 */
export function benchPairs(): { x: number; yaw: number; z0: number; z1: number }[] {
  const dh = TUNING.car.doorHalf;
  const bays = [...TUNING.car.doorBays].sort((a, b) => a - b);
  const out: { x: number; yaw: number; z0: number; z1: number }[] = [];
  for (const side of [-1, 1] as const) {
    for (let i = 0; i < bays.length - 1; i++) {
      const cz = (bays[i] + dh + bays[i + 1] - dh) / 2;
      out.push({
        x: side * 0.98,
        yaw: side < 0 ? Math.PI / 2 : -Math.PI / 2,
        z0: cz - 0.34,
        z1: cz + 0.34,
      });
    }
  }
  return out;
}

/** A standing spot must not steal a loudmouth or stench home. */
export function clearOfHazards(x: number, z: number, r: number, openBays: readonly number[], fromZ: number): boolean {
  for (const kind of ['loud', 'stench'] as const) {
    const hr = PASSENGER_DEFS[kind].radius;
    for (const h of shortHomes(openBays, fromZ, kind, true)) {
      if (Math.hypot(x - h.x, z - h.z) < r + hr + 0.08) return false;
    }
  }
  return true;
}

/**
 * Two children on the bench, parent standing in the aisle in front of them.
 * Most of the family sits; the one without a seat blocks that lane.
 */
export function trySeatFamily(cs: CrowdState, 
  pair: { x: number; yaw: number; z0: number; z1: number },
  openBays: readonly number[],
  avoidZ: number,
): Agent[] | null {
  const r = PASSENGER_DEFS.family.radius;
  const kidR = r * 0.78;
  if (!canFit(cs, pair.x, pair.z0, kidR) || !canFit(cs, pair.x, pair.z1, kidR)) return null;
  const into = pair.yaw > 0 ? 1 : -1;
  // Tuck the parent against both children. A side-by-side gap leaves them
  // standing in the middle of the aisle instead of just in front of the seat.
  const standZ = (pair.z0 + pair.z1) / 2;
  const dz = Math.abs(pair.z1 - standZ);
  const need = kidR + r + 0.02;
  const dx = Math.sqrt(Math.max(need * need - dz * dz, 0.04 * 0.04));
  const standX = pair.x + into * dx;
  if (!canFit(cs, standX, standZ, r)) return null;
  if (!clearOfHazards(standX, standZ, r, openBays, avoidZ)) return null;
  for (const bay of openBays) {
    if (coversGap(standX, standZ, r, bay)) return null;
  }
  const cid = ++cs.clusterSeq;
  const made: Agent[] = [];
  const sit = (x: number, z: number) => {
    const a = makeAgent(cs, 'family', x, z, 'rider', true);
    a.clusterId = cid;
    a.posted = true;
    a.seated = true;
    a.seatYaw = pair.yaw;
    made.push(a);
  };
  sit(pair.x, pair.z0);
  sit(pair.x, pair.z1);
  const parent = makeAgent(cs, 'family', standX, standZ, 'rider', false);
  parent.clusterId = cid;
  parent.posted = true;
  // Face the bench, toward the children.
  parent.seatYaw = -pair.yaw;
  made.push(parent);
  return made;
}

/**
 * Loudmouth / stench spots on the walks to an open door, starting on the
 * upward side (−Z). A player who walks up the car meets them; they are not
 * piled in the bottom-door pocket that walk skips. The ring or cloud still
 * has to miss the spawn and every open mouth.
 */
export function shortHomes(openBays: readonly number[], fromZ: number, kind: 'loud' | 'stench', shaped: boolean): { x: number; z: number }[] {
  const near = nearestDoorBay(fromZ, openBays);
  const other = openBays.find((z) => Math.abs(z - near) > 0.5);
  const longWay = other !== undefined;
  // The door further up the car (lower Z). One open door: that door itself.
  const up = longWay ? Math.min(near, other) : near;
  const midZ = longWay ? (near + other) / 2 : near;
  if (!shaped) {
    if (kind === 'stench') return [];
    if (longWay) {
      return [
        { x: 0.05, z: up - 1.1 },
        { x: -0.15, z: midZ },
        { x: 0.4, z: up - 0.45 },
        { x: 0.1, z: midZ - 0.7 },
      ];
    }
    return [
      { x: 0.0, z: near - 1.55 },
      { x: 0.45, z: near - 0.6 },
      { x: 0.7, z: near + 0.4 },
      { x: -0.15, z: near - 0.95 },
    ];
  }
  if (longWay) {
    // Between the two exits and past the further one. Not a screen on the near door only.
    return kind === 'loud'
      ? [
          { x: 0.05, z: up - 1.15 },
          { x: -0.1, z: midZ },
          { x: 0.2, z: up - 0.5 },
        ]
      : [
          { x: 0.15, z: up - 1.75 },
          { x: 0.25, z: midZ - 0.6 },
        ];
  }
  // One door: the first spots are up the car from the exit. One stays on the
  // direct line so that walk is not empty either. Seat aisles stay with the sitters.
  return kind === 'loud'
    ? [
        { x: 0.05, z: near - 1.55 },
        { x: -0.25, z: near - 0.55 },
        { x: 0.1, z: near + 0.95 },
      ]
    : [
        { x: 0.45, z: near - 2.05 },
        { x: 0.5, z: near + 0.4 },
      ];
}

/** A spot on a hazard home. Slides away from the player, never onto the spawn or an open mouth. */
export function hazardPlace(cs: CrowdState, 
  homeX: number,
  homeZ: number,
  avoidX: number,
  avoidZ: number,
  openBays: readonly number[],
  reach: number,
  bodyR: number,
): [number, number] | null {
  const wall = doorWallX();
  const hw = TUNING.car.halfWidth;
  const away = Math.sign(homeZ - avoidZ) || -1;
  for (let i = 0; i < 3; i++) {
    const x = clamp(homeX, -hw + 0.45, hw - 0.5);
    const z = clamp(homeZ + away * 0.12 * i, CAR_Z_MIN + 0.55, CAR_Z_MAX - 0.55);
    if (Math.hypot(x - avoidX, z - avoidZ) < reach + 0.08) continue;
    let blocked = false;
    for (const bay of openBays) {
      if (Math.hypot(x - (wall + 0.35), z - bay) < reach + 0.05) blocked = true;
    }
    if (blocked) continue;
    if (canFit(cs, x, z, bodyR)) return [x, z];
  }
  return null;
}

export function randomCarSpot(cs: CrowdState, openBays: readonly number[]): [number, number] {
  const c = TUNING.car;
  // Bias riders toward the door (left) wall — the crush the player must cross.
  const bay = openBays[Math.floor(cs.rng() * openBays.length)] ?? 0;
  const z = bay + (cs.rng() - 0.5) * 2.2;
  const towardDoor = Math.pow(cs.rng(), 0.7);
  const x = -c.halfWidth + 0.55 + towardDoor * (c.halfWidth * 1.55);
  return [clamp(x, -c.halfWidth + 0.35, c.halfWidth - 0.35), clamp(z, CAR_Z_MIN + 0.4, CAR_Z_MAX - 0.4)];
}

/**
 * P7: dense immobile vestibule / door-corridor soft-block.
 * Extra posted normals beside open bays; aisle (seat gap) stays relatively sparse.
 * Does not cover the door gap itself — green exit markers stay valid.
 */
export function packCorridor(cs: CrowdState, 
  openBays: readonly number[],
  cap: number,
  peopleOf: () => number,
  addPeople: (n: number) => void,
  later: PassengerKind[],
  rNormal: number,
): void {
  const wall = -1.52;
  const extras: { x: number; z: number; yaw: number }[] = [];
  for (const bay of openBays) {
    // Deeper vestibule stacks (still clear of gap centre).
    for (const dz of [-0.72, -0.28, 0.28, 0.72]) {
      extras.push({ x: wall + 0.22, z: bay + dz, yaw: Math.PI / 2 });
    }
    // Soft wall one step into the car (corridor choke), not the aisle centre.
    for (const dz of [-0.55, 0.55]) {
      extras.push({ x: wall + 0.55, z: bay + dz, yaw: Math.PI / 2 });
    }
  }
  for (const home of extras) {
    if (peopleOf() >= cap + 6) break; // allow slight overfill for density feel
    if (!canFit(cs, home.x, home.z, rNormal)) continue;
    if (coversGap(home.x, home.z, rNormal, bayOf(home.z))) continue;
    const nIdx = later.indexOf('normal');
    if (nIdx >= 0) later.splice(nIdx, 1);
    const a = makeAgent(cs, 'normal', home.x, home.z, 'rider');
    a.posted = true;
    a.seatYaw = home.yaw;
    // Heavier plant: stay put even under soft bumps.
    a.body.mass = Math.max(a.body.mass, 2.4);
    addPeople(1);
  }
}
