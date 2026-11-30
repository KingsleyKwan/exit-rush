import { applyImpulse, setMass } from '../Physics';
import { PASSENGER_DEFS } from '../../PassengerTypes';
import { CAR_Z_MAX, CAR_Z_MIN, TUNING, nearestDoorBay } from '../tuning';
import type { Agent, CrowdCtx } from './types';
import type { CrowdState } from './state';
import { clamp } from './util';

/** Combined stench slow (0–1, before WIS resist) at a point. */
/**
 * Extra crowd-drag when weaving laterally past a planted squat
 * (low body, hard to slip past). A walking squatter does not drag.
 */
export function squatLateralDrag(cs: CrowdState, px: number, pz: number, aimX: number, aimZ: number): number {
  const T = TUNING.types.squat;
  let extra = 0;
  for (const a of cs.agents) {
    if (a.kind !== 'squat' || !a.planted) continue;
    const b = a.body;
    const rx = b.x - px;
    const rz = b.z - pz;
    const d = Math.hypot(rx, rz);
    const reach = 1.1 * (a.boss ? 1.3 : 1);
    if (d > reach || d < 1e-4) continue;
    // Lateral alignment: beside you more than in front.
    const along = (rx * aimX + rz * aimZ) / d;
    const lat = Math.abs(rx * aimZ - rz * aimX) / d;
    if (lat > 0.35 && along < 0.55) {
      extra += T.lateralDrag * (1 - d / reach);
    }
  }
  return Math.min(0.45, extra);
}

/**
 * 大聲公 noise intensity at a point: 0 outside every loudmouth's radius, else the summed
 * falloff (edge → 1 at the centre), capped at `stackCap`. Multiply by `drainPeak` for stamina/s.
 */
export function noiseAt(cs: CrowdState, x: number, z: number): number {
  const L = TUNING.types.loud;
  let n = 0;
  for (const a of cs.agents) {
    if (!PASSENGER_DEFS[a.kind].noise) continue;
    if (a.callOffUntil > cs.now) continue;
    const R = L.radius * (a.boss ? a.boss.size : 1);
    const d = Math.hypot(a.body.x - x, a.body.z - z);
    if (d < R) n += L.edge + (1 - L.edge) * (1 - d / R);
  }
  return Math.min(L.stackCap, n);
}

export function auraSlowAt(cs: CrowdState, x: number, z: number): number {
  const R = TUNING.types.stench.auraRadius;
  let s = 0;
  for (const a of cs.agents) {
    const def = PASSENGER_DEFS[a.kind];
    if (!def.auraSlow) continue;
    if (a.auraOffUntil > cs.now) continue;
    const k = a.boss ? a.boss.size : 1;
    const Ra = R * k;
    const d = Math.hypot(a.body.x - x, a.body.z - z);
    if (d < Ra) s += def.auraSlow * (a.boss ? TUNING.boss.stench.auraMul : 1) * (1 - d / Ra);
  }
  return Math.min(0.75, s);
}

/** STR Split: a shove breaks this couple's hand-hold for a while and pops them apart. */
export function splitCouple(cs: CrowdState, a: Agent): boolean {
  const p = a.partner;
  if (!p) return false;
  const until = cs.now + TUNING.skills.splitDuration;
  const fresh = a.splitUntil < cs.now;
  a.splitUntil = p.splitUntil = until;
  const dx = p.body.x - a.body.x;
  const dz = p.body.z - a.body.z;
  const d = Math.hypot(dx, dz) || 1e-6;
  const J = TUNING.skills.splitImpulse;
  applyImpulse(a.body, (-dx / d) * J, (-dz / d) * J);
  applyImpulse(p.body, (dx / d) * J, (dz / d) * J);
  return fresh;
}

export function isSplit(cs: CrowdState, a: Agent): boolean {
  return a.splitUntil > cs.now;
}

/** STA Second Wind: knock nearby brats away and daze them (no darting) for a while. */
export function shakeOffBrats(cs: CrowdState, x: number, z: number): number {
  const K = TUNING.skills;
  let n = 0;
  for (const a of cs.agents) {
    if (a.kind !== 'brat') continue;
    const dx = a.body.x - x;
    const dz = a.body.z - z;
    const d = Math.hypot(dx, dz) || 1e-6;
    if (d > K.shakeOffRadius) continue;
    const J = K.shakeOffImpulse * (1 - (d / K.shakeOffRadius) * 0.5) * a.body.mass;
    applyImpulse(a.body, (dx / d) * J, (dz / d) * J);
    a.dazedUntil = cs.now + K.shakeOffDaze;
    a.bumpAcc = 1;
    n++;
  }
  return n;
}

/** Walking mass and scale. Never call this on a boss. */
export function squatWalkBody(a: Agent): void {
  const S = TUNING.types.squat;
  setMass(a.body, S.walkMass);
  a.body.damping = S.walkDamping;
  a.scale = 1;
}

/** Planted mass and the short crouch scale. Never call this on a boss. */
export function squatPlantBody(a: Agent): void {
  const S = TUNING.types.squat;
  setMass(a.body, S.plantMass);
  a.body.damping = S.plantDamping;
  a.scale = PASSENGER_DEFS.squat.scale ?? 0.82;
}

/**
 * Next step. No rng() — a fresh random here would reshuffle every later spawn.
 * Posted squatters step along the glass, away from the opening.
 */
export function pickStroll(a: Agent): void {
  const S = TUNING.types.squat;
  const slot = (a.id * 17 + Math.floor(a.age * 10)) % 10;
  const t = slot / 9;
  const inset = 0.35;
  const hw = TUNING.car.halfWidth;
  const clampX = (v: number) => clamp(v, -hw + inset, hw - inset);
  const clampZ = (v: number) => clamp(v, CAR_Z_MIN + inset, CAR_Z_MAX - inset);
  if (a.posted) {
    const bay = nearestDoorBay(a.originZ, TUNING.car.doorBays);
    const away = a.originZ >= bay ? 1 : -1;
    const dist = Math.min(S.postedReach, S.arrive + 0.12 + t * 0.35);
    a.strollX = clampX(a.originX + 0.08);
    a.strollZ = clampZ(a.originZ + away * dist);
    return;
  }
  const ang = a.phase + a.age * 1.3;
  const dist = S.strollMin + t * (S.strollReach - S.strollMin);
  a.strollX = clampX(a.body.x + Math.cos(ang) * dist);
  a.strollZ = clampZ(a.body.z + Math.sin(ang) * dist);
}

export function plantSquat(a: Agent): void {
  a.planted = true;
  a.plantArm = 0;
  a.homeX = a.body.x;
  a.homeZ = a.body.z;
  squatPlantBody(a);
}

/** Pose + body for one squatter. Boss returns without touching mass. */
export function syncSquat(a: Agent, dt: number, ctx: CrowdCtx, stopped: boolean): void {
  if (a.kind !== 'squat') return;
  if (a.boss) {
    a.planted = true;
    return;
  }
  if (a.mode === 'boarder' && ctx.boardingActive) {
    a.planted = false;
    a.plantArm = 0;
    squatWalkBody(a);
    return;
  }
  if (stopped && !a.planted) {
    plantSquat(a);
    return;
  }
  const S = TUNING.types.squat;
  const b = a.body;
  if (!a.planted) {
    squatWalkBody(a);
    // A breeze sends him walking. Heavy feet slow him, but do not drop him into the crouch.
    if (a.fleeUntil > ctx.time) {
      a.plantArm = 0;
      a.strollX = a.fleeX;
      a.strollZ = a.fleeZ;
      return;
    }
    const heavy = a.heavyUntil > ctx.time;
    const dist = Math.hypot(a.strollX - b.x, a.strollZ - b.z);
    const sp = Math.hypot(b.vx, b.vz);
    if (!heavy && (dist < S.arrive || sp < S.stopSpeed)) a.plantArm += dt;
    else a.plantArm = Math.max(0, a.plantArm - dt);
    if (!heavy && (dist < S.arrive || a.plantArm >= S.stopAfter)) plantSquat(a);
    return;
  }
  squatPlantBody(a);
  if (Math.hypot(b.x - a.homeX, b.z - a.homeZ) > S.uproot) {
    a.planted = false;
    a.plantArm = 0;
    pickStroll(a);
    squatWalkBody(a);
  }
}

export function updateAngry(cs: CrowdState, a: Agent, dt: number, ctx: CrowdCtx): void {
  if (a.chillWindupUntil > ctx.time || a.chillUntil > ctx.time || a.coldUntil > ctx.time || a.freezeUntil > ctx.time) {
    a.windup = -1;
    return;
  }
  const T = TUNING.types.angry;
  const def = PASSENGER_DEFS.angry;
  const pl = ctx.player;
  const dx = pl.x - a.body.x;
  const dz = pl.z - a.body.z;
  const d = Math.hypot(dx, dz) || 1e-6;
  const BA = TUNING.boss.angry;
  const boss = a.boss;
  if (boss && boss.yieldUntil > ctx.time) return;
  const reach = T.range * (boss ? BA.rangeMul : 1) + pl.r + a.body.r;
  if (a.windup >= 0) {
    a.windup -= dt * (1 - ctx.calm);
    if (boss) {
      // 嬲嬲豬王 charges while winding up.
      a.body.fx += (dx / d) * BA.chargeForce * a.body.mass * (1 - ctx.calm);
      a.body.fz += (dz / d) * BA.chargeForce * a.body.mass * (1 - ctx.calm);
    }
    if (a.windup < 0) {
      a.windup = -1;
      a.shoveCd = (def.shoveInterval ?? 3) * (0.7 + cs.rng() * 0.6) * (boss ? BA.intervalMul : 1);
      if (d < reach * 1.25 && !ctx.angryImmune) {
        const nx = dx / d;
        const nz = dz / d;
        const power = (T.impulse * (def.shoveForce ?? 2.8)) / 2.8 * (boss ? BA.impulseMul : 1);
        const resist = boss && !ctx.standFirm ? ctx.angryResist * BA.resistKeep : ctx.angryResist;
        const j = power * (1 - resist);
        applyImpulse(pl, nx * j, nz * j);
        // Recoil + push neighbours: the angry man barges.
        applyImpulse(a.body, -nx * j * 0.25, -nz * j * 0.25);
        a.bumpAcc = 1;
        ctx.onPlayerShoved(nx, nz, j, !!boss);
        ctx.emit({ t: 'angryHit', x: pl.x, z: pl.z, dx: nx, dz: nz, power: j });
      }
      // Shoulder-barge anyone else nearby.
      const near = cs.world.query(a.body.x, a.body.z, 0.75, cs.tmp);
      for (const o of near) {
        if (o === a.body || o === pl) continue;
        const ox = o.x - a.body.x;
        const oz = o.z - a.body.z;
        const od = Math.hypot(ox, oz) || 1e-6;
        applyImpulse(o, (ox / od) * T.neighbourImpulse, (oz / od) * T.neighbourImpulse);
        const ag = cs.byBody.get(o.id);
        if (ag) ag.bumpAcc = Math.max(ag.bumpAcc, 0.5);
      }
    }
    return;
  }
  a.shoveCd -= dt * (1 - ctx.calm);
  if (a.shoveCd <= 0 && d < reach && ctx.calm < 0.5) {
    a.windup = T.windup * (boss ? BA.windupMul : 1);
    ctx.emit({ t: 'angryWindup', agentId: a.id });
  }
}

/** Called when the player shoves an angry man: he retaliates fast. */
export function annoy(a: Agent): void {
  if (a.kind === 'angry' && a.windup < 0) a.shoveCd = Math.min(a.shoveCd, TUNING.types.angry.retaliateCd);
}
