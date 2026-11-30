import { haptic } from '../haptics';
import {
  applyRecommend,
  buyItem,
  expandGrid,
  noteTechResult,
  packActive,
  placeInto,
  coinBalance,
  grantTechStarterIfNeeded,
  reconcileTech,
  removeAt,
  resolveKit,
  techUltReady,
  retierAt,
  rotateAt,
  sellItem,
  isItemId,
  trialTech,
  type ItemId,
  type Placement,
  type Tier,
} from '../techKit';
import { setLang, getLang, t, fmt } from '../../i18n';
import { TUNING } from '../sim/tuning';
import type { SimEvent, UltKind } from '../sim/events';
import type { Game } from '../Game';
import { BACKDROP_SCREENS, BOSS_CUT_FULL, BOSS_CUT_SHORT } from './constants';

/** Sim-event juice: particles, camera kick, audio, and haptics. handleEvent still runs once per event from the frame loop, in the same place. */
/** Drop ice cube shells on agents caught in a frost burst. */
export function paintFreezeShells(g: Game, x: number, z: number, radius: number): void {
  if (!g.sim) return;
  const fx = g.effects;
  let n = 0;
  for (const a of g.sim.crowd.agents) {
    if (n >= 8) break;
    const d = Math.hypot(a.body.x - x, a.body.z - z);
    if (d > radius) continue;
    fx.freezeShell(a.body.x, a.body.z, a.boss ? 1.6 : a.isKid ? 0.7 : 1, 1.5);
    n++;
  }
}

/** Icy body tint so pure ice / mixes read on people (uses chill window). */
export function paintIceTint(g: Game, x: number, z: number, radius: number): void {
  if (!g.sim) return;
  const until = g.sim.time + 1.35;
  for (const a of g.sim.crowd.agents) {
    const d = Math.hypot(a.body.x - x, a.body.z - z);
    if (d > radius) continue;
    a.chillUntil = Math.max(a.chillUntil, until);
  }
}

/** Downward squash kick on agents (gravity / freezing-sink / funnel). */
export function paintSquash(g: Game, x: number, z: number, radius: number, amount = 0.8): void {
  if (!g.sim) return;
  for (const a of g.sim.crowd.agents) {
    const d = Math.hypot(a.body.x - x, a.body.z - z);
    if (d > radius) continue;
    a.bumpAcc = Math.max(a.bumpAcc, amount);
  }
}

/** Wind shove pose: offset + velocity along the cone so the lane reads mid-cast. */
export function paintWindShove(g: Game, x: number, z: number, dx: number, dz: number, range: number, width: number): void {
  if (!g.sim) return;
  const len = Math.hypot(dx, dz) || 1;
  const ndx = dx / len;
  const ndz = dz / len;
  const yaw = Math.atan2(ndx, ndz);
  for (const a of g.sim.crowd.agents) {
    if (a.boss) continue;
    const vx = a.body.x - x;
    const vz = a.body.z - z;
    const dist = Math.hypot(vx, vz);
    if (dist < 0.05 || dist > range) continue;
    const along = (vx * ndx + vz * ndz) / dist;
    if (along < 0.05) continue;
    const lat = Math.abs(vx * -ndz + vz * ndx);
    if (lat > width + dist * 0.55) continue;
    const push = 0.9 + (1 - dist / range) * 0.7;
    a.body.x += ndx * push;
    a.body.z += ndz * push;
    a.body.px = a.body.x - ndx * 0.55;
    a.body.pz = a.body.z - ndz * 0.55;
    a.body.vx = ndx * 4.2;
    a.body.vz = ndz * 4.2;
    a.bumpAcc = Math.max(a.bumpAcc, 0.7);
  }
  // Face + lean along the shove so the lane reads on phone.
  for (const v of g.crowd.passengers) {
    const a = v.agent;
    if (a.boss) continue;
    const vx = a.body.x - x;
    const vz = a.body.z - z;
    const dist = Math.hypot(vx, vz);
    if (dist > range + 0.4) continue;
    const along = dist > 0.05 ? (vx * ndx + vz * ndz) / dist : 0;
    if (along < 0.05) continue;
    v.faceYaw = yaw;
  }
}

/** Amber sink pillars on each freeze-shell target (ig hybrid). */
export function paintSinkPillars(g: Game, x: number, z: number, radius: number): void {
  if (!g.sim) return;
  let n = 0;
  for (const a of g.sim.crowd.agents) {
    if (n >= 8) break;
    const d = Math.hypot(a.body.x - x, a.body.z - z);
    if (d > radius) continue;
    g.effects.sinkPillar(a.body.x, a.body.z, a.boss ? 1.5 : a.isKid ? 0.75 : 1.1, 0.85);
    n++;
  }
}

/** Drain sim.events into VFX immediately (UI casts happen between frames). */
export function flushSimEvents(g: Game): void {
  if (!g.sim) return;
  for (const e of g.sim.events) g.handleEvent(e);
  g.sim.events.length = 0;
}

export function tryUltimate(g: Game, kind: UltKind): void {
  const who = g.trial?.character ?? g.save.character;
  const s = g.runSkills;
  // Gear L's core is the button. It does not look at the hero's ult flags.
  const heroOk = (kind === 'str' && s.ultStr) || (kind === 'spd' && s.ultSpd) || (kind === 'sta' && s.ultSta);
  const ok = who === 'tech' ? techUltReady(g.runMods.techCore, kind) : heroOk;
  if (!ok || g.screen !== 'playing' || !g.sim || g.sim.ambient) return;
  if (g.sim.tryUltimate(kind)) {
    g.flushSimEvents();
    g.audio.ultimate();
    g.hooks.onState();
  }
}

export function tryLeap(g: Game): void {
  if (g.screen !== 'playing' || !g.sim || g.sim.ambient) return;
  if (g.sim.tryLeap()) {
    g.audio.dash();
    g.hooks.onState();
  }
}

export function trySecondWind(g: Game): void {
  if (g.screen !== 'playing' || !g.sim || g.sim.ambient) return;
  if (g.sim.trySecondWind()) {
    const b = g.sim.player.body;
    // Stamina bloom — green, not the gold Iron Stance ring.
    g.effects.puff(b.x, 0.9, b.z, 16, 0x81c784, 2.0, 1.3, 0.55, 1.4, -1.5);
    g.effects.puff(b.x, 0.5, b.z, 10, 0xc8e6c9, 1.2, 1.0, 0.4, 0.6, -0.8, false);
    g.effects.shockwave(b.x, b.z, 1.6, 0x66bb6a, 0.45);
    g.audio.skillPoint();
    g.hooks.onState();
  }
}

/** v0.8 mage spell bar. */
export function tryAbility(g: Game, id: string): void {
  if (g.screen !== 'playing' || !g.sim || g.sim.ambient) return;
  if (g.sim.tryAbility(id)) {
    if (id === 'w1' && g.teachTip === 'cast') {
      g.teachTip = null;
      g.teachTipT = 0;
      g.teachSticky = false;
    }
    g.flushSimEvents();
    g.audio.ultimate();
    g.hooks.onState();
  } else if (g.sim.player.manaDeniedT > 0) {
    g.hooks.onToast?.(t().manaEmpty ?? '魔力唔夠！');
  }
}

export function handleEvent(g: Game, e: SimEvent): void {
  const fx = g.effects;
  const cam = g.train;
  const sim = g.sim!;
  switch (e.t) {
    case 'bump': {
      const p = Math.min(1, e.power / 3);
      if (e.player) {
        fx.puff(e.x, 0.75, e.z, 2 + Math.round(p * 4), 0xffffff, 1 + p * 1.6, 0.7 + p * 0.6, 0.35);
        cam.addTrauma(0.04 + p * 0.12);
        g.audio.thud(e.power);
        if (p > 0.45) haptic(8 + Math.round(p * 16));
        // P7: packed vestibule soft-block tips (not doorClosed).
        if (g.level?.packedCorridor && e.x < -0.6 && sim.time - g.crowdToastAt >= 2.5) {
          g.crowdToastAt = sim.time;
          if (!g.crowdTeachShown) {
            g.crowdTeachShown = true;
            g.hooks.onToast?.(t().crowdTeach);
          } else {
            g.hooks.onToast?.(t().crowdBlocked);
          }
        }
      } else {
        fx.puff(e.x, 0.6, e.z, 2, 0xd0d0d0, 0.8, 0.6, 0.3);
      }
      break;
    }
    case 'shove': {
      const hit = e.hits > 0;
      fx.spray(e.x, e.z, e.dx, e.dz, 8 + e.hits * 3, 0xfff3c4, 1 + 3.5 * e.power);
      cam.addTrauma((hit ? 0.14 : 0.05) + 0.16 * e.power * (hit ? 1 : 0.3));
      cam.kickCamera(e.dx, e.dz, 1.4 * e.power);
      cam.punchFov(2.5 * e.power);
      g.audio.shove(e.power);
      haptic(hit ? 15 + Math.round(25 * e.power) : 8, 0);
      if (hit && e.power > 0.8) g.hitStop = Math.max(g.hitStop, 0.045);
      break;
    }
    case 'shoveHit':
      fx.puff(e.x, 0.85, e.z, 4, 0xffffff, 2, 1, 0.35);
      break;
    case 'angryWindup': {
      g.audio.angryWindup();
      const a = sim.crowd.agents.find((ag) => ag.id === e.agentId);
      if (a) fx.puff(a.body.x, 1.45, a.body.z, 4, 0xff5252, 0.4, 0.9, 0.45, 1.2, 0);
      break;
    }
    case 'bossBounce':
      g.noteBossWear();
      cam.addTrauma(0.3);
      cam.kickCamera(e.dx, e.dz, 1.6);
      g.hitStop = Math.max(g.hitStop, 0.04);
      fx.puff(e.x, 0.7, e.z, 8, 0xffc928, 2, 1, 0.4);
      g.player.punch(2.5);
      g.audio.thud(0.8);
      haptic(25, 0);
      break;
    case 'bossTouch':
      g.noteBossWear();
      break;
    case 'bossYield':
      fx.puff(e.x, 1.2, e.z, 16, 0x9ccc65, 2.2, 1.2, 0.55);
      g.audio.milestone(0.75);
      g.hooks.onToast?.(t().bossYield);
      haptic([20, 30, 20], 0);
      break;
    case 'angryHit':
      cam.addTrauma(0.55);
      cam.kickCamera(e.dx, e.dz, 2.6);
      g.hitStop = Math.max(g.hitStop, 0.07);
      g.vg.r = Math.max(g.vg.r, 0.8);
      fx.puff(e.x, 0.9, e.z, 12, 0xff5252, 2.6, 1.2, 0.45);
      g.player.punch(4);
      g.audio.angryHit();
      haptic([35, 30, 60], 0);
      break;
    case 'ult':
      if ((g.trial?.character ?? g.save.character) === 'mage') break;
      if (e.kind === 'str') {
        fx.shockwave(e.x, e.z, TUNING.ult.str.radius, 0xffb74d, 0.55);
        fx.shockwave(e.x, e.z, TUNING.ult.str.radius * 0.6, 0xffffff, 0.3);
        fx.puff(e.x, 0.3, e.z, 28, 0xff8a80, 5, 1.4, 0.6, 0.6);
        cam.addTrauma(0.85);
        cam.punchFov(6);
        g.hitStop = Math.max(g.hitStop, 0.09);
        g.vg.f = Math.max(g.vg.f, 0.7);
        g.audio.shockwave();
        haptic([60, 30, 90], 0);
      } else if (e.kind === 'spd') {
        fx.spray(e.x, e.z, -e.dx, -e.dz, 14, 0x80deea, 3);
        cam.punchFov(9);
        cam.kickCamera(e.dx, e.dz, 2.2);
        g.audio.dash();
        haptic(30, 0);
      } else {
        // STA Iron Stance
        fx.shockwave(e.x, e.z, 2.8, 0xffd400, 0.7);
        fx.puff(e.x, 0.4, e.z, 16, 0xffe082, 2.2, 1.0, 0.5);
        g.vg.b = 0.85;
        g.audio.sense();
        haptic([20, 30, 40], 0);
      }
      break;
    case 'milestone': {
      const b = sim.player.body;
      fx.puff(b.x, 0.2, b.z, 8, 0x69f0ae, 1.6, 0.9, 0.5, 1.5);
      g.audio.milestone(e.pct);
      g.milestoneAt = g.clock;
      haptic(12);
      break;
    }
    case 'winded': {
      const b = sim.player.body;
      fx.puff(b.x, 1.4, b.z, 7, 0x81d4fa, 0.8, 0.8, 0.6, 1.8, -3);
      g.audio.winded();
      haptic([15, 60, 15], 0);
      break;
    }
    case 'win': {
      const b = sim.player.body;
      for (const c of [0xff5252, 0xffd740, 0x69f0ae, 0x40c4ff]) fx.puff(b.x, 1.2, b.z, 8, c, 3, 1.2, 0.9, 3, -5);
      break;
    }
    case 'lose':
      cam.addTrauma(0.45);
      break;
    case 'cast': {
      const len = Math.hypot(e.dx, e.dz) || 1;
      const dx = e.dx / len;
      const dz = e.dz / len;
      const line = e.ability.startsWith('iw') || e.ability.startsWith('ig') || e.ability.startsWith('wg')
        ? e.ability.slice(0, 2)
        : e.ability.slice(0, 1);
      if (line === 'w') {
        // Wind: gust streaks / cone lane — people shoved sideways.
        fx.gust(e.x, e.z, dx, dz, e.r ?? 2.6, e.w ?? 0.9, 0x00897b);
        g.paintWindShove(e.x, e.z, dx, dz, e.r ?? 2.6, e.w ?? 0.9);
        cam.addTrauma(0.05);
        cam.kickCamera(dx, dz, 0.45);
        g.audio.dash();
      } else if (line === 'wg') {
        // Wind+grav: funnel pull into a thin hard lane.
        fx.funnelGust(e.x, e.z, dx, dz, e.r ?? 2.6, e.w ?? 0.9);
        g.paintSquash(e.x, e.z, e.r ?? 2.6, 0.55);
        cam.addTrauma(0.07);
        cam.kickCamera(dx, dz, 0.7);
        g.audio.dash();
      } else if (line === 'iw') {
        // Cool Breeze: persistent geometric ice array + people leave the zone.
        fx.coldPool(e.x, e.z, e.r ?? 2.2, true);
        fx.iceArray(e.x, e.z, e.r ?? 2.2, 2.6);
        g.paintIceTint(e.x, e.z, e.r ?? 2.2);
        cam.addTrauma(0.05);
        g.audio.sense();
      } else if (line === 'ig') {
        // Ice+grav: freezing sink — frost + amber pillars on frozen targets.
        fx.freezingSink(e.x, e.z, e.r ?? 2.2);
        g.paintFreezeShells(e.x, e.z, e.r ?? 2.2);
        g.paintSinkPillars(e.x, e.z, e.r ?? 2.2);
        g.paintSquash(e.x, e.z, e.r ?? 2.2, 1.1);
        g.paintIceTint(e.x, e.z, e.r ?? 2.2);
        cam.addTrauma(0.04);
        g.audio.sense();
      } else if (line === 'i') {
        // Pure ice: frost crystals on floor + icy body tint / freeze shell.
        fx.coldPool(e.x, e.z, e.r ?? 2.2, false);
        g.paintFreezeShells(e.x, e.z, e.r ?? 2.2);
        g.paintIceTint(e.x, e.z, e.r ?? 2.2);
        if (e.hold) g.paintFreezeShells(e.x, e.z, e.r ?? 2.2);
        cam.addTrauma(0.03);
        g.audio.sense();
      } else if (line === 'g' || e.el === 'grav') {
        // Gravity: her own weight — downward squash / sink / pull on her.
        fx.weightOn(e.x, e.z);
        g.player.punch(2.2);
        cam.addTrauma(0.04);
        g.audio.sense();
      } else {
        const colors: Record<string, number> = { wind: 0x80cbc4, ice: 0x81d4fa, grav: 0xffb74d };
        fx.puff(e.x, 0.9, e.z, 10, colors[e.el] ?? 0xce93d8, 1.6, 1.1, 0.45);
        cam.addTrauma(0.06);
      }
      haptic(14, 0);
      break;
    }
    case 'chain': {
      fx.lightningArc(e.pts);
      // Flash hit targets so volt reads instantly from iso cam.
      if (g.sim) {
        for (const pt of e.pts) {
          for (const a of g.sim.crowd.agents) {
            if (a.boss) continue;
            const d = Math.hypot(a.body.x - pt.x, a.body.z - pt.z);
            if (d < 0.55) a.bumpAcc = Math.max(a.bumpAcc, 1.4);
          }
        }
      }
      cam.addTrauma(0.12);
      break;
    }
    case 'status':
      break;
    case 'gadget': {
      const face = sim.player;
      const fl = Math.hypot(face.faceX, face.faceZ) || 1;
      fx.gadgetFx(e.id, e.x, e.z, face.faceX / fl, face.faceZ / fl);
      cam.addTrauma(0.04);
      haptic(10, 0);
      break;
    }
    case 'coins':
      break;
  }
}
