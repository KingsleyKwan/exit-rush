import { applyImpulse } from '../Physics';
import { PASSENGER_DEFS } from '../../PassengerTypes';
import { TUNING } from '../tuning';
import type { Agent, CrowdCtx } from './types';
import type { CrowdState } from './state';
import { clamp } from './util';
import { pickStroll, plantSquat, syncSquat, updateAngry } from './specialPassengers';
import { updateBosses } from './bosses';

export function update(cs: CrowdState, dt: number, ctx: CrowdCtx): void {
  cs.now = ctx.time;
  const C = TUNING.crowd;
  const T = TUNING.types;
  const ai = 1 - ctx.calm;
  const pl = ctx.player;

  for (const a of cs.agents) {
    const b = a.body;
    const def = PASSENGER_DEFS[a.kind];
    let fx = 0;
    let fz = 0;
    a.age += dt;

    // v0.8 status: frozen = ice statue (no AI). First ~1.3s: no collision so the
    // mage can dash the opened lane; then shrunk solid ice for the rest.
    if (a.freezeUntil > ctx.time) {
      if (a.kind === 'squat' && !a.boss && !a.planted) plantSquat(a);
      if (!a.baseR) a.baseR = b.r;
      b.vx *= 0.08;
      b.vz *= 0.08;
      if (a.freezeGhostUntil > ctx.time) {
        b.enabled = false;
        if (a.caseBody) a.caseBody.enabled = false;
      } else {
        b.enabled = true;
        if (a.caseBody) a.caseBody.enabled = true;
        b.r = a.baseR * (a.boss ? 0.78 : 0.5);
      }
      continue;
    }
    if (a.huddleUntil > ctx.time) {
      b.vx *= 0.15;
      b.vz *= 0.15;
      b.enabled = false;
      continue;
    }
    if (a.baseR) {
      b.r = a.baseR;
      a.baseR = 0;
      b.enabled = true;
      if (a.caseBody) a.caseBody.enabled = true;
    }
    const chilled = a.chillUntil > ctx.time;
    const dazed = a.dazedUntil > ctx.time;
    syncSquat(a, dt, ctx, chilled || dazed);
    const m = b.mass;
    let statusDrive = chilled || dazed ? 0 : 1;
    if (a.slowUntil > ctx.time) statusDrive *= a.slowMul;
    else if (a.coldUntil > ctx.time) statusDrive *= 0.35;
    if (a.heavyUntil > ctx.time && a.fleeUntil <= ctx.time) statusDrive *= 0.22;
    const statusYield = dazed ? 3 : 1;
    const statusAnchor = chilled ? 1.5 : 1;
    const walkingSquat = a.kind === 'squat' && !a.planted && !a.boss;
    const rootedSquat = a.kind === 'squat' && a.planted && !a.boss;
    const rusherDoorOpen = (ctx.doorOpen ?? (ctx.boardingActive ? 1 : 0)) > 0.35;
    const isRusher = a.kind === 'rusher';
    if (isRusher) a.rusherHitCd = Math.max(0, a.rusherHitCd - dt);
    if (isRusher && a.mode === 'boarder' && rusherDoorOpen && a.rusherChargeUntil < 0) {
      a.rusherChargeUntil = ctx.time + T.rusher.chargeDur;
    }
    const rusherCharging = isRusher && a.mode === 'boarder' && a.rusherChargeUntil > ctx.time && !chilled && !dazed;

    if (a.mode === 'boarder' && (ctx.boardingActive || rusherCharging)) {
      // Funnel through a side doorway (−X → +X), then settle deep in the car.
      // A breeze makes them change their mind and head the other way.
      const fleeing = a.fleeUntil > ctx.time && !a.boss;
      const inside = b.x > ctx.doorWallX + 0.25;
      const wx = fleeing ? a.fleeX : (inside ? a.goalX : ctx.doorWallX + 0.55);
      const wz = fleeing ? a.fleeZ : (inside ? a.goalZ : a.doorX);
      const dx = wx - b.x;
      const dz = wz - b.z;
      const dist = Math.hypot(dx, dz) || 1e-6;
      const rushBoost = rusherCharging ? 1.15 : 1;
      const speed = C.boardSpeed * def.speedMul * rushBoost * Math.min(1, dist / 0.6 + 0.25);
      const vdx = (dx / dist) * speed;
      const vdz = (dz / dist) * speed;
      fx = (vdx - b.vx) * C.boardAccel * (rusherCharging ? 1.45 : 1) * m;
      fz = (vdz - b.vz) * C.boardAccel * (rusherCharging ? 1.45 : 1) * m;
      const cap = C.boardMaxDrive * def.driveMul * m * ai * statusDrive;
      const fm = Math.hypot(fx, fz);
      if (fm > cap) {
        fx *= cap / fm;
        fz *= cap / fm;
      }
      // 黎生 head-on barge: if sprinting into the car and collides with player, knocks player inward.
      if (rusherCharging && a.rusherHitCd <= 0 && !ctx.angryImmune && b.vx > T.rusher.minSpeedForBump) {
        const pdx = pl.x - b.x;
        const pdz = pl.z - b.z;
        const pd = Math.hypot(pdx, pdz) || 1e-6;
        if (pd < b.r + pl.r + 0.08 && pdx / pd > 0.15) {
          const j = T.rusher.bumpImpulse * (1 - ctx.angryResist);
          const nx = pdx / pd;
          const nz = pdz / pd;
          applyImpulse(pl, nx * j, nz * j);
          a.rusherHitCd = T.rusher.bumpCd;
          a.bumpAcc = 1;
          ctx.emit({ t: 'rusherBump', x: pl.x, z: pl.z, dx: nx, dz: nz, power: j });
        }
      }
      const sp = Math.hypot(b.vx, b.vz);
      a.stuckT = sp < 0.15 ? a.stuckT + dt : 0;
      if (
        (inside && dist < 0.45) ||
        a.age > C.boardMaxTime ||
        (b.x > ctx.doorWallX + 1.4 && a.stuckT > 1.8)
      ) {
        a.mode = 'rider';
        a.homeX = b.x;
        a.homeZ = b.z;
        if (a.kind === 'squat' && !a.boss) pickStroll(a);
        cs.boardedCount++;
      }
    } else if (walkingSquat) {
      // Toward the stroll. No standing-spot spring — that would cancel the walk.
      const dx = a.strollX - b.x;
      const dz = a.strollZ - b.z;
      const dist = Math.hypot(dx, dz) || 1e-6;
      const speed = T.squat.walkSpeed;
      fx = ((dx / dist) * speed - b.vx) * C.boardAccel * m;
      fz = ((dz / dist) * speed - b.vz) * C.boardAccel * m;
      const cap = C.boardMaxDrive * def.driveMul * m * ai * statusDrive;
      const fm = Math.hypot(fx, fz);
      if (fm > cap) {
        fx *= cap / fm;
        fz *= cap / fm;
      }
      if (ctx.pressureField > 0) {
        const dd = b.x - ctx.doorWallX;
        if (dd > 0 && dd < C.pressureRange) {
          fx += C.pressureForce * ctx.pressureField * (1 - dd / C.pressureRange) * m;
        }
      }
      if (ctx.playerMoving > 0.2 && ctx.yieldK > 0) {
        const rx = b.x - pl.x;
        const rz = b.z - pl.z;
        const along = rx * ctx.playerDirX + rz * ctx.playerDirZ;
        if (along > 0 && along < 1.1) {
          const lat = rx * -ctx.playerDirZ + rz * ctx.playerDirX;
          if (Math.abs(lat) < 0.8) {
            const s = (lat >= 0 ? 1 : -1) * ctx.yieldK * statusYield * (1 - Math.abs(lat) / 0.8) * (1 - along / 1.1) * ctx.playerMoving;
            fx += -ctx.playerDirZ * s * m;
            fz += ctx.playerDirX * s * m;
          }
        }
      }
    } else {
      // Rider (or boarder still waiting): spring to standing spot.
      // Flee eases the spot itself, except a planted squat — moving his home would uproot him.
      const fleeing = a.fleeUntil > ctx.time && !a.boss && !rootedSquat && a.kind !== 'squat';
      if (fleeing) {
        const r = Math.min(1, 2.2 * dt);
        a.homeX += (a.fleeX - a.homeX) * r;
        a.homeZ += (a.fleeZ - a.homeZ) * r;
      }
      const lured = !fleeing && a.lureUntil > ctx.time && a.kind === 'brat';
      const dx = (lured ? a.lureX : a.homeX) - b.x;
      const dz = (lured ? a.lureZ : a.homeZ) - b.z;
      const bossYield = !!a.boss && a.boss.yieldUntil > ctx.time;
      const plantMul = rootedSquat ? T.squat.plantAnchor : 1;
      const anchorMul = (a.boss ? Math.max(1.3, def.anchorMul) * (bossYield ? TUNING.boss.yieldAnchor : TUNING.boss.anchorMul) : def.anchorMul) * (a.posted ? 1.65 : 1) * statusAnchor * plantMul;
      const k = C.anchorK * anchorMul * m;
      fx = dx * k;
      fz = dz * k;
      const cap = C.anchorMax * Math.max(def.anchorMul, anchorMul) * m;
      const fm = Math.hypot(fx, fz);
      if (fm > cap) {
        fx *= cap / fm;
        fz *= cap / fm;
      }
      const disp = Math.hypot(dx, dz);
      if (a.boss || a.posted || rootedSquat) {
        // Bosses, posted spots, and a planted squat keep the spot.
      } else if (disp > C.driftDist) {
        a.displacedT += dt;
        if (a.displacedT > C.driftAfter) {
          // Give up the old spot: the crowd compresses / re-settles.
          const r = Math.min(1, C.driftRate * dt);
          a.homeX -= dx * r;
          a.homeZ -= dz * r;
        }
      } else {
        a.displacedT = Math.max(0, a.displacedT - dt);
      }
      // Boarding pressure squeezes riders near the left doors toward the far (+X) wall.
      if (a.mode === 'rider' && !a.boss && !rootedSquat && ctx.pressureField > 0) {
        const dd = b.x - ctx.doorWallX;
        if (dd > 0 && dd < C.pressureRange) {
          fx += C.pressureForce * ctx.pressureField * (1 - dd / C.pressureRange) * m;
        }
      }
      // Sidestep for the player ("唔該借借") — stronger with WIS.
      if (a.mode === 'rider' && !a.boss && !rootedSquat && ctx.playerMoving > 0.2 && ctx.yieldK > 0) {
        const rx = b.x - pl.x;
        const rz = b.z - pl.z;
        const along = rx * ctx.playerDirX + rz * ctx.playerDirZ;
        if (along > 0 && along < 1.1) {
          const lat = rx * -ctx.playerDirZ + rz * ctx.playerDirX;
          if (Math.abs(lat) < 0.8) {
            const s = (lat >= 0 ? 1 : -1) * ctx.yieldK * statusYield * (1 - Math.abs(lat) / 0.8) * (1 - along / 1.1) * ctx.playerMoving;
            fx += -ctx.playerDirZ * s * m;
            fz += ctx.playerDirX * s * m;
          }
        }
      }
    }

    // Idle sway so nobody looks frozen. A planted squat stays put — sway was uprooting him.
    a.phase += dt;
    if (!rootedSquat) {
      fx += Math.sin(a.phase * 1.3 + a.id) * C.wander * m * ai;
      fz += Math.cos(a.phase * 0.9 + a.id * 1.7) * C.wander * m * ai;
    }

    if (a.heavyUntil > ctx.time) {
      fx += -b.vx * m * 7;
      fz += -b.vz * m * 7;
    } else if (a.slowUntil > ctx.time) {
      fx += -b.vx * m * 2.4;
      fz += -b.vz * m * 2.4;
    }

    if (def.zigzag && a.dazedUntil <= ctx.time && !chilled && a.heavyUntil <= ctx.time && a.coldUntil <= ctx.time) {
      a.zig += dt * T.brat.zigFreq;
      fx += Math.sin(a.zig) * T.brat.zigForce * m * ai;
      a.dartT -= dt * ai;
      if (a.dartT <= 0) {
        a.dartT = T.brat.dartEvery * (0.6 + cs.rng() * 0.8);
        const ang = cs.rng() * Math.PI * 2;
        applyImpulse(b, Math.cos(ang) * T.brat.dartImpulse * m, Math.sin(ang) * T.brat.dartImpulse * m);
        a.bumpAcc = Math.max(a.bumpAcc, 0.4);
      }
    }

    if (a.kind === 'angry') updateAngry(cs, a, dt, ctx);

    b.fx += fx;
    b.fz += fz;
  }

  updateBosses(cs, dt, ctx);
  applyLinks(cs, dt, ctx);
  applyStenchRepel(cs);
}

export function applyLinks(cs: CrowdState, dt: number, ctx: CrowdCtx): void {
  const T = TUNING.types;
  const pl = ctx.player;
  // Couples: damped spring "holding hands".
  for (const a of cs.agents) {
    const p = a.partner;
    if (!p || a.id > p.id) continue;
    if (a.splitUntil > ctx.time) continue; // STR Split: link broken
    const ab = a.body;
    const pb = p.body;
    const dx = pb.x - ab.x;
    const dz = pb.z - ab.z;
    const d = Math.hypot(dx, dz) || 1e-6;
    const nx = dx / d;
    const nz = dz / d;
    if (ctx.threadCouples) {
      // SPD Thread: if the player is at the gap between the pair, let go and step aside.
      const rx = pl.x - ab.x;
      const rz = pl.z - ab.z;
      const along = rx * nx + rz * nz;
      const lat = Math.abs(rx * nz - rz * nx);
      if (along > -0.15 && along < d + 0.15 && lat < TUNING.skills.threadReach) {
        const k = TUNING.skills.threadYield;
        ab.fx -= nx * k * ab.mass;
        ab.fz -= nz * k * ab.mass;
        pb.fx += nx * k * pb.mass;
        pb.fz += nz * k * pb.mass;
        continue;
      }
    }
    if (a.boss) handHoldBarrier(a, p, ctx);
    const relV = (pb.vx - ab.vx) * nx + (pb.vz - ab.vz) * nz;
    const rest = a.boss ? a.boss.rest : T.couple.rest;
    const maxF = T.couple.maxForce * (a.boss ? TUNING.boss.couple.maxForceMul : 1);
    let f = T.couple.k * (a.boss ? 2 : 1) * (d - rest) + T.couple.damping * relV;
    f = clamp(f, -maxF, maxF);
    ab.fx += nx * f;
    ab.fz += nz * f;
    pb.fx -= nx * f;
    pb.fz -= nz * f;
  }
  // Luggage: stiff link between owner and case.
  for (const a of cs.agents) {
    const cb = a.caseBody;
    if (!cb) continue;
    const ab = a.body;
    const L = T.luggage;
    const dx = cb.x - ab.x;
    const dz = cb.z - ab.z;
    const d = Math.hypot(dx, dz) || 1e-6;
    const nx = dx / d;
    const nz = dz / d;
    const relV = (cb.vx - ab.vx) * nx + (cb.vz - ab.vz) * nz;
    const f = a.boss
      ? clamp(L.k * 2 * (d - a.boss.rest) + L.linkDamping * relV, -160, 160)
      : clamp(L.k * (d - L.rest) + L.linkDamping * relV, -60, 60);
    ab.fx += nx * f;
    ab.fz += nz * f;
    cb.fx -= nx * f;
    cb.fz -= nz * f;
  }
  // Families: cohesion toward the cluster centroid.
  const sums = new Map<number, [number, number, number]>();
  for (const a of cs.agents) {
    if (!a.clusterId) continue;
    const s = sums.get(a.clusterId) ?? [0, 0, 0];
    s[0] += a.body.x;
    s[1] += a.body.z;
    s[2] += 1;
    sums.set(a.clusterId, s);
  }
  for (const a of cs.agents) {
    if (!a.clusterId) continue;
    const s = sums.get(a.clusterId)!;
    if (s[2] < 2) continue;
    const cx = s[0] / s[2];
    const cz = s[1] / s[2];
    const dx = cx - a.body.x;
    const dz = cz - a.body.z;
    const d = Math.hypot(dx, dz);
    const dzn = T.family.cohesionDeadzone;
    if (d > dzn) {
      const f = T.family.cohesionK * (d - dzn) * a.body.mass;
      a.body.fx += (dx / d) * f;
      a.body.fz += (dz / d) * f;
    }
  }
  void dt;
}

/** 黏身情侶王: their joined hands are a rope across the aisle — you can't walk through it. */
export function handHoldBarrier(a: Agent, p: Agent, ctx: CrowdCtx): void {
  const pl = ctx.player;
  const ab = a.body;
  const pb = p.body;
  const sx = pb.x - ab.x;
  const sz = pb.z - ab.z;
  const L2 = sx * sx + sz * sz;
  if (L2 < 1e-6) return;
  const t = ((pl.x - ab.x) * sx + (pl.z - ab.z) * sz) / L2;
  if (t <= 0.05 || t >= 0.95) return;
  const qx = ab.x + sx * t;
  const qz = ab.z + sz * t;
  let nx = pl.x - qx;
  let nz = pl.z - qz;
  const d = Math.hypot(nx, nz);
  const reach = pl.r + 0.06;
  if (d >= reach) return;
  if (d < 1e-5) {
    nx = sz;
    nz = -sx;
  }
  const nl = Math.hypot(nx, nz) || 1;
  nx /= nl;
  nz /= nl;
  // Push the player back out to their side and cancel velocity into the rope.
  const pen = reach - d;
  pl.x += nx * pen * 0.6;
  pl.z += nz * pen * 0.6;
  const vn = pl.vx * nx + pl.vz * nz;
  if (vn < 0) {
    pl.vx -= vn * nx * 1.2;
    pl.vz -= vn * nz * 1.2;
  }
  a.boss!.linkT = ctx.time;
}

export function applyStenchRepel(cs: CrowdState): void {
  const S = TUNING.types.stench;
  for (const s of cs.agents) {
    if (s.kind !== 'stench') continue;
    const rr = S.repelRadius * (s.boss ? s.boss.size : 1);
    const near = cs.world.query(s.body.x, s.body.z, rr, cs.tmp);
    for (const o of near) {
      if (o === s.body) continue;
      const ag = cs.byBody.get(o.id);
      if (!ag || ag.kind === 'stench') continue;
      const dx = o.x - s.body.x;
      const dz = o.z - s.body.z;
      const d = Math.hypot(dx, dz) || 1e-6;
      const f = S.repelForce * (1 - d / (rr + o.r)) * o.mass;
      if (f <= 0) continue;
      o.fx += (dx / d) * f;
      o.fz += (dz / d) * f;
    }
  }
}
