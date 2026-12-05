import { PASS_KID, PASS_LUGGAGE, PASS_SQUAT, createBody, setMass, type Body } from '../Physics';
import { PASSENGER_DEFS, type PassengerKind } from '../../PassengerTypes';
import { TUNING } from '../tuning';
import type { Agent, AgentMode } from './types';
import type { CrowdState } from './state';
import { nextAgentId, nextGroupId } from './ids';
import { pickStroll } from './specialPassengers';

export function canFit(cs: CrowdState, x: number, z: number, r: number): boolean {
  return !cs.world.overlapsStatic(x, z, r) && !cs.world.overlapsBody(x, z, r, 0.01);
}

export function findSpot(cs: CrowdState, x: number, z: number, r: number, spread = 0.5, tries = 14): [number, number] | null {
  if (canFit(cs, x, z, r)) return [x, z];
  for (let i = 0; i < tries; i++) {
    const s = spread * (0.3 + (i / tries) * 0.9);
    const nx = x + (cs.rng() - 0.5) * 2 * s;
    const nz = z + (cs.rng() - 0.5) * 2 * s;
    if (canFit(cs, nx, nz, r)) return [nx, nz];
  }
  return null;
}

export function makeAgent(cs: CrowdState, kind: PassengerKind, x: number, z: number, mode: AgentMode, kid = false): Agent {
  const def = PASSENGER_DEFS[kind];
  const fam = TUNING.types.family;
  // A squatter starts standing. The king overwrites this with the crouch scale.
  const scale = (kind === 'squat' ? 1 : (def.scale ?? 1)) * (kid ? fam.kidScale : 1);
  const mass = kid ? fam.kidMass : def.mass;
  const body = createBody({
    x,
    z,
    r: def.radius * (kid ? 0.78 : 1),
    mass,
    damping: def.damping,
    restitution: def.restitution,
    maxSpeed: 6,
  });
  cs.world.add(body);
  const a: Agent = {
    id: nextAgentId(),
    kind,
    body,
    mode,
    homeX: x,
    homeZ: z,
    goalX: x,
    goalZ: z,
    doorX: 0,
    displacedT: 0,
    stuckT: 0,
    age: 0,
    partner: null,
    clusterId: 0,
    isKid: kid,
    posted: false,
    seated: false,
    seatYaw: null,
    caseBody: null,
    phase: cs.rng() * 10,
    zig: cs.rng() * Math.PI * 2,
    dartT: cs.rng() * 2,
    shoveCd: (def.shoveInterval ?? 3) * (0.5 + cs.rng()),
    windup: -1,
    bumpAcc: 0,
    scale,
    splitUntil: -1,
    dazedUntil: -1,
    chillUntil: -1,
    freezeUntil: -1,
    baseR: 0,
    freezeGhostUntil: -1,
    auraOffUntil: -1,
    callOffUntil: -1,
    chillWindupUntil: -1,
    coldUntil: -1,
    heavyUntil: -1,
    slowUntil: -1,
    slowMul: 1,
    fleeUntil: -1,
    fleeX: 0,
    fleeZ: 0,
    lureUntil: -1,
    lureX: 0,
    lureZ: 0,
    huddleUntil: -1,
    boss: null,
    originX: x,
    originZ: z,
    planted: false,
    plantArm: 0,
    strollX: x,
    strollZ: z,
    rusherChargeUntil: -1,
    rusherHitCd: 0,
  };
  // Hurdle hops the suitcase only; the owner still blocks (keeps L100 luggage walls honest).
  // Leap still clears a squatter while he is walking — the tag stays on.
  if (kind === 'squat') {
    body.passTag = PASS_SQUAT;
    // Boss spawn overwrites mass after this. Damping stays on the def until
    // syncSquat, so the king's footing is unchanged.
    setMass(body, TUNING.types.squat.walkMass);
    pickStroll(a);
  }
  else if (kid) body.passTag = PASS_KID;
  cs.agents.push(a);
  cs.byBody.set(body.id, a);
  return a;
}

/** Spawn one "unit" of a kind (families = 3, couples = 2, luggage = owner + case). */
export function spawnGroup(cs: CrowdState, kind: PassengerKind, x: number, z: number, mode: AgentMode, spread = 0.5): Agent[] {
  const def = PASSENGER_DEFS[kind];
  const max = TUNING.physics.maxBodies;
  const out: Agent[] = [];
  const place = (k: PassengerKind, px: number, pz: number, r: number, kid = false): Agent | null => {
    if (cs.world.bodies.length >= max) return null;
    const spot = findSpot(cs, px, pz, r, spread);
    if (!spot) return null;
    const a = makeAgent(cs, k, spot[0], spot[1], mode, kid);
    out.push(a);
    return a;
  };
  if (kind === 'family') {
    const cid = ++cs.clusterSeq;
    const lead = place('family', x, z, def.radius);
    if (!lead) return out;
    lead.clusterId = cid;
    for (let k = 0; k < 2; k++) {
      const kid = place('family', lead.body.x + (k ? 0.36 : -0.36), lead.body.z + 0.22, def.radius * 0.78, true);
      if (kid) kid.clusterId = cid;
    }
  } else if (kind === 'couple') {
    if (cs.world.bodies.length + 2 > max) return out;
    const a = place('couple', x - 0.24, z, def.radius);
    if (!a) return out;
    const b = place('couple', a.body.x + 0.48, a.body.z, def.radius);
    if (b) {
      a.partner = b;
      b.partner = a;
    }
  } else if (kind === 'luggage') {
    if (cs.world.bodies.length + 2 > max) return out;
    const owner = place('luggage', x, z, def.radius);
    if (!owner) return out;
    const L = TUNING.types.luggage;
    const side = cs.rng() < 0.5 ? -1 : 1;
    let cx = owner.body.x + side * L.rest;
    let cz = owner.body.z;
    if (!canFit(cs, cx, cz, L.caseRadius)) {
      cx = owner.body.x - side * L.rest;
      if (!canFit(cs, cx, cz, L.caseRadius)) {
        cx = owner.body.x;
        cz = owner.body.z + L.rest;
      }
    }
    const g = nextGroupId() + 10000;
    const cb = createBody({
      x: cx,
      z: cz,
      r: L.caseRadius,
      mass: L.caseMass,
      damping: L.caseDamping,
      restitution: 0.02,
      maxSpeed: 5,
      group: g,
    });
    cb.passTag = PASS_LUGGAGE;
    owner.body.group = g;
    cs.world.add(cb);
    owner.caseBody = cb;
  } else {
    place(kind, x, z, def.radius);
  }
  return out;
}

export function attachCase(cs: CrowdState, owner: Agent, cx: number, cz: number): void {
  const L = TUNING.types.luggage;
  const g = nextGroupId() + 10000;
  const cb = createBody({
    x: cx,
    z: cz,
    r: L.caseRadius,
    mass: L.caseMass,
    damping: L.caseDamping,
    restitution: 0.02,
    maxSpeed: 5,
    group: g,
  });
  cb.passTag = PASS_LUGGAGE;
  owner.body.group = g;
  cs.world.add(cb);
  owner.caseBody = cb;
}


/** Remove one passenger (and its suitcase / hand-hold) — used to clear room for a boss. */
export function removeAgent(cs: CrowdState, a: Agent): void {
  cs.world.remove(a.body);
  if (a.caseBody) cs.world.remove(a.caseBody);
  if (a.partner) a.partner.partner = null;
  cs.byBody.delete(a.body.id);
  const i = cs.agents.indexOf(a);
  if (i >= 0) cs.agents.splice(i, 1);
}

export function clearAround(cs: CrowdState, x: number, z: number, r: number): void {
  for (const a of [...cs.agents]) {
    if (a.boss) continue;
    const near = (b: Body) => Math.hypot(b.x - x, b.z - z) < r + b.r;
    if (near(a.body) || (a.caseBody && near(a.caseBody))) {
      const p = a.partner;
      removeAgent(cs, a);
      if (p && !p.boss) removeAgent(cs, p);
    }
  }
}
