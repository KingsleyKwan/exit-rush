import { PASS_LUGGAGE, applyImpulse, createBody, setMass } from '../Physics';
import { PASSENGER_DEFS } from '../../PassengerTypes';
import type { BossKind } from '../../bosses';
import { CAR_Z_MAX, CAR_Z_MIN, TUNING, doorWallX, nearestDoorBay } from '../tuning';
import type { Agent, BossState, CrowdCtx } from './types';
import type { CrowdState } from './state';
import { nextGroupId } from './ids';
import { clamp } from './util';
import { clearAround, findSpot, makeAgent } from './agents';

/**
 * Bosses stand between the player's start (+X, +Z) and the exit bay. Single-boss levels
 * use a per-type spot; the L100 finale packs all eight along the route at a smaller size.
 */
export function spawnBosses(cs: CrowdState, kinds: readonly BossKind[], openBays: readonly number[], finale: boolean): void {
  const B = TUNING.boss;
  const wall = doorWallX();
  const bay = nearestDoorBay(3.05, openBays);
  const size = finale ? B.scaleFinale : B.scale;
  // Single bosses plant themselves in the door vestibule: push him aside, slip past, or counter.
  const single: Record<BossKind, [number, number]> = {
    luggage: [0.75, 0.8],
    stench: [0.66, 0],
    squat: [0.6, 0.2],
    family: [0.68, 0],
    brat: [0.7, 0],
    couple: [0.72, 0],
    angry: [0.66, 0],
    loud: [0.68, 0],
  };
  // Finale: a gauntlet of kings along the route (door mouth kept passable — the jam is the kings).
  const fin: Record<BossKind, [number, number]> = {
    squat: [0.95, -0.55],
    couple: [1.3, 0.45],
    luggage: [2.05, 1.5],
    angry: [1.55, 2.4],
    stench: [2.9, 1.2],
    family: [0.8, 2.35],
    brat: [2.4, -0.7],
    loud: [3.25, -1.9],
  };
  for (const kind of kinds) {
    const [ox, oz] = (finale ? fin : single)[kind];
    const x = wall + ox;
    const z = clamp(bay + oz, CAR_Z_MIN + 0.5, CAR_Z_MAX - 0.5);
    spawnBoss(cs, kind, x, z, size);
  }
}

export function makeBossBody(cs: CrowdState, kind: BossKind, x: number, z: number, size: number, state: BossState): Agent {
  const B = TUNING.boss;
  const k = size / B.scale;
  const def = PASSENGER_DEFS[kind];
  // Floor the base size so the tiny brat still makes a king-sized obstacle.
  const r = Math.max(0.24, def.radius) * (1 + (B.radiusMul - 1) * k);
  clearAround(cs, x, z, r + 0.08);
  const a = makeAgent(cs, kind, x, z, 'rider', false);
  a.body.r = r;
  setMass(a.body, Math.max(1.3, def.mass) * (1 + (B.massMul - 1) * k));
  a.scale = (def.scale ?? 1) * size;
  a.boss = state;
  // The king is already down. Do not copy the walking mass onto him.
  if (kind === 'squat') a.planted = true;
  a.dazedUntil = -1;
  a.shoveCd = 1.2;
  return a;
}

/** Spawn one boss (public for scripted tests). */
export function spawnBoss(cs: CrowdState, kind: BossKind, x: number, z: number, size: number = TUNING.boss.scale): void {
  const B = TUNING.boss;
  const st: BossState = { kind, stub: 1, yieldUntil: -1, size, cd: 1.2, hitCd: 0, lastPushT: -9, linkT: -9, rest: 0, clusterId: 0, taught: false };
  if (kind === 'couple') {
    // Hand in hand across the approach to the door (Z span), both crowned.
    st.rest = B.couple.rest * (size / B.scale);
    const a = makeBossBody(cs, 'couple', x, z - st.rest / 2, size, st);
    const b = makeBossBody(cs, 'couple', x, z + st.rest / 2, size, st);
    a.partner = b;
    b.partner = a;
    return;
  }
  const a = makeBossBody(cs, kind, x, z, size, st);
  if (kind === 'luggage') {
    const L = TUNING.types.luggage;
    const BL = B.luggage;
    const k = size / B.scale;
    st.rest = BL.rest * k;
    const cr = L.caseRadius * (1 + (BL.caseRadiusMul - 1) * k);
    // Giant case parked on the player's side of him.
    // Giant case parked in the doorway itself (owner stands just inside, beside the door).
    const cx = x - 0.28;
    const cz = z - st.rest;
    clearAround(cs, cx, cz, cr + 0.05);
    const g = nextGroupId() + 10000;
    const cb = createBody({ x: cx, z: cz, r: cr, mass: L.caseMass * (1 + (BL.caseMassMul - 1) * k), damping: L.caseDamping, restitution: 0.3, maxSpeed: 5, group: g });
    cb.passTag = PASS_LUGGAGE;
    a.body.group = g;
    cs.world.add(cb);
    a.caseBody = cb;
  } else if (kind === 'family') {
    st.clusterId = a.clusterId = ++cs.clusterSeq;
    for (let k = 0; k < 2; k++) spawnBossKid(cs, a);
  }
}

/** 大家長: one more kid joins the trail (toward the player — the trail is in your way). */
export function spawnBossKid(cs: CrowdState, lead: Agent, towardX = 1, towardZ = 1): boolean {
  const st = lead.boss!;
  if (cs.world.bodies.length >= TUNING.physics.maxBodies) return false;
  let n = 0;
  for (const o of cs.agents) if (o.isKid && o.clusterId === st.clusterId) n++;
  if (n >= TUNING.boss.family.maxKids) return false;
  const l = Math.hypot(towardX, towardZ) || 1;
  const off = lead.body.r + 0.3 + n * 0.12;
  const px = lead.body.x + (towardX / l) * off + (cs.rng() - 0.5) * 0.5;
  const pz = lead.body.z + (towardZ / l) * off + (cs.rng() - 0.5) * 0.5;
  const r = PASSENGER_DEFS.family.radius * 0.78;
  const spot = findSpot(cs, clamp(px, -TUNING.car.halfWidth + 0.3, TUNING.car.halfWidth - 0.3), clamp(pz, CAR_Z_MIN + 0.3, CAR_Z_MAX - 0.3), r, 0.5);
  if (!spot) return false;
  const kid = makeAgent(cs, 'family', spot[0], spot[1], 'rider', true);
  kid.clusterId = st.clusterId;
  kid.bumpAcc = 1;
  return true;
}

/** Boss agents (both couple halves included). */
export function bosses(cs: CrowdState): Agent[] {
  return cs.agents.filter((a) => a.boss);
}

/** Called when the player's shove lands on a boss: chips the stubbornness bar. */
export function hitBoss(cs: CrowdState, a: Agent, power: number): void {
  const s = a.boss;
  if (!s || s.yieldUntil > cs.now) return;
  s.stub = Math.max(0, s.stub - TUNING.boss.shoveDrain * power);
  s.lastPushT = cs.now;
}

export function updateBosses(cs: CrowdState, dt: number, ctx: CrowdCtx): void {
  const B = TUNING.boss;
  const pl = ctx.player;
  const groups = new Map<BossState, Agent[]>();
  for (const a of cs.agents) {
    if (!a.boss) continue;
    const g = groups.get(a.boss);
    if (g) g.push(a);
    else groups.set(a.boss, [a]);
  }
  for (const [s, list] of groups) {
    const yielding = s.yieldUntil > ctx.time;
    s.hitCd -= dt;
    // Leaning on him (body or his suitcase) while moving into him wears him down.
    let touching = ctx.time - s.linkT < 0.05;
    if (ctx.playerMoving > 0.2) {
      for (const a of list) {
        for (const b of a.caseBody ? [a.body, a.caseBody] : [a.body]) {
          const dx = b.x - pl.x;
          const dz = b.z - pl.z;
          const d = Math.hypot(dx, dz) || 1e-6;
          if (d < b.r + pl.r + 0.07 && (dx * ctx.playerDirX + dz * ctx.playerDirZ) / d > 0.15) touching = true;
        }
      }
    }
    if (touching && !s.taught) {
      s.taught = true;
      ctx.emit({ t: 'bossTouch', x: pl.x, z: pl.z });
    }
    if (!yielding) {
      if (touching) {
        s.stub -= B.contactDrain * (ctx.pushForce ?? 1) * ctx.playerMoving * (ctx.playerCharging ? B.chargeDrainMul : 1) * dt;
        s.lastPushT = ctx.time;
      } else if (ctx.time - s.lastPushT > 0.8) {
        s.stub = Math.min(1, s.stub + B.regen * dt);
      }
      if (s.stub <= 0) {
        // Yield: step aside, sideways off the player's line toward the door.
        s.stub = 0;
        s.yieldUntil = ctx.time + B.yieldTime;
        const dirX = ctx.playerDirX || -0.7;
        const dirZ = ctx.playerDirZ || -0.7;
        for (const a of list) {
          const lat = (a.body.x - pl.x) * -dirZ + (a.body.z - pl.z) * dirX;
          const sg = lat >= 0 ? 1 : -1;
          a.homeX = clamp(a.originX - dirZ * sg * B.stepAside, -TUNING.car.halfWidth + 0.45, TUNING.car.halfWidth - 0.45);
          a.homeZ = clamp(a.originZ + dirX * sg * B.stepAside, CAR_Z_MIN + 0.45, CAR_Z_MAX - 0.45);
          a.splitUntil = s.yieldUntil;
          a.windup = -1;
          a.bumpAcc = 1;
        }
        ctx.emit({ t: 'bossYield', x: list[0].body.x, z: list[0].body.z, agentId: list[0].id });
      }
    } else if (s.yieldUntil - ctx.time <= dt) {
      for (const a of list) {
        a.homeX = a.originX;
        a.homeZ = a.originZ;
      }
    }
    if (yielding) continue;
    const a = list[0];
    const b = a.body;
    const dx = pl.x - b.x;
    const dz = pl.z - b.z;
    const d = Math.hypot(dx, dz) || 1e-6;
    const passBossCase = (pl.passMask & PASS_LUGGAGE) !== 0 && ctx.passBossLuggage !== false;
    if (s.kind === 'luggage' && a.caseBody && s.hitCd <= 0 && !passBossCase) {
      // Giant suitcase: bouncy — walking into it springs you back.
      const c = a.caseBody;
      const cx = pl.x - c.x;
      const cz = pl.z - c.z;
      const cd = Math.hypot(cx, cz) || 1e-6;
      if (cd < c.r + pl.r + 0.05) {
        const j = B.luggage.bounce * (1 - ctx.angryResist * 0.5);
        // Springs you back into the car (away from the door), not around the case.
        let bx = cx / cd + 1.2;
        let bz = cz / cd;
        const bl = Math.hypot(bx, bz) || 1;
        bx /= bl;
        bz /= bl;
        applyImpulse(pl, bx * j, bz * j);
        s.hitCd = B.luggage.bounceCd;
        a.bumpAcc = 0.8;
        ctx.emit({ t: 'bossBounce', x: pl.x, z: pl.z, dx: bx, dz: bz, power: j });
      }
    } else if (s.kind === 'family') {
      s.cd -= dt * (1 - ctx.calm);
      if (s.cd <= 0) {
        s.cd = B.family.kidEvery;
        spawnBossKid(cs, a, dx, dz);
      }
    } else if (s.kind === 'brat' && a.dazedUntil <= ctx.time) {
      s.cd -= dt * (1 - ctx.calm);
      if (s.cd <= 0 && d < B.brat.range) {
        s.cd = B.brat.dashEvery * (0.8 + cs.rng() * 0.4);
        applyImpulse(b, (dx / d) * B.brat.dashImpulse * b.mass, (dz / d) * B.brat.dashImpulse * b.mass);
        a.bumpAcc = 1;
      }
      const sp = Math.hypot(b.vx, b.vz);
      if (d < b.r + pl.r + 0.08 && sp > 1.2 && s.hitCd <= 0 && !ctx.angryImmune) {
        const j = B.brat.bump * (1 - (ctx.standFirm ? ctx.angryResist : ctx.angryResist * B.angry.resistKeep));
        applyImpulse(pl, (dx / d) * j, (dz / d) * j);
        s.hitCd = B.brat.bumpCd;
        ctx.emit({ t: 'bossBounce', x: pl.x, z: pl.z, dx: dx / d, dz: dz / d, power: j });
      }
    }
  }
}
