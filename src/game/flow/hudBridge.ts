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
import { TUNING } from '../sim/tuning';
import type { SimEvent, UltKind } from '../sim/events';
import type { Game } from '../Game';
import { BACKDROP_SCREENS, BOSS_CUT_FULL, BOSS_CUT_SHORT } from './constants';

/** Readouts the DOM HUD polls, plus the edge vignette. Polling stays on the Game façade. */
export function timeLeft(g: Game): number {
  return g.sim && !g.sim.ambient ? g.sim.timeLeft : 0;
}

export function staminaFrac(g: Game): number {
  const p = g.sim?.player;
  return p ? p.stamina / p.staminaMax : 1;
}

export function manaFrac(g: Game): number {
  const p = g.sim?.player;
  if (!p || p.manaMax <= 0) return 0;
  return Math.max(0, Math.min(1, p.mana / p.manaMax));
}

/** 大聲公: current loudmouth noise drain on the player (stamina/s; 0 outside every zone). */
export function noiseDrain(g: Game): number {
  return g.sim && !g.sim.ambient ? g.sim.player.noiseDrain : 0;
}

export function isWinded(g: Game): boolean {
  return g.sim?.player.winded ?? false;
}

/** 0 = ready … 1 = just used. */
export function shoveCooldown(g: Game): number {
  const p = g.sim?.player;
  return p ? p.shoveCd / TUNING.player.shove.cooldown : 0;
}

export function shoveCharge(g: Game): number {
  return g.sim?.player.shoveCharge ?? 0;
}

export function ultCooldown(g: Game, kind: UltKind): number {
  const p = g.sim?.player;
  if (!p) return 0;
  const who = g.trial?.character ?? g.save.character;
  const worn = who === 'tech' && g.runMods.techCore === kind ? g.runMods.techUltCd : undefined;
  return p.ultCd[kind] / (worn || TUNING.ult.cooldown);
}

/** 0–1 remaining cooldown of a Tier-3 active ('leap' | 'wind'). */
export function activeCooldown(g: Game, id: 'leap' | 'wind'): number {
  const p = g.sim?.player;
  if (!p) return 0;
  const K = TUNING.skills;
  return id === 'leap' ? p.activeCd.leap / K.leapCd : p.activeCd.wind / K.secondWindCd;
}

export function ultActive(g: Game, kind: UltKind): boolean {
  const p = g.sim?.player;
  if (!p || !g.sim) return false;
  const now = g.sim.time;
  return kind === 'str' ? p.isCharging(now) : kind === 'spd' ? p.isDashing(now) : p.isSensing(now);
}

export function doorProgress(g: Game): number {
  return g.sim && !g.sim.ambient ? g.sim.doorProgress() : 0;
}

export function updateVignette(g: Game, dt: number): void {
  const v = g.vg;
  const sim = g.sim;
  let green = 0;
  let warnPulse = 0;
  if (sim && !sim.ambient && (g.screen === 'playing' || g.screen === 'paused')) {
    const b = sim.player.body;
    green = sim.crowd.auraSlowAt(b.x, b.z) * (1 - sim.player.mods.auraResist) * 1.3;
    const W = TUNING.door.warnTime;
    if (sim.timeLeft < W && !sim.result) {
      const u = 1 - sim.timeLeft / W;
      warnPulse = (0.25 + 0.45 * u) * (0.5 + 0.5 * Math.sin(g.clock * (4 + u * 14)));
    }
  }
  v.g += (Math.min(1, green) - v.g) * Math.min(1, dt * 5);
  v.r = Math.max(warnPulse, v.r - dt * 2.2);
  v.b = Math.max(sim?.player.isIronStance(sim.time) && !sim.ambient ? 0.45 : 0, v.b - dt * 1.5);
  v.f = Math.max(0, v.f - dt * 3);
  const st = g.vignette.style;
  const ap = g.vgApplied;
  const set = (k: 'g' | 'r' | 'b' | 'f', val: number) => {
    if (Math.abs(ap[k] - val) > 0.01) {
      ap[k] = val;
      st.setProperty(`--${k}`, val.toFixed(3));
    }
  };
  set('g', v.g);
  set('r', v.r);
  set('b', v.b);
  set('f', v.f);
}
