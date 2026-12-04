/**
 * Headless sanity + balance harness for the crowd physics.
 *
 *   npm run test:sim                      # quick sanity pass (default loadouts, RUNS=6)
 *   RUNS=40 npm run test:sim              # balance-grade sample (see docs/BALANCE.md)
 *   LEVEL=1,10,100 LOADOUTS=earned,ult-spd RUNS=60 npm run test:sim
 *
 * Env:
 *   RUNS      runs per (level, loadout)                     default 6   (SEEDS is an alias)
 *   LEVEL     comma list of level ids                        default all
 *   LOADOUTS  comma list (see LOADOUTS below, or ad-hoc b:STR/SPD/STA[+str|+spd|+sta])   default: none,earned on 1–20;
 *             pts20,ult-str,ult-spd,ult-sta on 100
 *   WORKERS   worker threads                                 default min(8, cpus)
 *   SEED      base seed offset                               default 0
 *   JSON      path: also write raw summary rows as JSON
 *   TUNE      JSON deep-merged into TUNING for this run, e.g. '{"ult":{"spd":{"burst":4}}}'
 *   PATCH     JSON per-level overrides, e.g. '{"1":{"density":5,"timer":45}}'
 *
 * A simple bot plays (stick toward the doorway with a weave, charged shove when
 * blocked, sidestep when stuck, ults when sensible, uses Iron Stance when jammed). It is a
 * proxy for a decent — not perfect — player. Hard failures (exit 1): NaNs,
 * body cap exceeded, runaway overlap. Balance targets are reported, not enforced.
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { cpus } from 'node:os';
import { writeFileSync } from 'node:fs';
import { Sim } from '../src/game/sim/Sim';
import { mulberry32 } from '../src/game/sim/rng';
import { applyImpulse, passes } from '../src/game/sim/Physics';
import { PASSENGER_DEFS } from '../src/game/PassengerTypes';
import { DOOR_BAYS, DOOR_Z, TUNING, doorWallX, nearestDoorBay, openDoorBays } from '../src/game/sim/tuning';
import { isLevelUnlocked, LEVELS } from '../src/game/levels';
import { BRANCH_FILL, modifiersFromSkills } from '../src/game/SkillTree';
import { CHARACTERS, modsFor, type CharacterId, type PlayerMods } from '../src/game/charactersDef';
import { kitForBot, resolveKit, techKitSelfTest, grantTechStarterIfNeeded, emptyTech } from '../src/game/techKit';
import { grantsForProductIds } from '../src/game/entitlements';
import { canLearn, defaultSpellBar, learnSpell, rank4Blocked } from '../src/game/SpellTree';
import { defaultSave, defaultSkills, earnedFrom, earnedFromProgress, isVirginProgress, migrateLegacyKeys, normalizeSave, progressOf, recordClear, SAVE_KEY, shouldFtueHold, spentOf, skillPointDrip, LEVELS_PER_SKILL_POINT, type KeyValueStore, type SaveData, type SkillState } from '../src/game/storage';
import { earnedPoints, resetActiveLoadout, spendPoint, spentPoints, switchLoadout } from '../src/game/SkillTree';
import type { PlayerInput } from '../src/game/sim/PlayerSim';
import type { PassengerKind } from '../src/game/PassengerTypes';
import { itemIcon } from '../src/ui/icons';
import { zhHK } from '../src/i18n/zh-HK';
import { en } from '../src/i18n/en';
import type { Agent } from '../src/game/sim/CrowdSim';

// ------------------------------------------------------------------ overrides (for tuning sweeps)

function deepMerge(dst: Record<string, unknown>, src: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(src)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && dst[k] && typeof dst[k] === 'object') {
      deepMerge(dst[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      dst[k] = v;
    }
  }
}
if (process.env.TUNE) deepMerge(TUNING as unknown as Record<string, unknown>, JSON.parse(process.env.TUNE));
if (process.env.PATCH) {
  const patch = JSON.parse(process.env.PATCH) as Record<string, Record<string, unknown>>;
  for (const [id, p] of Object.entries(patch)) {
    const lv = LEVELS.find((l) => l.id === Number(id));
    if (lv) Object.assign(lv, p);
  }
}


// ------------------------------------------------------------------ characters (v0.8)
const CHARS: CharacterId[] = (process.env.CHARS ?? 'hero')
  .split(',')
  .map((s) => s.trim())
  .filter((s): s is CharacterId => s === 'hero' || s === 'mage' || s === 'tech');


/** One button per learned line: the strongest rank she knows. */
function mageBarForLevel(_id: number, skills: SkillState): string[] {
  return defaultSpellBar(skills);
}

function modsForChar(char: CharacterId, skills: SkillState, levelId = 1, loadoutName = 'earned'): PlayerMods {
  if (char === 'hero') return modsFor(CHARACTERS.hero, skills);
  if (char === 'mage') return modsFor(CHARACTERS.mage, skills, mageBarForLevel(levelId, skills));
  return modsFor(CHARACTERS.tech, skills, [], resolveKit(kitForBot(loadoutName, levelId)));
}

const DT = 1 / TUNING.physics.hz;

// ------------------------------------------------------------------ loadouts

/** Spread `pts` over the three branches (round-robin, STR first), capped per branch. */
function spread(pts: number, order: ('str' | 'spd' | 'sta')[] = ['str', 'spd', 'sta']): SkillState {
  const s = defaultSkills();
  let i = 0;
  let guard = 0;
  while (pts > 0 && guard++ < 1000) {
    const b = order[i++ % order.length];
    if (s[b] < BRANCH_FILL) {
      s[b]++;
      pts--;
    }
  }
  return s;
}
function focus(pts: number, b: 'str' | 'spd' | 'sta'): SkillState {
  const s = defaultSkills();
  s[b] = Math.min(BRANCH_FILL, pts);
  return s;
}
/** 99-point endgame build: one branch filled + ultimate (70), remaining 29 split over the others. */
function ultBuild(b: 'str' | 'spd' | 'sta'): SkillState {
  const others = (['str', 'spd', 'sta'] as const).filter((x) => x !== b);
  const s = defaultSkills();
  s[b] = BRANCH_FILL;
  s[others[0]] = 15;
  s[others[1]] = 14;
  if (b === 'str') s.ultStr = true;
  if (b === 'spd') s.ultSpd = true;
  if (b === 'sta') s.ultSta = true;
  return s;
}
/**
 * Balance fixture: raw power spread across branches, not the player's skill-point currency.
 * A real save learns a whole skill (+10 power) per point. These spreads stay so the win-rate bands do not move.
 */
const earnedPts = (id: number): number => (id === 100 ? 99 : id - 1);

/**
 * Bot book, not a full unlock. Ten legal points, in an order learnSpell accepts.
 * Freeze levels take ice and gravity to rank 3, then the slow to the end. No wind, and no i4 or g4.
 * Cold levels take bitter cold, so the slow stops at rank 3. That needs the earlier slow ranks too.
 * Everything else takes the gale and Hard Wind. The cold-wind line costs iw1 and iw2 as well,
 * so those ten points no longer fit a gravity mix.
 * Raw hero power spreads stay in `earned` / `ultBuild` and are not reused here.
 */
function mageEarned(id: number): SkillState {
  const ids = (id === 40 || id === 60)
    ? ['i1', 'i2', 'i3', 'g1', 'g2', 'g3', 'ig1', 'ig2', 'ig3', 'ig4']
    : (id === 30 || id === 50 || id === 80 || id === 90)
      ? ['i1', 'i2', 'i3', 'i4', 'g1', 'g2', 'g3', 'ig1', 'ig2', 'ig3']
      : ['w1', 'w2', 'w3', 'w4', 'i1', 'i2', 'i3', 'iw1', 'iw2', 'iw3'];
  let book: SkillState = { ...defaultSkills(), points: ids.length, known: [] };
  for (const spellId of ids) {
    const next = learnSpell(book, spellId);
    if (!next) {
      console.error('bot book rejected', spellId, 'at level', id, book.known);
      process.exit(1);
    }
    book = next;
  }
  return book;
}

function spellLineKey(id: string): string {
  if (id.startsWith('iw') || id.startsWith('ig') || id.startsWith('wg')) return id.slice(0, 2);
  return id.slice(0, 1);
}


const LOADOUTS: Record<string, (levelId: number) => SkillState> = {
  none: () => defaultSkills(),
  earned: (id) => spread(earnedPts(id) === 99 ? 19 : earnedPts(id)),
  'earned-mage': (id) => mageEarned(id),
  'earned-str': (id) => focus(Math.min(19, id - 1), 'str'),
  'earned-spd': (id) => focus(Math.min(19, id - 1), 'spd'),
  'earned-sta': (id) => focus(Math.min(19, id - 1), 'sta'),
  pts20: () => spread(20),
  pts40: () => spread(40),
  'pts99-noult': () => ({ ...defaultSkills(), str: 33, spd: 33, sta: 33 }),
  'ult-str': () => ultBuild('str'),
  'ult-spd': () => ultBuild('spd'),
  'ult-sta': () => ultBuild('sta'),
  'ult-wis': () => ultBuild('sta'), // alias
  'earned-wis': (id) => focus(Math.min(19, id - 1), 'sta'),
  max: () => ({ str: 60, spd: 60, sta: 60, ultStr: true, ultSpd: true, ultSta: true, points: 0 }),
};
/** Ad-hoc build: "b:STR/SPD/WIS" with optional "+str", "+spd", "+wis" ults, e.g. b:60/15/14+str. */
function parseBuild(name: string): ((levelId: number) => SkillState) | null {
  const m = /^b:(\d+)\/(\d+)\/(\d+)((?:\+(?:str|spd|sta))*)$/.exec(name);
  if (!m) return null;
  const s: SkillState = { ...defaultSkills(), str: +m[1], spd: +m[2], sta: +m[3] };
  s.ultStr = m[4].includes('+str');
  s.ultSpd = m[4].includes('+spd');
  s.ultSta = m[4].includes('+sta');
  return () => s;
}
const loadout = (name: string): ((levelId: number) => SkillState) => LOADOUTS[name] ?? parseBuild(name)!;

function knownLoadout(lo: string): boolean {
  if (LOADOUTS[lo] || parseBuild(lo)) return true;
  if (lo === 'tech:earned' || lo === 'tech:grid4' || lo === 'tech:max') return true;
  return /^tech:kit:([A-Z]\d@[123])([,+][A-Z]\d@[123])*$/.test(lo);
}

function skillsForJob(char: CharacterId, name: string, levelId: number): SkillState {
  if (char === 'tech' || name.startsWith('tech:')) return defaultSkills();
  const key = char === 'mage' && name === 'earned' ? 'earned-mage' : name;
  return loadout(key)(levelId);
}

const DEFAULT_LOADOUTS = (id: number): string[] =>
  id === 100 ? ['pts20', 'ult-str', 'ult-spd', 'ult-sta'] : ['none', 'earned'];

// ------------------------------------------------------------------ one run

interface Run {
  win: boolean;
  t: number;
  timeLeft: number;
  maxBodies: number;
  maxPen: number;
  /** Stamina lost to 大聲公 noise / to pushing over the run. */
  loudDrain: number;
  pushDrain: number;
  stepMs: number;
  shoves: number;
  angryHits: number;
  ults: number;
  endX: number;
  endZ: number;
  /** v0.7 bosses: times a boss yielded / bounced or bumped the player. */
  bossYields: number;
  bossHits: number;
}

function runLevel(levelId: number, skills: SkillState, seed: number, char: CharacterId = 'hero', loadoutName = 'earned'): Run {
  const level = LEVELS.find((l) => l.id === levelId)!;
  const sim = new Sim(level, modsForChar(char, skills, levelId, loadoutName), mulberry32(seed));
  const p = sim.player;
  let held = false;
  let heldT = 0;
  let blockedT = 0;
  let maxBodies = 0;
  let maxPen = 0;
  let shoves = 0;
  let angryHits = 0;
  let ults = 0;
  let bossYields = 0;
  let bossHits = 0;
  let steps = 0;
  // Progress tracking for the "unstick" behaviour a human would use.
  let bestZ = p.body.x; // best (most negative / doorward) X
  let stuckT = 0;
  let escapeT = 0;
  let escapeDir = 1;
  const t0 = performance.now();
  while (!sim.finished && steps < 200 * 60) {
    const b = p.body;
    if (b.x < bestZ - 0.12) {
      bestZ = b.x;
      stuckT = 0;
    } else {
      stuckT += DT;
    }
    // Bot: aim at the nearest open side door (−X) with a little weave; follow WIS path if shown.
    const bays = sim.openBays.length ? sim.openBays : openDoorBays(levelId);
    const bay = nearestDoorBay(b.z, bays);
    const wall = doorWallX();
    let dx = wall - b.x + Math.sin(sim.time * 1.7) * 0.2;
    let dz = bay - b.z;
    if (p.path.length > 1) {
      const q = p.path[Math.min(2, p.path.length - 1)];
      dx = q.x - b.x;
      dz = q.z - b.z;
    } else if (b.x > 0.9 && Math.abs(b.z - bay) > 0.9) {
      // Still on the far side: line up with the bay along Z first, then push left.
      dx = -0.35;
      dz = bay - b.z;
    }
    if (escapeT <= 0 && stuckT > 2) {
      escapeT = 0.7;
      escapeDir = Math.abs(b.z - bay) > 0.35 ? Math.sign(bay - b.z) || 1 : -escapeDir;
      stuckT = 0;
    }
    if (escapeT > 0) {
      escapeT -= DT;
      dx = -0.35;
      dz = escapeDir;
    }
    const l = Math.hypot(dx, dz) || 1;
    dx /= l;
    dz /= l;
    const blocked = p.pushing && Math.hypot(b.vx, b.vz) < 0.5;
    blockedT = blocked ? blockedT + DT : 0;
    if (!held && blocked && p.shoveCd <= 0 && p.stamina > p.staminaMax * 0.35) {
      held = true;
      heldT = 0;
    }
    if (held) {
      heldT += DT;
      if (heldT > 0.3) held = false;
    }
    const pm = sim.playerMods as PlayerMods;
    // Ults: fire when stuck for a moment (WIS: as soon as the crowd closes in).
    if (sim.time > 1.5) {
      const core = pm.techCore;
      const ultSpd = skills.ultSpd || core === 'spd';
      const ultStr = skills.ultStr || core === 'str';
      const ultSta = skills.ultSta || core === 'sta';
      if (ultSpd && blockedT > 0.25 && sim.tryUltimate('spd')) ults++;
      if (ultStr && blockedT > 0.25 && sim.tryUltimate('str')) ults++;
      if (ultSta && (blockedT > 0.1 || b.contacts > 0) && sim.tryUltimate('sta')) ults++;
    }
    // Tier-3 actives (v0.6.2): leap when jammed, second wind when low.
    if (sim.time > 1 && blockedT > 0.3 && sim.tryLeap()) blockedT = 0;
    // v0.7: a player who owns Second Wind fires it when the 衰仔王 closes in.
    const bratKing = sim.crowd.bosses().some((a) => a.kind === 'brat' && Math.hypot(a.body.x - b.x, a.body.z - b.z) < 1.3);
    if (p.stamina < p.staminaMax * 0.25 || bratKing) sim.trySecondWind();
    // v0.8 mage: cast counters on nearby specials/bosses; otherwise clear lanes when jammed.
    if (char === 'mage' && sim.time > 0.5) {
      const pm = sim.playerMods as import('../src/game/charactersDef').PlayerMods;
      const bar = pm.spellBar ?? [];
      // Nearest non-normal (prefer boss).
      let focus: { kind: string; d: number } | null = null;
      for (const a of sim.crowd.agents) {
        if (a.kind === 'normal') continue;
        const d = Math.hypot(a.body.x - b.x, a.body.z - b.z);
        if (d > (a.boss ? 4.0 : 3.0)) continue;
        const score = d - (a.boss ? 1.5 : 0);
        if (!focus || score < focus.d) focus = { kind: a.kind, d: score };
      }
      const counterFor = (kind: string): string[] => {
        if (kind === 'luggage') return ['w', 'wg', 'iw'];
        if (kind === 'couple') return ['iw', 'w', 'wg'];
        if (kind === 'squat' || kind === 'brat' || kind === 'family') return ['ig', 'g', 'wg'];
        if (kind === 'angry' || kind === 'loud' || kind === 'stench') return ['i', 'ig', 'iw'];
        return ['w', 'ig', 'i'];
      };
      const manaFull = p.mana >= p.manaMax * 0.75;
      const want = blockedT > 0.12 || !!focus || manaFull || b.contacts >= 1;
      if (want) {
        const prefer = focus ? counterFor(focus.kind) : ['w', 'ig', 'i'];
        const ordered = [
          ...prefer.flatMap((line) => bar.filter((id) => spellLineKey(id) === line)),
          ...bar.filter((id) => !prefer.includes(spellLineKey(id))),
        ];
        // Face the focus so directional spells land.
        if (focus) {
          for (const a of sim.crowd.agents) {
            if (a.kind !== focus.kind) continue;
            const d = Math.hypot(a.body.x - b.x, a.body.z - b.z);
            if (d > 4.0) continue;
            const len = d || 1;
            p.faceX = (a.body.x - b.x) / len;
            p.faceZ = (a.body.z - b.z) / len;
            break;
          }
        }
        for (const id of ordered) {
          if ((p.spellCd[id] ?? 0) > 0) continue;
          if (sim.tryAbility(id)) { blockedT = 0; break; }
        }
      }
    }
    if (char === 'tech' && sim.time > 0.5) {
      const actives = pm.techActives ?? [];
      if (p.stamina < p.staminaMax * 0.3) sim.tryAbility('K1');
      let near: string | null = null;
      let nearD = 99;
      for (const a of sim.crowd.agents) {
        if (a.kind === 'normal') continue;
        const d = Math.hypot(a.body.x - b.x, a.body.z - b.z);
        if (d < nearD && d < (a.boss ? 4 : 3)) { nearD = d; near = a.kind; }
      }
      const prefer = near === 'brat' ? ['D3', 'D5']
        : near === 'family' ? ['D4', 'D5']
        : near === 'stench' ? ['D5', 'K3']
        : near === 'loud' ? ['K3', 'D5']
        : ['D5', 'D3', 'D4'];
      if (blockedT > 0.2 || near) {
        for (const id of prefer) {
          if (!actives.includes(id) && id !== 'K3' && id !== 'K1') continue;
          if (id.startsWith('K') && !(pm.techConsumables ?? []).includes(id) && !p.consumables.includes(id)) continue;
          if (sim.tryAbility(id)) { blockedT = 0; break; }
        }
      }
    }
    const input: PlayerInput = { x: dx, z: -dz, mag: 1, shoveHeld: held };
    sim.step(DT, input);
    steps++;
    for (const e of sim.events) {
      if (e.t === 'shove') shoves++;
      else if (e.t === 'angryHit') angryHits++;
      else if (e.t === 'bossYield') bossYields++;
      else if (e.t === 'bossBounce') bossHits++;
      else if (e.t === 'cast' && process.env.SPELLCASTDBG) { (globalThis as any).__casts = ((globalThis as any).__casts||0)+1; (globalThis as any).__castIds = ((globalThis as any).__castIds||[]).concat([e.ability]); }
    }
    sim.events.length = 0;
    maxBodies = Math.max(maxBodies, sim.world.bodies.length);
    for (const bb of sim.world.bodies) {
      if (!Number.isFinite(bb.x) || !Number.isFinite(bb.z) || !Number.isFinite(bb.vx)) {
        throw new Error(`NaN body in level ${levelId} seed ${seed} at t=${sim.time.toFixed(2)}`);
      }
    }
    // Worst pairwise overlap ratio (sampled every 30 steps).
    if (steps % 30 === 0) {
      const bs = sim.world.bodies;
      for (let i = 0; i < bs.length; i++)
        for (let j = i + 1; j < bs.length; j++) {
          const a = bs[i];
          const c = bs[j];
          if (a.group && a.group === c.group) continue;
          // Huddled / frozen ghosts are disabled and do not collide.
          if (!a.enabled || !c.enabled) continue;
          // Tier 3 Hurdle / Leap deliberately let the player overlap luggage / squatters / kids.
          if (passes(a, c)) continue;
          const d = Math.hypot(a.x - c.x, a.z - c.z);
          const pen = (a.r + c.r - d) / (a.r + c.r);
          if (pen > maxPen) maxPen = pen;
        }
    }
  }
  const ms = performance.now() - t0;
  if (process.env.DUMP && sim.result !== 'win') {
    const b = p.body;
    const lines = sim.crowd.agents
      .filter((a) => Math.hypot(a.body.x - b.x, a.body.z - b.z) < 1.4)
      .map((a) => `${a.kind[0]}${a.mode[0]} d=(${(a.body.x - b.x).toFixed(2)},${(a.body.z - b.z).toFixed(2)}) home=(${(a.homeX - a.body.x).toFixed(2)},${(a.homeZ - a.body.z).toFixed(2)})`);
    console.error(`L${levelId} seed ${seed} stuck at (${b.x.toFixed(2)},${b.z.toFixed(2)}) st=${p.stamina.toFixed(0)} winded=${p.winded} boarders=${sim.crowd.agents.filter((a) => a.mode === 'boarder').length}\n  ${lines.join('\n  ')}`);
  }
  return {
    win: sim.result === 'win',
    t: sim.time,
    timeLeft: sim.timeLeft,
    maxBodies,
    maxPen,
    stepMs: ms / Math.max(1, steps),
    shoves,
    angryHits,
    ults,
    endX: p.body.x,
    endZ: p.body.z,
    loudDrain: p.stats.loudDrain,
    pushDrain: p.stats.pushDrain,
    bossYields,
    bossHits,
  };
}


// ------------------------------------------------------------------ v0.6.2 Tier-3 counter tests

const sk = (str: number, spd: number, sta: number): SkillState => ({ ...defaultSkills(), str, spd, sta });

/** A sim with an empty car (no riders / boarders, no timer) for scripted micro-scenarios. */
function emptySim(skills: SkillState, seed = 7): Sim {
  const lv = { ...LEVELS.find((l) => l.id === 1)! };
  const sim = new Sim(lv, modifiersFromSkills(skills), mulberry32(seed));
  for (const a of sim.crowd.agents) {
    sim.world.remove(a.body);
    if (a.caseBody) sim.world.remove(a.caseBody);
  }
  sim.crowd.agents.length = 0;
  sim.crowd.byBody.clear();
  sim.crowd.boardBudget = 0;
  sim.ambient = true;
  sim.world.rebuildGrid();
  return sim;
}
function place(sim: Sim, x: number, z: number): void {
  const b = sim.player.body;
  b.x = b.px = x;
  b.z = b.pz = z;
  b.vx = b.vz = 0;
}
function spawn(sim: Sim, kind: PassengerKind, x: number, z: number): Agent[] {
  const made = sim.crowd.spawnGroup(kind, x, z, 'rider', 0.05);
  sim.world.rebuildGrid();
  return made;
}
const LEFT: PlayerInput = { x: -1, z: 0, mag: 1, shoveHeld: false };
const NO_MOVE: PlayerInput = { x: 0, z: 0, mag: 0, shoveHeld: false };
/** Walk toward −X; seconds until the player passes `goalX` (cap 8 s). */
function timeToX(sim: Sim, goalX: number, each?: (s: Sim) => void): number {
  for (let i = 0; i < 8 * 60; i++) {
    each?.(sim);
    sim.step(DT, LEFT);
    if (sim.player.body.x < goalX) return sim.time;
  }
  return 8;
}

interface CounterResult { name: string; ok: boolean; detail: string }

function counterTests(): CounterResult[] {
  const out: CounterResult[] = [];
  const push = (name: string, ok: boolean, detail: string) => out.push({ name, ok, detail });

  // SPD 40 跨行李 Hurdle — a wall of luggage across the aisle at x = 0.
  {
    const run = (spd: number) => {
      const s = emptySim(sk(0, spd, 0));
      place(s, 1.3, 0);
      for (const z of [-0.55, 0, 0.55]) spawn(s, 'luggage', 0, z);
      return { t: timeToX(s, -1.2), hops: s.player.stats.hops };
    };
    const off = run(39);
    const on = run(40);
    push('Hurdle (luggage)', on.t < off.t * 0.8 && on.hops > 0, `t ${off.t.toFixed(2)}s → ${on.t.toFixed(2)}s, hops=${on.hops}`);
  }
  // SPD 50 飛身 Leap — squatters across the aisle; leap at x ≈ 0.7.
  {
    const run = (spd: number) => {
      const s = emptySim(sk(0, spd, 0));
      place(s, 1.3, 0);
      const sq = [-0.6, 0, 0.6].flatMap((z) => spawn(s, 'squat', 0, z));
      // Pin the wall down. A walking squatter would stroll off and the leap would not be the thing being measured.
      for (const a of sq) {
        a.planted = true;
        a.homeX = a.body.x;
        a.homeZ = a.body.z;
      }
      let overlapped = false;
      const t = timeToX(s, -1.2, (ss) => {
        if (ss.player.body.x < 0.75) ss.tryLeap();
        const b = ss.player.body;
        for (const a of sq) if (Math.hypot(a.body.x - b.x, a.body.z - b.z) < (a.body.r + b.r) * 0.6) overlapped = true;
      });
      return { t, overlapped };
    };
    const off = run(49);
    const on = run(50);
    push('Leap (squat)', on.t < off.t * 0.8 && on.overlapped, `t ${off.t.toFixed(2)}s → ${on.t.toFixed(2)}s, passed-over=${on.overlapped}`);
  }
  // 踎低客 walks, then plants into the heaviest special body. The king does not get that lighter walk mass.
  {
    const S = TUNING.types.squat;
    const s = emptySim(sk(0, 0, 0), 4);
    const a = spawn(s, 'squat', 0, 0)[0];
    s.step(DT, NO_MOVE);
    const walking = !a.planted && Math.abs(a.body.mass - S.walkMass) < 1e-6 && Math.abs(a.body.damping - S.walkDamping) < 1e-6;
    let steps = 0;
    for (; steps < 240 && !a.planted; steps++) s.step(DT, NO_MOVE);
    const planted = a.planted && Math.abs(a.body.mass - S.plantMass) < 1e-6 && Math.abs(a.body.damping - S.plantDamping) < 1e-6;
    a.body.x += S.uproot + 0.1;
    s.step(DT, NO_MOVE);
    const uprooted = !a.planted && Math.abs(a.body.mass - S.walkMass) < 1e-6;
    const kingSim = emptySim(sk(0, 0, 0), 5);
    kingSim.crowd.spawnBoss('squat', 0, 0);
    const king = kingSim.crowd.bosses()[0];
    const kingMass = king.body.mass;
    const kingDamp = king.body.damping;
    for (let i = 0; i < 30; i++) kingSim.step(DT, NO_MOVE);
    const expect = Math.max(1.3, PASSENGER_DEFS.squat.mass) * (1 + (TUNING.boss.massMul - 1));
    const kingOk = king.planted && Math.abs(kingMass - expect) < 1e-6 && king.body.mass === kingMass && king.body.damping === kingDamp && kingDamp === PASSENGER_DEFS.squat.damping;
    const nudge = (kind: PassengerKind, prep: (ag: Agent, sim: Sim) => void) => {
      const sim = emptySim(sk(0, 0, 0), 11);
      const ag = spawn(sim, kind, 0, 0)[0];
      if (ag.caseBody) {
        sim.world.remove(ag.caseBody);
        ag.caseBody = null;
      }
      prep(ag, sim);
      sim.step(DT, NO_MOVE);
      const x0 = ag.body.x;
      applyImpulse(ag.body, -2.4, 0);
      for (let i = 0; i < 25; i++) sim.step(DT, NO_MOVE);
      return Math.abs(ag.body.x - x0);
    };
    const plantedDisp = nudge('squat', (ag) => {
      ag.planted = true;
      ag.homeX = ag.body.x;
      ag.homeZ = ag.body.z;
    });
    const walkDisp = nudge('squat', (ag) => {
      ag.planted = false;
      ag.plantArm = 0;
      ag.strollX = ag.body.x;
      ag.strollZ = ag.body.z + 1.6;
    });
    const lugDisp = nudge('luggage', () => {});
    const angryDisp = nudge('angry', () => {});
    const hardest = plantedDisp < lugDisp && plantedDisp < angryDisp && plantedDisp < walkDisp;
    push(
      'Squat walks then plants',
      walking && planted && uprooted && steps > 5 && kingOk && hardest,
      `walk=${walking} plant after ${steps} steps uproot=${uprooted}; king mass ${kingMass.toFixed(2)} damp ${kingDamp}; disp plant ${plantedDisp.toFixed(3)} < walk ${walkDisp.toFixed(3)} / case-owner ${lugDisp.toFixed(3)} / angry ${angryDisp.toFixed(3)}`,
    );
  }
  // SPD 50 Leap also clears family kids (they're PASS_KID while airborne).
  {
    const s = emptySim(sk(0, 50, 0));
    place(s, 0.5, 0);
    const fam = spawn(s, 'family', -0.2, 0);
    const kid = fam.find((a) => a.isKid);
    s.tryLeap();
    const b = s.player.body;
    const ok = !!kid && (b.passMask & kid.body.passTag) !== 0;
    push('Leap (family kids)', ok, `kid passTag=${kid?.body.passTag} playerMask=${b.passMask}`);
  }
  // SPD 60 穿插 Thread — a couple holding hands across the aisle (link along Z).
  {
    const run = (spd: number) => {
      const s = emptySim(sk(0, spd, 0));
      place(s, 1.3, 0);
      const c = spawn(s, 'couple', 0, 0);
      // rotate the pair so the link spans Z across the player's path
      if (c.length === 2) {
        c[0].body.x = c[0].homeX = 0; c[0].body.z = c[0].homeZ = -0.24;
        c[1].body.x = c[1].homeX = 0; c[1].body.z = c[1].homeZ = 0.24;
      }
      // brace the pair with commuters above/below so going around is costly.
      for (const z of [-0.72, 0.72, -1.18, 1.18]) spawn(s, 'normal', 0, z);
      // v0.7: measure Thread directly — the pair lets go and steps apart for you. (With the
      // seed-deterministic agent ids the old time-to-cross measure was dominated by wander luck.)
      let gap = 0;
      const t = timeToX(s, -1.2, (q) => {
        q.player.body.z = Math.max(-0.2, Math.min(0.2, q.player.body.z));
        if (c.length === 2 && q.player.body.x > -0.4) gap = Math.max(gap, Math.abs(c[0].body.z - c[1].body.z));
      });
      return { t, gap };
    };
    const off = run(59);
    const on = run(60);
    push('Thread (couple)', on.gap > off.gap + 0.15 && on.t <= off.t + 0.05, `pair opens ${off.gap.toFixed(2)}m → ${on.gap.toFixed(2)}m, cross ${off.t.toFixed(2)}s → ${on.t.toFixed(2)}s`);
  }
  // STR 40 拆散情侶 Split — a shove on a couple breaks their link.
  {
    const run = (str: number) => {
      const s = emptySim(sk(str, 0, 0));
      place(s, 0.62, 0);
      const c = spawn(s, 'couple', -0.15, 0);
      s.player.faceX = -1; s.player.faceZ = 0;
      s.step(DT, { x: 0, z: 0, mag: 0, shoveHeld: true });
      s.step(DT, { x: 0, z: 0, mag: 0, shoveHeld: false });
      for (let i = 0; i < 90; i++) s.step(DT, { x: 0, z: 0, mag: 0, shoveHeld: false });
      const d = c.length === 2 ? Math.hypot(c[0].body.x - c[1].body.x, c[0].body.z - c[1].body.z) : 0;
      return { split: c.length === 2 && s.crowd.isSplit(c[0]), d };
    };
    const off = run(39);
    const on = run(40);
    push('Split (couple)', on.split && !off.split && on.d > off.d, `split ${off.split}→${on.split}, gap ${off.d.toFixed(2)}→${on.d.toFixed(2)}m`);
  }
  // STR 50 震地 Ground Pound — full-charge shove; luggage BEHIND the player (outside the cone).
  {
    const run = (str: number) => {
      const s = emptySim(sk(str, 0, 0));
      place(s, 0, 0);
      const lug = spawn(s, 'luggage', 0.75, 0)[0];
      const cb = lug.caseBody!;
      const x0 = cb.x, z0 = cb.z, ox = lug.body.x, oz = lug.body.z;
      s.player.faceX = -1; s.player.faceZ = 0;
      for (let i = 0; i < 70; i++) s.step(DT, { x: -1, z: 0, mag: 0.05, shoveHeld: true });
      s.step(DT, { x: 0, z: 0, mag: 0, shoveHeld: false });
      for (let i = 0; i < 20; i++) s.step(DT, { x: 0, z: 0, mag: 0, shoveHeld: false });
      return Math.max(Math.hypot(cb.x - x0, cb.z - z0), Math.hypot(lug.body.x - ox, lug.body.z - oz));
    };
    const off = run(49);
    const on = run(50);
    push('Ground Pound (luggage)', on > off + 0.08, `luggage moved ${off.toFixed(2)}m → ${on.toFixed(2)}m`);
  }
  // STR 60 頂硬上 Stand Firm — an angry man shoves; measure the player's knockback.
  {
    const run = (str: number) => {
      const s = emptySim(sk(str, 0, 0));
      place(s, 0, 0);
      spawn(s, 'angry', 0.55, 0);
      let hit = -1;
      let maxD = 0;
      for (let i = 0; i < 6 * 60; i++) {
        s.step(DT, { x: 0, z: 0, mag: 0, shoveHeld: false });
        if (hit < 0 && s.events.some((e) => e.t === 'angryHit')) hit = i;
        s.events.length = 0;
        if (hit >= 0) maxD = Math.max(maxD, Math.hypot(s.player.body.x, s.player.body.z));
        if (hit >= 0 && i > hit + 40) break;
      }
      return { maxD, hit: hit >= 0, stun: s.player.stunT };
    };
    const off = run(59);
    const on = run(60);
    push('Stand Firm (angry)', off.hit && on.hit && on.maxD < off.maxD * 0.5, `knockback ${off.maxD.toFixed(2)}m → ${on.maxD.toFixed(2)}m`);
  }
  // STA 40 忍臭 Hold Breath — walk past a stench passenger.
  {
    const run = (sta: number) => {
      const s = emptySim(sk(0, 0, sta));
      place(s, 1.3, 0);
      spawn(s, 'stench', 0.2, 0.62);
      return timeToX(s, -1.2);
    };
    const off = run(39);
    const on = run(40);
    push('Hold Breath (stench)', on < off * 0.95, `t ${off.toFixed(2)}s → ${on.toFixed(2)}s`);
  }
  // STA 50 回魂 Second Wind — brats nearby get knocked away and dazed.
  {
    const s = emptySim(sk(0, 0, 50));
    place(s, 0, 0);
    const brats = [spawn(s, 'brat', 0.45, 0)[0], spawn(s, 'brat', -0.4, 0.3)[0]];
    s.player.stamina = 10;
    const d0 = brats.map((a) => Math.hypot(a.body.x, a.body.z));
    const ok1 = s.trySecondWind();
    for (let i = 0; i < 30; i++) s.step(DT, { x: 0, z: 0, mag: 0, shoveHeld: false });
    const d1 = brats.map((a) => Math.hypot(a.body.x - s.player.body.x, a.body.z - s.player.body.z));
    const dazed = brats.every((a) => a.dazedUntil > s.time);
    const ok = ok1 && dazed && d1[0] > d0[0] && s.player.stamina > 40 && s.player.stats.shakeOffs === 2;
    push('Second Wind (brat)', ok, `stamina 10→${s.player.stamina.toFixed(0)}, brats ${d0.map((d) => d.toFixed(2)).join('/')}→${d1.map((d) => d.toFixed(2)).join('/')}m, dazed=${dazed}`);
  }
  // STA 60 好脾氣 Unbothered — push into a family for 2 s; compare stamina spent.
  {
    const run = (sta: number) => {
      const s = emptySim(sk(0, 0, sta));
      place(s, 0.6, 0);
      spawn(s, 'family', 0, 0);
      spawn(s, 'family', -0.2, 0.55);
      spawn(s, 'family', -0.2, -0.55);
      for (let i = 0; i < 120; i++) s.step(DT, LEFT);
      return { spent: s.player.stats.pushDrain, x: s.player.body.x };
    };
    const off = run(59);
    const on = run(60);
    push('Unbothered (family)', off.spent > 0.5 && on.spent < off.spent * 0.5, `stamina spent ${off.spent.toFixed(1)} → ${on.spent.toFixed(1)}; x ${off.x.toFixed(2)} → ${on.x.toFixed(2)}`);
  }
  // 大聲公 Loudmouth — stand still 3 s at distance d from one (fresh 100-stamina player).
  {
    const IDLE: PlayerInput = { x: 0, z: 0, mag: 0, shoveHeld: false };
    const run = (d: number, sta = 0) => {
      const s = emptySim(sk(0, 0, sta));
      spawn(s, 'loud', 0, 0);
      place(s, d, 0);
      const start = s.player.stamina;
      let peak = 0;
      for (let i = 0; i < 180; i++) {
        s.step(DT, IDLE);
        peak = Math.max(peak, s.player.noiseDrain);
      }
      return { lost: start - s.player.stamina, drained: s.player.stats.loudDrain, peak, winded: s.player.winded };
    };
    const near = run(0.6);
    const far = run(TUNING.types.loud.radius + 0.5);
    push(
      'Loudmouth inside radius',
      near.lost > 35 && near.lost < 90 && !near.winded,
      `3 s at 0.6 m: −${near.lost.toFixed(0)} of 100 stamina (drain ${near.peak.toFixed(1)}/s), winded=${near.winded}`,
    );
    push('Loudmouth outside radius', far.lost < 0.5 && far.drained === 0, `3 s at ${(TUNING.types.loud.radius + 0.5).toFixed(1)} m: −${far.lost.toFixed(1)}, noise drain ${far.drained.toFixed(1)}`);
    const off = run(0.6, 59);
    const on = run(0.6, 60);
    push(
      'Unbothered (loudmouth)',
      off.drained > 10 && on.drained < off.drained * 0.4,
      `noise drained ${off.drained.toFixed(1)} → ${on.drained.toFixed(1)} (−${Math.round((1 - on.drained / off.drained) * 100)}%)`,
    );
  }
  {
    // v0.6.3 repo rename: pre-rename save keys migrate to `exit-rush…` keys.
    // Legacy key from pre-rename builds (built from parts; no literal old name in source).
    const legacy = ['hk', ['m', 't', 'r'].join(''), 'exit-rush'].join('-');
    const fake = (init: Record<string, string>): KeyValueStore & { m: Map<string, string> } => {
      const m = new Map(Object.entries(init));
      return {
        m,
        get length() { return m.size; },
        key: (i) => [...m.keys()][i] ?? null,
        getItem: (k) => m.get(k) ?? null,
        setItem: (k, v) => void m.set(k, v),
        removeItem: (k) => void m.delete(k),
      };
    };
    const a = fake({ [`${legacy}-v1`]: '{"version":1,"highestCleared":12}', [`${legacy}-settings`]: 'x', other: 'keep' });
    const movedA = migrateLegacyKeys(a);
    const okA = a.m.get(SAVE_KEY) === '{"version":1,"highestCleared":12}' && a.m.get('exit-rush-settings') === 'x'
      && a.m.get('other') === 'keep' && ![...a.m.keys()].some((k) => k.startsWith(legacy));
    const b = fake({ [`${legacy}-v1`]: 'old', [SAVE_KEY]: 'new' });
    migrateLegacyKeys(b);
    const okB = b.m.get(SAVE_KEY) === 'new' && !b.m.has(`${legacy}-v1`);
    const c = fake({ [SAVE_KEY]: 'new' });
    const okC = migrateLegacyKeys(c).length === 0 && c.m.get(SAVE_KEY) === 'new';
    push('Save key migration', okA && okB && okC, `moved [${movedA.join(', ')}]; new key wins=${okB}; no-op=${okC}`);
  }
  {
    // Front-loaded SP: 3★→1, 6★→2, 10★→3, 15★→4, 22★→5, 30★→6, +12/SP thereafter (100★→11, 150★→16).
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    const rate = earnedFrom(ids(2)) === 0 && earnedFrom(ids(3)) === 1 && earnedFrom(ids(6)) === 2
      && earnedFrom(ids(10)) === 3 && earnedFrom(ids(15)) === 4 && earnedFrom(ids(30)) === 6 && earnedFrom(ids(100)) === 11;
    // 5 clears (1★ each = 5★) → 1 SP. Skills costing 9 over-spend → full refund to 1 SP + notice.
    const old = normalizeSave({ version: 1, cleared: ids(5), skills: { str: 60, spd: 15, sta: 14, ultStr: true, ultSpd: false, ultSta: false, points: 0 } } as unknown as Partial<SaveData>);
    const okOld = old.skills.points === 1 && spentPoints(old.skills) === 0 && old.respecNotice && old.activeLoadout === 0 && old.loadouts.length === 3;
    // 10 clears (10★) → 3 SP. Skills at 20 and 10 cost 3 → 0 spare (exact).
    const fit = normalizeSave({ version: 1, cleared: ids(10), skills: { str: 20, spd: 10, sta: 0, ultStr: false, ultSpd: false, ultSta: false, points: 90 } } as unknown as Partial<SaveData>);
    const okFit = fit.skills.str === 20 && fit.skills.spd === 10 && fit.skills.points === 0 && !fit.respecNotice && fit.loadouts[0].str === 20;
    const oneTap = spendPoint({ ...defaultSkills(), points: 1, str: 0 }, 'str');
    const okTap = oneTap.str === 10 && oneTap.points === 0;
    push('SP economy + migration', rate && okOld && okFit && okTap, `3★=1 SP; 15★=4; 100→11; over-spent refund notice=${old.respecNotice}; 10 clears keep 20/10 spare ${fit.skills.points}; one tap str=${oneTap.str}`);
    // 150 clears → 16 SP. Six taps fill speed, seventh ultimate, eighth strength → 8 spare.
    const sv = normalizeSave({ version: 1, cleared: ids(150) } as Partial<SaveData>);
    for (let i = 0; i < 6; i++) sv.skills = spendPoint(sv.skills, 'spd');
    sv.skills = spendPoint(sv.skills, 'spd');
    sv.skills = spendPoint(sv.skills, 'str');
    const spent = spentPoints(sv.skills);
    const filled = sv.skills.spd === 60 && sv.skills.ultSpd && sv.skills.str === 10 && sv.skills.points === 8;
    resetActiveLoadout(sv);
    const okReset = spent === 8 && filled && sv.skills.points === earnedPoints(sv) && sv.skills.points === 16 && !sv.skills.ultSpd && sv.skills.spd === 0;
    push('Respec (reset)', okReset, `spent ${spent} (6 speed + ult + 1 strength) → refund to ${sv.skills.points}/${earnedPoints(sv)}`);
    // Loadouts: 4 speed then 5 stamina on other build. 150→16 SP; after 4 spd spare=12; other 5 sta → 11; empty keeps 16.
    for (let i = 0; i < 4; i++) sv.skills = spendPoint(sv.skills, 'spd');
    switchLoadout(sv, 1);
    for (let i = 0; i < 5; i++) sv.skills = spendPoint(sv.skills, 'sta');
    const m2 = modifiersFromSkills(sv.skills);
    switchLoadout(sv, 0);
    const m1 = modifiersFromSkills(sv.skills);
    const back = sv.skills.spd === 40 && sv.skills.sta === 0 && sv.skills.points === 12 && sv.loadouts[1].sta === 50;
    const differ = JSON.stringify(m1) !== JSON.stringify(m2);
    push('Loadout switch', back && differ && sv.activeLoadout === 0, `slot1 speed 40 (+${sv.skills.points} spare) ↔ slot2 stamina 50; modifiers differ=${differ}`);
    const re = normalizeSave(JSON.parse(JSON.stringify(sv)) as Partial<SaveData>);
    push('Loadout save round-trip', re.loadouts[1].sta === 50 && re.skills.spd === 40 && re.loadouts[2].points === 16, `slots ${re.loadouts.map((l) => `${l.str}/${l.spd}/${l.sta}+${l.points}`).join(' | ')}`);
  }

  // ---------------------------------------------------------------- v0.7 bosses
  {
    const want: Record<number, string> = { 20: 'luggage', 30: 'stench', 40: 'squat', 50: 'family', 60: 'brat', 70: 'couple', 80: 'angry', 90: 'loud' };
    let ok = true;
    const bad: string[] = [];
    for (const [id, kind] of Object.entries(want)) {
      const lv = LEVELS.find((l) => l.id === +id)!;
      if (lv.boss?.length !== 1 || lv.boss[0] !== kind || lv.exam) { ok = false; bad.push(id); }
      const sim = new Sim(lv, modifiersFromSkills(defaultSkills()), mulberry32(3));
      const bs = sim.crowd.bosses();
      const def = PASSENGER_DEFS[kind as PassengerKind];
      if (bs.length !== (kind === 'couple' ? 2 : 1) || bs.some((a) => a.body.r < def.radius * 1.3 || a.body.mass < def.mass * 2 || a.scale / (def.scale ?? 1) < 1.5)) { ok = false; bad.push(`${id}:spawn`); }
    }
    const fin = LEVELS.find((l) => l.id === 100)!;
    const finSim = new Sim(fin, modifiersFromSkills(defaultSkills()), mulberry32(3));
    const finKinds = new Set(finSim.crowd.bosses().map((a) => a.boss!.kind));
    if (finKinds.size !== 8) { ok = false; bad.push(`100:${finKinds.size}`); }
    const plain = LEVELS.filter((l) => l.boss && l.id % 10 !== 0);
    if (plain.length) { ok = false; bad.push('stray'); }
    push('Boss levels 20–90 + L100', ok, ok ? '8 kings L20–L90 (exam replaced), all 8 at L100, 1.5×+ size / 2×+ mass' : `bad: ${bad.join(',')}`);
  }
  {
    // Stubbornness: leaning on the 踎低王 wears him down until he yields (steps aside), then he regains resolve.
    const s = emptySim(sk(0, 0, 0));
    s.crowd.spawnBoss('squat', -0.5, 0);
    const boss = s.crowd.bosses()[0];
    place(s, -0.5 + boss.body.r + s.player.body.r + 0.02, 0);
    let yieldT = -1;
    for (let i = 0; i < 9 * 60 && yieldT < 0; i++) {
      // Head-on: hold the player on his line (in a real car the crowd fills the side gaps).
      s.player.body.z = 0;
      s.player.body.vz = 0;
      s.step(DT, LEFT);
      for (const e of s.events) if (e.t === 'bossYield') yieldT = s.time;
      s.events.length = 0;
    }
    const moved = Math.hypot(boss.homeX - boss.originX, boss.homeZ - boss.originZ);
    for (let i = 0; i < 6 * 60; i++) s.step(DT, NO_MOVE);
    const back = Math.hypot(boss.homeX - boss.originX, boss.homeZ - boss.originZ);
    const regen = boss.boss!.stub;
    push('Boss stubbornness → yield', yieldT > 0 && yieldT < 7 && moved > 0.8 && back < 1e-6 && regen > 0.05, `yield at ${yieldT.toFixed(2)}s, stepped aside ${moved.toFixed(2)}m, back home, stub regen → ${regen.toFixed(2)}`);
  }
  {
    // 行李箱大王: his giant case bounces you back — Hurdle (SPD 40) hops it instead.
    const run = (spd: number) => {
      const s = emptySim(sk(0, spd, 0));
      s.crowd.spawnBoss('luggage', -0.9, 0.7);
      const c = s.crowd.bosses()[0].caseBody!;
      place(s, 0.6, c.z);
      let bounces = 0;
      let past = 6;
      const cz = c.z;
      for (let i = 0; i < 6 * 60; i++) {
        s.player.body.z = cz;
        s.player.body.vz = 0;
        s.step(DT, LEFT);
        for (const e of s.events) if (e.t === 'bossBounce') bounces++;
        s.events.length = 0;
        if (s.player.body.x < c.x - c.r - 0.3) { past = s.time; break; }
      }
      return { bounces, past, r: c.r };
    };
    const off = run(39);
    const on = run(40);
    push('Hurdle vs Suitcase King', off.bounces > 0 && on.bounces === 0 && on.past < off.past, `case r=${off.r.toFixed(2)}m · bounces ${off.bounces} → ${on.bounces}, past the case ${off.past.toFixed(2)}s → ${on.past.toFixed(2)}s`);
  }
  {
    // 黏身情侶王: the royal hand-hold is a rope you can't walk through — Thread (SPD 60) slips it.
    const run = (spd: number) => {
      const s = emptySim(sk(0, spd, 0));
      s.crowd.spawnBoss('couple', -0.6, 0);
      place(s, 0.3, 0);
      for (let i = 0; i < 1.6 * 60; i++) s.step(DT, LEFT);
      return s.player.body.x;
    };
    const off = run(59);
    const on = run(60);
    push('Thread vs Couple Royals', off > -0.45 && on < -0.8, `x after 1.6s: no Thread ${off.toFixed(2)} (held at the hand-hold) → Thread ${on.toFixed(2)}`);
  }
  {
    // 嬲嬲豬王: his charge-shove cuts through generic resist; Stand Firm (STR 60) still holds.
    const run = (str: number) => {
      const s = emptySim(sk(str, 0, 0));
      s.crowd.spawnBoss('angry', -0.4, 0);
      place(s, 0.45, 0);
      let power = 0;
      let stun = 0;
      for (let i = 0; i < 4 * 60; i++) {
        s.step(DT, NO_MOVE);
        for (const e of s.events) if (e.t === 'angryHit') power = Math.max(power, e.power);
        stun = Math.max(stun, s.player.stunT);
        s.events.length = 0;
      }
      return { power, stun };
    };
    const off = run(59);
    const on = run(60);
    push('Stand Firm vs Hog King', off.power > 0 && on.power < off.power * 0.6 && on.stun < off.stun * 0.5, `shove ${off.power.toFixed(2)} → ${on.power.toFixed(2)}, stun ${off.stun.toFixed(2)}s → ${on.stun.toFixed(2)}s`);
  }
  {
    // 衰仔王: Second Wind (STA 50) dazes him (no dashes); 大聲公王's noise zone is ~boss-size wide.
    const s = emptySim(sk(0, 0, 50));
    s.crowd.spawnBoss('brat', -0.3, 0);
    const brat = s.crowd.bosses()[0];
    place(s, 0.4, 0);
    s.step(DT, NO_MOVE);
    const fired = s.trySecondWind();
    const dazed = brat.dazedUntil > s.time;
    const l = emptySim(sk(0, 0, 0));
    l.crowd.spawnBoss('loud', 0, 0);
    const R = TUNING.types.loud.radius;
    const far = l.crowd.noiseAt(R * 1.5, 0);
    push('Second Wind / Loud King', fired && dazed && far > 0, `brat king dazed=${dazed}; loud king noise at ${(R * 1.5).toFixed(2)}m = ${far.toFixed(2)} (normal loudmouth: 0)`);
  }
  {
    // Save: seenBosses (cutscene shown in full only once) survives normalisation, junk filtered.
    const n = normalizeSave({ version: 1, seenBosses: [20, 20, 30, 'x', 101, 0, 2.5] } as unknown as SaveData);
    push('Save seenBosses', JSON.stringify(n.seenBosses) === '[20,30]', `normalised → ${JSON.stringify(n.seenBosses)}`);
  }

  return out;
}

// ------------------------------------------------------------------ workers

interface Job {
  level: number;
  loadout: string;
  seed: number;
  char: CharacterId;
}
interface JobResult extends Job {
  run: Run;
}

if (!isMainThread) {
  const jobs = workerData as Job[];
  const out: JobResult[] = jobs.map((j) => ({
    ...j,
    run: runLevel(j.level, skillsForJob(j.char ?? 'hero', j.loadout, j.level), j.seed, j.char ?? 'hero', j.loadout),
  }));
  parentPort!.postMessage(out);
} else {
  void main();
}

function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const f1 = (x: number, w = 5): string => (Number.isNaN(x) ? '-' : x.toFixed(1)).padStart(w);

/** Target win-rate band for (level, loadout) — reported only. */
function target(level: number, loadout: string): [number, number] | null {
  if (level === 100) {
    if (loadout.startsWith('ult-')) return [0.3, 0.5];
    if (loadout === 'pts20') return [0, 0.05];
    return null;
  }
  if (loadout !== 'earned') return null;
  if (level <= 5) return [0.95, 1];
  if (level <= 15) return [0.75, 0.9];
  if (level <= 30) return [0.55, 0.75];
  if (level <= 60) return [0.5, 0.7];
  return [0.35, 0.6];
}


function skillDripAndGearFaceTests(): string[] {
  const fail: string[] = [];
  const eq = (name: string, ok: boolean, detail = '') => { if (!ok) fail.push(detail ? `${name}: ${detail}` : name); };
  // Star SP has no clear-count drip ladder.
  eq('drip 0 → null', skillPointDrip(0) === null);
  eq('drip 3 → null', skillPointDrip(3) === null);
  eq('drip 5 → null', skillPointDrip(5) === null);
  eq('drip 7 → null', skillPointDrip(7) === null);
  eq('drip 100 → null', skillPointDrip(100) === null);
  eq('drip 101 → null', skillPointDrip(101) === null);
  void LEVELS_PER_SKILL_POINT;
  eq('G1 tile icon is gloves not shop/bag', itemIcon('G1') === 'it_hydro');
  return fail;
}

function entitlementGrantTests(): string[] {
  const fail: string[] = [];
  const check = (label: string, ids: string[], exp: { mage: boolean; tech: boolean; noAds: boolean }) => {
    const g = grantsForProductIds(ids);
    if (g.mage !== exp.mage || g.tech !== exp.tech || g.noAds !== exp.noAds) {
      fail.push(`${label}: got ${JSON.stringify(g)} want ${JSON.stringify(exp)}`);
    }
  };
  check('mage product', ['exitrush.char.mage'], { mage: true, tech: false, noAds: true });
  check('tech product', ['exitrush.char.tech'], { mage: false, tech: true, noAds: true });
  check('pack', ['exitrush.pack.chars'], { mage: true, tech: true, noAds: true });
  check('noads only', ['exitrush.noads'], { mage: false, tech: false, noAds: true });
  check('empty', [], { mage: false, tech: false, noAds: false });
  return fail;
}

function levelLockTests(): string[] {
  const fail: string[] = [];
  const eq = (name: string, ok: boolean) => { if (!ok) fail.push(name); };
  const save = (who: 'hero' | 'mage' | 'tech', cleared: number[], highest = cleared.length ? Math.max(...cleared) : 0) => ({
    character: who,
    cleared,
    highestCleared: highest,
    progress: {
      hero: { cleared: who === 'hero' ? cleared : [], clears: {}, highestCleared: who === 'hero' ? highest : 0, seenBosses: [] },
      mage: { cleared: who === 'mage' ? cleared : [], clears: {}, highestCleared: who === 'mage' ? highest : 0, seenBosses: [] },
      tech: { cleared: who === 'tech' ? cleared : [], clears: {}, highestCleared: who === 'tech' ? highest : 0, seenBosses: [] },
    },
  }) as unknown as SaveData;
  const fresh = save('hero', []);
  eq('L1 open', isLevelUnlocked(fresh, 1));
  eq('L2 shut at 0', !isLevelUnlocked(fresh, 2));
  eq('L50 shut at 0', !isLevelUnlocked(fresh, 50));
  eq('L100 shut at 0', !isLevelUnlocked(fresh, 100));
  const one = save('hero', [1]);
  eq('L2 after L1', isLevelUnlocked(one, 2));
  eq('L3 still shut', !isLevelUnlocked(one, 3));
  const mid = save('hero', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  eq('L11 open', isLevelUnlocked(mid, 11));
  eq('L12 shut', !isLevelUnlocked(mid, 12));
  eq('L100 needs 99', !isLevelUnlocked(mid, 100));
  const fin = save('mage', Array.from({ length: 99 }, (_, i) => i + 1));
  eq('L100 after 99', isLevelUnlocked(fin, 100));
  const split = save('mage', []);
  split.progress.hero = { cleared: [1, 2, 3, 4, 5], clears: {}, highestCleared: 5, seenBosses: [] };
  eq('other character does not unlock', !isLevelUnlocked(split, 2) && isLevelUnlocked(split, 1));
  return fail;
}

async function main(): Promise<void> {
  const lockFail = levelLockTests();
  if (lockFail.length) {
    console.error(lockFail.join('\n'));
    console.error(`${lockFail.length} level lock test(s) failed`);
    process.exit(1);
  }
  console.log('level lock tests ok');
  const dripFail = skillDripAndGearFaceTests();
  if (dripFail.length) {
    console.error(dripFail.join('\n'));
    console.error(`${dripFail.length} skill drip / gear face test(s) failed`);
    process.exit(1);
  }
  console.log('skill drip / gear face tests ok');
  const grantFail = entitlementGrantTests();
  if (grantFail.length) {
    console.error(grantFail.join('\n'));
    console.error(`${grantFail.length} entitlement grant test(s) failed`);
    process.exit(1);
  }
  console.log('entitlement grant tests ok');
  const kitFail = techKitSelfTest();
  if (kitFail.length) {
    console.error(kitFail.join('\n'));
    console.error(`${kitFail.length} tech kit self-test(s) failed`);
    process.exit(1);
  }
  console.log('tech kit self-test ok');
  const RUNS = Number(process.env.RUNS ?? process.env.SEEDS ?? 6);
  const SEED = Number(process.env.SEED ?? 0);
  const levelFilter = process.env.LEVEL ? process.env.LEVEL.split(',').map(Number) : null;
  const loadEnv = process.env.LOADOUTS && process.env.LOADOUTS !== 'default' ? process.env.LOADOUTS.split(',') : null;
  for (const lo of loadEnv ?? []) {
    if (!knownLoadout(lo)) throw new Error(`unknown loadout "${lo}" (have: ${Object.keys(LOADOUTS).join(', ')}, tech:earned, tech:grid4, tech:max, tech:kit:…)`);
  }
  const WORKERS = Math.max(1, Number(process.env.WORKERS ?? Math.min(8, cpus().length)));

  const levels = LEVELS.filter((l) => !levelFilter || levelFilter.includes(l.id));
  const jobs: Job[] = [];
  for (const char of CHARS) {
    for (const lv of levels) {
      for (const lo of loadEnv ?? DEFAULT_LOADOUTS(lv.id)) {
        for (let s = 0; s < RUNS; s++) {
          jobs.push({
            level: lv.id,
            loadout: lo,
            seed: 1000 + SEED + s * 7919 + lv.id * 31 + (char === 'mage' ? 17 : char === 'tech' ? 29 : 0),
            char,
          });
        }
      }
    }
  }
  // Static round-robin partition → deterministic for a given WORKERS count.
  const parts: Job[][] = Array.from({ length: WORKERS }, () => []);
  jobs.forEach((j, i) => parts[i % WORKERS].push(j));
  const t0 = performance.now();
  const results = (
    await Promise.all(
      parts
        .filter((p) => p.length)
        .map(
          (p) =>
            new Promise<JobResult[]>((res, rej) => {
              const w = new Worker(new URL(import.meta.url), { workerData: p });
              w.once('message', res);
              w.once('error', rej);
            }),
        ),
    )
  ).flat();

  // v0.6.2 Tier-3 counter skills: each must measurably change behaviour.
  if (process.env.COUNTERS !== '0') {
    const res = counterTests();
    let bad = 0;
    for (const r of res) {
      console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(24)} ${r.detail}`);
      if (!r.ok) bad++;
    }
    if (bad) {
      console.error(`${bad} counter test(s) failed`);
      process.exit(1);
    }
  }


  // v0.8 character framework: hero mods bit-identical; mana; save migration.
  {
    const sk = { str: 40, spd: 20, sta: 10, ultStr: false, ultSpd: false, ultSta: false, points: 30 };
    const a = modifiersFromSkills(sk);
    const b = modsFor(CHARACTERS.hero, sk);
    const keys = Object.keys(a) as (keyof typeof a)[];
    let drift = 0;
    for (const k of keys) {
      if (a[k] !== b[k]) {
        console.error(`hero mods drift on ${k}: ${String(a[k])} vs ${String(b[k])}`);
        drift++;
      }
    }
    if (drift) { console.error(`${drift} hero mod parity failure(s)`); process.exit(1); }
    console.log('hero modsFor parity ok');

    const place = (run: Sim) => {
      const person = run.crowd.agents.find((a) => a.kind === 'normal') ?? run.crowd.agents[0];
      person.body.x = run.player.body.x + 0.7;
      person.body.z = run.player.body.z;
      person.homeX = person.body.x;
      person.homeZ = person.body.z;
      person.body.vx = 0;
      person.body.vz = 0;
      person.coldUntil = 0;
      person.fleeUntil = 0;
      person.freezeUntil = 0;
      person.heavyUntil = 0;
      person.dazedUntil = 0;
      run.player.faceX = 1;
      run.player.faceZ = 0;
      return person;
    };
    const breeze = { ...defaultSkills(), points: 0, known: ['w1'] };
    const mageMods = modsFor(CHARACTERS.mage, breeze, defaultSpellBar(breeze));
    if (mageMods.manaMax <= 0) { console.error('mage manaMax expected > 0'); process.exit(1); }
    if (mageMods.characterId !== 'mage') { console.error('mage characterId'); process.exit(1); }
    const sim = new Sim(LEVELS.find((l) => l.id === 1)!, mageMods, mulberry32(9));
    if (sim.player.manaMax <= 0) { console.error('PlayerSim mana not initialised'); process.exit(1); }
    const manaBefore = sim.player.mana;
    const blown = place(sim);
    const ok = sim.tryAbility('w1');
    if (!ok) { console.error('breeze should cast'); process.exit(1); }
    if (sim.player.mana >= manaBefore) { console.error('breeze should spend mana'); process.exit(1); }
    const breezeVx = blown.body.vx;
    if (breezeVx <= 0.15) { console.error('breeze should blow, vx', breezeVx); process.exit(1); }
    if (blown.dazedUntil > 0 || blown.freezeUntil > 0 || blown.fleeUntil > 0 || blown.coldUntil > 0) {
      console.error('wind alone is a blow, not a hit or a redirect', blown.dazedUntil, blown.freezeUntil, blown.fleeUntil, blown.coldUntil);
      process.exit(1);
    }
    console.log(`mage mana ok (max=${sim.player.manaMax}, bar=${mageMods.spellBar.join(',')})`);

    const learned = { ...defaultSkills(), points: 0, known: ['w1', 'i1', 'g1', 'iw1', 'ig1'] };
    const coldSim = new Sim(LEVELS.find((l) => l.id === 1)!, modsFor(CHARACTERS.mage, learned, ['w1', 'iw1', 'ig1', 'i1']), mulberry32(3));
    const pure = place(coldSim);
    if (!coldSim.tryAbility('w1')) { console.error('pure wind cast failed'); process.exit(1); }
    if (pure.coldUntil > 0 || pure.fleeUntil > 0 || pure.freezeUntil > 0) {
      console.error('knowing ice does not change a wind cast', pure.coldUntil, pure.fleeUntil, pure.freezeUntil);
      process.exit(1);
    }
    const turned = place(coldSim);
    if (!coldSim.tryAbility('iw1')) { console.error('iw1 cast failed'); process.exit(1); }
    if (!(turned.coldUntil > 0) || !(turned.fleeUntil > 0) || turned.freezeUntil > 0 || Math.abs(turned.body.vx) > 0.2) {
      console.error('iw1 should be a cold patch people leave, not a blow', turned.coldUntil, turned.fleeUntil, turned.freezeUntil, turned.body.vx);
      process.exit(1);
    }
    const heldA = place(coldSim);
    if (!coldSim.tryAbility('ig1')) { console.error('ig1 cast failed'); process.exit(1); }
    if (!(heldA.slowUntil > coldSim.time) || !(heldA.slowMul > 0 && heldA.slowMul < 0.5) || heldA.freezeUntil > 0 || heldA.dazedUntil > 0) {
      console.error('ig1 should slow, not freeze', heldA.slowUntil, heldA.slowMul, heldA.freezeUntil, heldA.dazedUntil);
      process.exit(1);
    }
    const onlyCold = place(coldSim);
    if (!coldSim.tryAbility('i1')) { console.error('i1 cast failed'); process.exit(1); }
    if (!(onlyCold.coldUntil > 0) || onlyCold.freezeUntil > 0 || Math.abs(onlyCold.body.vx) > 0.15) {
      console.error('ice is only cold', onlyCold.coldUntil, onlyCold.freezeUntil, onlyCold.body.vx);
      process.exit(1);
    }
    const gale = { ...defaultSkills(), points: 0, known: ['w1', 'w2', 'w3', 'w4'] };
    const galeSim = new Sim(LEVELS.find((l) => l.id === 1)!, modsFor(CHARACTERS.mage, gale, ['w4']), mulberry32(7));
    const galeA = place(galeSim);
    const galeMana = galeSim.player.mana;
    if (!galeSim.tryAbility('w4')) { console.error('w4 cast failed'); process.exit(1); }
    if (galeA.body.vx <= breezeVx) { console.error('w4 should blow harder than w1', galeA.body.vx, breezeVx); process.exit(1); }
    if (Math.abs((galeMana - galeSim.player.mana) - (manaBefore - sim.player.mana)) > 0.01) {
      console.error('w4 should cost the same mana as w1');
      process.exit(1);
    }
    const wind1 = { ...defaultSkills(), points: 0, known: ['w1'] };
    const press = { ...defaultSkills(), points: 0, known: ['w1', 'g1', 'wg1'] };
    const windSim = new Sim(LEVELS.find((l) => l.id === 1)!, modsFor(CHARACTERS.mage, wind1, ['w1']), mulberry32(11));
    const pressSim = new Sim(LEVELS.find((l) => l.id === 1)!, modsFor(CHARACTERS.mage, press, ['wg1']), mulberry32(11));
    const windA = place(windSim);
    const pressA = place(pressSim);
    if (!windSim.tryAbility('w1') || !pressSim.tryAbility('wg1')) {
      console.error('w1 or wg1 cast failed'); process.exit(1);
    }
    if (pressA.body.vx <= windA.body.vx) {
      console.error('wg1 should push harder than w1', pressA.body.vx, windA.body.vx);
      process.exit(1);
    }
    if (pressA.heavyUntil > 0 || pressA.fleeUntil > 0) {
      console.error('wg1 is a push, not a stay or a redirect', pressA.heavyUntil, pressA.fleeUntil);
      process.exit(1);
    }
    const edge = (run: Sim) => {
      const person = place(run);
      person.body.z = run.player.body.z + 1.5;
      person.homeZ = person.body.z;
      return person;
    };
    const windEdge = new Sim(LEVELS.find((l) => l.id === 1)!, modsFor(CHARACTERS.mage, wind1, ['w1']), mulberry32(12));
    const pressEdge = new Sim(LEVELS.find((l) => l.id === 1)!, modsFor(CHARACTERS.mage, press, ['wg1']), mulberry32(12));
    const wide = edge(windEdge);
    const thin = edge(pressEdge);
    if (!windEdge.tryAbility('w1') || !pressEdge.tryAbility('wg1')) {
      console.error('edge cast failed'); process.exit(1);
    }
    if (wide.body.vx <= 0.15 || Math.abs(thin.body.vx) > 0.15) {
      console.error('wg1 should miss the spot w1 still reaches', wide.body.vx, thin.body.vx);
      process.exit(1);
    }
    const planted = { ...defaultSkills(), points: 0, known: ['g1'] };
    const plantSim = new Sim(LEVELS.find((l) => l.id === 1)!, modsFor(CHARACTERS.mage, planted, ['g1']), mulberry32(13));
    const bystander = place(plantSim);
    if (!plantSim.tryAbility('g1')) { console.error('g1 cast failed'); process.exit(1); }
    if (!(plantSim.player.weightUntil > plantSim.time) || plantSim.player.weightMul <= 1 || bystander.heavyUntil > 0) {
      console.error('g1 should weigh her down, not the crowd', plantSim.player.weightUntil, plantSim.player.weightMul, bystander.heavyUntil);
      process.exit(1);
    }
    let book = { ...defaultSkills(), points: 4, known: [] as string[] };
    if (canLearn(book, 'w2')) { console.error('w2 needs breeze'); process.exit(1); }
    if (canLearn(book, 'iw1') || canLearn(book, 'ig1') || canLearn(book, 'wg1')) {
      console.error('a mix needs both starts'); process.exit(1);
    }
    if (!canLearn(book, 'w1') || !canLearn(book, 'i1') || !canLearn(book, 'g1')) {
      console.error('three starts should be open'); process.exit(1);
    }
    book = learnSpell(book, 'i1')!;
    if (canLearn(book, 'iw1')) { console.error('iw1 needs wind as well as ice'); process.exit(1); }
    book = learnSpell(book, 'w1')!;
    if (!canLearn(book, 'iw1')) { console.error('iw1 should open after i1 and w1'); process.exit(1); }
    if (canLearn(book, 'wg1')) { console.error('wg1 still needs gravity'); process.exit(1); }
    const bothCaps = learnSpell(learnSpell(learnSpell(learnSpell(
      learnSpell(learnSpell(learnSpell(learnSpell(
        { ...defaultSkills(), points: 8, known: [] },
        'i1')!, 'i2')!, 'i3')!, 'i4')!,
      'g1')!, 'g2')!, 'g3')!, 'g4')!;
    if (!bothCaps.known?.includes('i4') || !bothCaps.known.includes('g4') || bothCaps.ultStr || bothCaps.ultSta) {
      console.error('i4 and g4 can both be learned, and neither is an ult button', bothCaps);
      process.exit(1);
    }
    const learnAll = (ids: string[], points = ids.length + 1) => ids.reduce(
      (s, id) => {
        const next = learnSpell(s, id);
        if (!next) { console.error('learn failed', id, s.known); process.exit(1); }
        return next;
      },
      { ...defaultSkills(), points, known: [] as string[] },
    );
    const bridge = learnAll(['i1', 'i2', 'i3', 'w1', 'w2', 'w3'], 10);
    if (!canLearn(bridge, 'iw1')) { console.error('iw1 should open after i1 and w1'); process.exit(1); }
    if (canLearn(bridge, 'iw2') || canLearn(bridge, 'iw3')) {
      console.error('iw2 needs iw1 as well as i2 and w2'); process.exit(1);
    }
    const withIw1 = learnSpell(bridge, 'iw1')!;
    if (!canLearn(withIw1, 'iw2')) { console.error('iw2 opens from i2, w2, and iw1'); process.exit(1); }
    if (canLearn(withIw1, 'iw3')) { console.error('iw3 needs iw2'); process.exit(1); }
    const withIw2 = learnSpell(withIw1, 'iw2')!;
    if (!canLearn(withIw2, 'iw3')) { console.error('iw3 opens from i3, w3, and iw2'); process.exit(1); }
    if (canLearn(withIw2, 'iw4')) { console.error('iw4 needs iw3'); process.exit(1); }
    const coldWind = learnSpell(withIw2, 'iw3')!;
    if (!canLearn(coldWind, 'iw4')) { console.error('iw4 opens after iw3'); process.exit(1); }
    const onlyMix = learnAll(['i1', 'w1', 'iw1']);
    if (canLearn(onlyMix, 'iw2')) { console.error('iw2 does not open from iw1 alone'); process.exit(1); }
    const capsNoMix = learnAll(['i1', 'i2', 'i3', 'i4', 'w1', 'w2', 'w3', 'w4']);
    if (canLearn(capsNoMix, 'iw4')) { console.error('iw4 does not open from i4 and w4'); process.exit(1); }
    const justIce = learnAll(['i1', 'i2', 'i3', 'i4']);
    if (!canLearn(justIce, 'w1')) { console.error('a lower rank is not locked by i4'); process.exit(1); }
    const iceCap = { ...defaultSkills(), points: 1, known: ['i4', 'ig3', 'iw3'] };
    if (!rank4Blocked(iceCap, 'ig4') || !rank4Blocked(iceCap, 'iw4')) {
      console.error('i4 blocks ig4 and iw4'); process.exit(1);
    }
    if (rank4Blocked(iceCap, 'g4') || rank4Blocked(iceCap, 'w1')) {
      console.error('i4 does not block gravity or a lower rank'); process.exit(1);
    }
    const igCap = { ...defaultSkills(), points: 1, known: ['ig4', 'w3'] };
    if (rank4Blocked(igCap, 'w4')) { console.error('ig4 does not block w4'); process.exit(1); }
    if (!rank4Blocked(igCap, 'i4') || !rank4Blocked(igCap, 'g4')) {
      console.error('ig4 blocks i4 and g4'); process.exit(1);
    }
    console.log('weather book ok');

    const held = { x: 0, z: 0, mag: 0, shoveHeld: true };
    const dtShove = 1 / 60;
    for (const id of ['hero', 'mage', 'tech'] as const) {
      const run = new Sim(LEVELS.find((l) => l.id === 1)!, modsFor(CHARACTERS[id], defaultSkills()), mulberry32(3));
      for (let i = 0; i < 30; i++) run.step(dtShove, held);
      const charge = run.player.shoveCharge;
      if (id === 'hero' && charge < 0.9) {
        console.error(`hero should charge a shove, got ${charge.toFixed(2)}`);
        process.exit(1);
      }
      if (id !== 'hero' && charge > 0) {
        console.error(`${id} must not push, charge=${charge.toFixed(2)}`);
        process.exit(1);
      }
    }
    const gloveMods = modsFor(CHARACTERS.tech, defaultSkills(), [], resolveKit({
      items: { G1: 1 },
      gridTier: 0,
      sets: [
        { placements: [{ id: 'G1', tier: 1, x: 0, y: 0, rot: 0 }] },
        { placements: [] },
        { placements: [] },
      ],
      activeSet: 0,
      stock: {},
    }));
    if (!gloveMods.techGloves) {
      console.error('G1 should mark gloves');
      process.exit(1);
    }
    // Fresh Gear L cold start: grant → resolveKit → modsFor must enable shove.
    {
      const cold = emptyTech();
      cold.starterGranted = false;
      if (!grantTechStarterIfNeeded(cold) || cold.items.G1 !== 1) {
        console.error('cold start grant failed', cold);
        process.exit(1);
      }
      const coldMods = modsFor(CHARACTERS.tech, defaultSkills(), [], resolveKit(cold));
      if (coldMods.techGloves !== true) {
        console.error('cold start must set techGloves after grant');
        process.exit(1);
      }
      // Stale flag + empty bag (reconcile wipe simulation).
      const stale = emptyTech();
      stale.starterGranted = true;
      if (!grantTechStarterIfNeeded(stale) || resolveKit(stale).extras.techGloves !== true) {
        console.error('stale starterGranted must re-equip G1');
        process.exit(1);
      }
    }
    const gloveRun = new Sim(LEVELS.find((l) => l.id === 1)!, gloveMods, mulberry32(3));
    for (let i = 0; i < 30; i++) gloveRun.step(dtShove, held);
    if (gloveRun.player.shoveCharge < 0.9) {
      console.error(`gloves should charge a shove, got ${gloveRun.player.shoveCharge.toFixed(2)}`);
      process.exit(1);
    }
    gloveRun.step(dtShove, { x: 0, z: 0, mag: 0, shoveHeld: false });
    if (!gloveRun.events.some((e) => e.t === 'shove') || gloveRun.player.shoveCd <= 0) {
      console.error('releasing a gloved shove should fire');
      process.exit(1);
    }
    console.log('push is hero or gloved gear');

    // v0.8.8: cold FTUE hold + fresh defaults + menu tip key alignment
    {
      const fresh = defaultSave();
      if (fresh.character !== 'hero' || fresh.lang !== 'zh-HK' || fresh.ftueDone !== false) {
        console.error('defaultSave must be hero + zh-HK + !ftueDone', fresh.character, fresh.lang, fresh.ftueDone);
        process.exit(1);
      }
      if (!isVirginProgress(fresh) || !shouldFtueHold(fresh, 1, false)) {
        console.error('virgin default must FTUE-hold L1');
        process.exit(1);
      }
      if (shouldFtueHold(fresh, 2, false) || shouldFtueHold(fresh, 1, true)) {
        console.error('FTUE hold is L1 non-trial only');
        process.exit(1);
      }
      // Stuck ftueDone on empty progress still holds.
      const stuck = normalizeSave({ ...fresh, ftueDone: true, character: 'tech' } as SaveData);
      if (stuck.ftueDone !== false || !shouldFtueHold(stuck, 1, false)) {
        console.error('virgin repair must clear ftueDone and hold', stuck.ftueDone);
        process.exit(1);
      }
      // Gear / Katie / hero: hold is character-agnostic.
      for (const who of ['hero', 'mage', 'tech'] as const) {
        const s = { ...defaultSave(), character: who };
        if (!shouldFtueHold(s, 1, false)) {
          console.error('FTUE hold must work for', who);
          process.exit(1);
        }
      }
      // Sim: holdDoorTimer freezes timeLeft.
      const holdSim = new Sim(LEVELS.find((l) => l.id === 1)!, modifiersFromSkills(defaultSkills()), mulberry32(9));
      holdSim.holdDoorTimer = true;
      const left0 = holdSim.timeLeft;
      const idle = { x: 0, z: 0, mag: 0, shoveHeld: false };
      for (let i = 0; i < 120; i++) holdSim.step(1 / 60, idle);
      if (Math.abs(holdSim.timeLeft - left0) > 1e-6 || holdSim.result === 'lose') {
        console.error('holdDoorTimer must freeze the door clock', holdSim.timeLeft, left0, holdSim.result);
        process.exit(1);
      }
      holdSim.holdDoorTimer = false;
      for (let i = 0; i < 30; i++) holdSim.step(1 / 60, idle);
      if (!(holdSim.timeLeft < left0 - 0.4)) {
        console.error('releasing hold must drain timeLeft', holdSim.timeLeft, left0);
        process.exit(1);
      }
      // Menu howto chips share the in-run tip sentences.
      if (zhHK.hintGear !== zhHK.tipTechGloves || zhHK.hintCast !== zhHK.tipMageBreeze || zhHK.hintShove !== zhHK.tipShoveHold) {
        console.error('zh-HK menu hints must equal tip strings');
        process.exit(1);
      }
      if (en.hintGear !== en.tipTechGloves || en.hintCast !== en.tipMageBreeze || en.hintShove !== en.tipShoveHold) {
        console.error('EN menu hints must equal tip strings');
        process.exit(1);
      }
      console.log('cold FTUE hold + tip alignment ok');
    }


    const fit = { str: 10, spd: 5, sta: 5, ultStr: false, ultSpd: false, ultSta: false, points: 0 };
    const old = normalizeSave({
      version: 1,
      lang: 'zh-HK',
      skills: fit,
      highestCleared: 20,
      cleared: Array.from({ length: 20 }, (_, i) => i + 1),
      clears: {},
      quality: 'auto',
      autoQuality: null,
      typeIcons: true,
      masterVol: 0.8, musicVol: 0.5, sfxVol: 0.8, muted: false,
      seenIntros: [], seenBosses: [], ftueDone: true,
      loadouts: [fit, defaultSkills(), defaultSkills()],
      activeLoadout: 0,
      respecNotice: false,
    } as SaveData);
    if (old.character !== 'hero') { console.error('save migrate character default'); process.exit(1); }
    if (old.skills.str !== 10 || old.skills.spd !== 5 || old.skills.sta !== 5) {
      console.error('save migrate skills drifted', old.skills); process.exit(1);
    }
    if (!old.mage || old.mage.loadouts.length !== 3) { console.error('save migrate mage defaults'); process.exit(1); }
    console.log('save migration character fields ok');

    // v0.8.1: shared → per-character progress. Hero keeps clears; mage refunds if no mage clears.
    {
      const spentMage = { str: 50, spd: 10, sta: 10, ultStr: true, ultSpd: false, ultSta: false, points: 0 };
      const heroFit = { str: 20, spd: 10, sta: 0, ultStr: false, ultSpd: false, ultSta: false, points: 0 };
      // 45×1★ → floor(45/15)=3 SP, enough for str20+spd10.
      const ids = Array.from({ length: 45 }, (_, i) => i + 1);
      const mig = normalizeSave({
        version: 1,
        lang: 'zh-HK',
        skills: heroFit,
        highestCleared: 45,
        cleared: ids,
        clears: Object.fromEntries(ids.map((id) => [String(id), 1])),
        quality: 'auto', autoQuality: null, typeIcons: true,
        masterVol: 0.8, musicVol: 0.5, sfxVol: 0.8, muted: false,
        seenIntros: [], seenBosses: [20], ftueDone: true,
        loadouts: [heroFit, defaultSkills(), defaultSkills()],
        activeLoadout: 0, respecNotice: false,
        character: 'hero',
        mage: { loadouts: [spentMage, defaultSkills(), defaultSkills()], active: 0, spellBars: [['fire_t1'], [], []] },
        clearedWith: { '6': ['mage'], '20': ['mage'] },
      } as unknown as SaveData);
      const heroP = progressOf(mig, 'hero');
      const mageP = progressOf(mig, 'mage');
      if (heroP.cleared.length !== 45) { console.error('081 migrate hero clears', heroP.cleared.length); process.exit(1); }
      if (heroP.seenBosses.includes(20) !== true) { console.error('081 migrate hero seenBosses'); process.exit(1); }
      if (mig.skills.str !== 20) { console.error('081 hero skills drifted', mig.skills); process.exit(1); }
      // Mage seeded from clearedWith marks (6, 20) → 2 clears → floor(2/15)=0 SP. Spent skills refund.
      if (mageP.cleared.length !== 2 || !mageP.cleared.includes(6) || !mageP.cleared.includes(20)) {
        console.error('081 mage clears from marks', mageP.cleared); process.exit(1);
      }
      if (spentOf(mig.mage.loadouts[0]) !== 0 || mig.mage.loadouts[0].points !== earnedFrom(mageP.cleared)) {
        console.error('081 mage should refund to earned', mig.mage.loadouts[0]); process.exit(1);
      }
      if (!mig.progressSplitNotice) { console.error('081 expected progressSplitNotice'); process.exit(1); }
      // Isolation: mage clear of a level hero never beat must not unlock for hero
      mig.character = 'mage';
      recordClear(mig, 99);
      if (progressOf(mig, 'hero').cleared.includes(99)) { console.error('081 mage clear leaked to hero'); process.exit(1); }
      if (!progressOf(mig, 'mage').cleared.includes(99)) { console.error('081 mage clear missing'); process.exit(1); }
      // Front-loaded SP: 45×1★ → 7 SP; Mage 3×1★ (after clearing 99) → 1 SP.
      if (earnedFromProgress(progressOf(mig, 'hero')) !== 7) { console.error('081 hero SP', earnedFromProgress(progressOf(mig, 'hero'))); process.exit(1); }
      if (earnedFromProgress(progressOf(mig, 'mage')) !== 1) { console.error('081 mage SP', progressOf(mig, 'mage')); process.exit(1); }
      console.log('save migration per-character progress ok');
      const kept = normalizeSave({
        version: 1,
        lang: 'zh-HK',
        skills: defaultSkills(),
        highestCleared: 0,
        cleared: [],
        clears: {},
        quality: 'auto', autoQuality: null, typeIcons: true,
        masterVol: 0.8, musicVol: 0.5, sfxVol: 0.8, muted: false,
        seenIntros: [], seenBosses: [], ftueDone: true,
        loadouts: [defaultSkills(), defaultSkills(), defaultSkills()],
        activeLoadout: 0, respecNotice: false,
        character: 'mage',
        progress: {
          hero: { cleared: [], clears: {}, highestCleared: 0, seenBosses: [] },
          // 3×1★ → 1 SP for the mapped w1 (front-loaded first SP at 3★!).
          mage: { cleared: [1, 2, 3], clears: {}, highestCleared: 3, seenBosses: [] },
          tech: { cleared: [], clears: {}, highestCleared: 0, seenBosses: [] },
        },
        mage: {
          loadouts: [{ ...defaultSkills(), known: ['wind_1'], str: 40 }],
          active: 0,
          spellBars: [['wind_1', 'fire_t1']],
        },
      } as unknown as SaveData);
      const keptSlot = kept.mage.loadouts[0];
      if (!keptSlot.known?.includes('w1') || keptSlot.known.length !== 1 || keptSlot.known.includes('wind_1')) {
        console.error('weather book should be kept as w1', keptSlot);
        process.exit(1);
      }
      if (keptSlot.str !== 0 || spentOf(keptSlot) !== 1 || keptSlot.points !== 0) {
        console.error('known book spends 1 and drops old power', keptSlot);
        process.exit(1);
      }
      if (kept.mage.spellBars[0].includes('fire_t1') || !kept.mage.spellBars[0].includes('w1')) {
        console.error('dead spell ids should leave the bar', kept.mage.spellBars[0]);
        process.exit(1);
      }
      // ~10 kept weather nodes need 10 SP → 78★+ (150★ gives 16 SP).
      const chainIds = Array.from({ length: 150 }, (_, i) => i + 1);
      const chain = normalizeSave({
        ...kept,
        progress: {
          hero: { cleared: [], clears: {}, highestCleared: 0, seenBosses: [] },
          mage: { cleared: chainIds, clears: {}, highestCleared: 150, seenBosses: [] },
          tech: { cleared: [], clears: {}, highestCleared: 0, seenBosses: [] },
        },
        mage: {
          loadouts: [{
            ...defaultSkills(),
            known: ['i1', 'i2', 'i3', 'i4', 'g1', 'g2', 'g3', 'ig1', 'ig2', 'ig3', 'ig4'],
          }],
          active: 0,
          spellBars: [['ice_3']],
        },
      } as unknown as SaveData);
      const chainSlot = chain.mage.loadouts[0];
      const chainKnown = chainSlot.known ?? [];
      if (!chainKnown.includes('i4') || !chainKnown.includes('ig3') || chainKnown.includes('ig4')) {
        console.error('i4 is kept and ig4 is dropped', chainKnown);
        process.exit(1);
      }
      if (!chain.mage.spellBars[0].includes('i4')) {
        console.error('bar should migrate ice_3 to i4', chain.mage.spellBars[0]);
        process.exit(1);
      }
      console.log('weather book save kept');

      // Old and new trees must not add. Web localStorage and iOS Preferences
      // both reach this through normalizeSave. A second pass must not grow stats.
      // 30×1★ → 6 SP (exact fit for str10 + sta40 + ultSta = 6 spent).
      const ids30 = Array.from({ length: 30 }, (_, i) => i + 1);
      const legacyHero = normalizeSave({
        version: 1,
        cleared: ids30,
        skills: { str: 10, wis: 40, ultWis: true, known: ['w1', 'wind_1'] },
        loadouts: [
          { str: 10, wis: 40, ultWis: true, known: ['w1'] },
          { str: 10, sta: 20, wis: 60, ultSta: true, ultWis: true },
          { str: 0, spd: 0, sta: 0, ultStr: false, ultSpd: false, ultSta: false },
        ],
        activeLoadout: 0,
      } as unknown as Partial<SaveData>);
      const heroMods = modifiersFromSkills(legacyHero.skills);
      const againHero = normalizeSave(JSON.parse(JSON.stringify(legacyHero)) as Partial<SaveData>);
      if (
        legacyHero.skills.str !== 10 || legacyHero.skills.sta !== 40 || legacyHero.skills.ultSta !== true
        || legacyHero.skills.known != null || spentOf(legacyHero.skills) !== 6 || legacyHero.skills.points !== 0
      ) {
        console.error('wis must become sta once and spell ids must leave the hero slot', legacyHero.skills);
        process.exit(1);
      }
      if (legacyHero.loadouts[1].sta !== 20 || legacyHero.loadouts[1].ultSta !== true) {
        console.error('sta and wis must not add', legacyHero.loadouts[1]);
        process.exit(1);
      }
      if (
        againHero.skills.sta !== 40 || againHero.loadouts[1].sta !== 20
        || JSON.stringify(modifiersFromSkills(againHero.skills)) !== JSON.stringify(heroMods)
      ) {
        console.error('second load grew hero stats', againHero.skills, againHero.loadouts[1]);
        process.exit(1);
      }
      const noResurrect = normalizeSave({
        version: 1,
        cleared: ids30,
        skills: { sta: 0, wis: 60, str: 10 },
        activeLoadout: 0,
      } as unknown as Partial<SaveData>);
      if (noResurrect.skills.sta !== 0 || noResurrect.skills.str !== 10 || noResurrect.skills.points !== 5 || noResurrect.respecNotice) {
        console.error('explicit sta 0 must not absorb leftover wis', noResurrect.skills, noResurrect.respecNotice);
        process.exit(1);
      }
      const oneUlt = normalizeSave({
        version: 1,
        cleared: ids30,
        skills: { ultSta: false, ultWis: true, wis: 10 },
        activeLoadout: 0,
      } as unknown as Partial<SaveData>);
      const oneUltAgain = normalizeSave(JSON.parse(JSON.stringify(oneUlt)) as Partial<SaveData>);
      if (oneUlt.skills.sta !== 10 || oneUlt.skills.ultSta !== true || oneUlt.skills.points !== 4 || oneUltAgain.skills.sta !== 10 || oneUltAgain.skills.ultSta !== true) {
        console.error('ultWis must fold into one ultSta, not a second stack', oneUlt.skills, oneUltAgain.skills);
        process.exit(1);
      }
      // 6×1★ → 2 SP (exact fit for w1 + w2).
      const ids6 = Array.from({ length: 6 }, (_, i) => i + 1);
      const bothTrees = normalizeSave({
        version: 1,
        cleared: ids30,
        skills: { str: 10 },
        activeLoadout: 0,
        progress: {
          hero: { cleared: ids30, clears: {}, highestCleared: 30, seenBosses: [] },
          mage: { cleared: ids6, clears: {}, highestCleared: 6, seenBosses: [] },
          tech: { cleared: [], clears: {}, highestCleared: 0, seenBosses: [] },
        },
        mage: {
          loadouts: [{
            str: 60, spd: 60, sta: 60, wis: 60,
            ultStr: true, ultSpd: true, ultSta: true, ultWis: true,
            known: ['wind_1', 'w1', 'w2', 'fire_t1'],
          }],
          active: 0,
          spellBars: [['wind_1', 'w1', 'w2', 'fire_t1']],
        },
      } as unknown as Partial<SaveData>);
      const book = bothTrees.mage.loadouts[0];
      const bookAgain = normalizeSave(JSON.parse(JSON.stringify(bothTrees)) as Partial<SaveData>).mage.loadouts[0];
      const bare = modifiersFromSkills(defaultSkills());
      if (
        book.known?.join(',') !== 'w1,w2' || book.str !== 0 || book.spd !== 0 || book.sta !== 0
        || book.ultStr || book.ultSpd || book.ultSta || spentOf(book) !== 2 || book.points !== 0
        || bothTrees.mage.spellBars[0].join(',') !== 'w2'
        || JSON.stringify(modifiersFromSkills(book)) !== JSON.stringify(bare)
      ) {
        console.error('mage book must not keep hero power or duplicate spell ids', book, bothTrees.mage.spellBars[0]);
        process.exit(1);
      }
      if (bookAgain.known?.join(',') !== 'w1,w2' || bookAgain.str !== 0 || bookAgain.sta !== 0) {
        console.error('second load grew the spell book', bookAgain);
        process.exit(1);
      }
      const mageMods = modsFor(CHARACTERS.mage, book, bothTrees.mage.spellBars[0]);
      if (mageMods.pushForce !== 1 || mageMods.characterId !== 'mage') {
        console.error('spell mods picked up hero push', mageMods.pushForce);
        process.exit(1);
      }
      console.log('legacy trees do not double-stack');
    }

    // Mr. Lai (黎生 / rusher): spawns outside open doors on L4 and immediately rushes inward when doorOpen > 0.35.
    {
      const lv4 = LEVELS.find((l) => l.id === 4)!;
      const rSim = new Sim(lv4, modifiersFromSkills(defaultSkills()), mulberry32(42));
      const lai = rSim.crowd.agents.find((a) => a.kind === 'rusher');
      if (!lai || lai.mode !== 'boarder') {
        console.error('L4 should spawn Mr. Lai as a front-row boarder', lai);
        process.exit(1);
      }
      const startX = lai.body.x;
      rSim.doorOpen = 1;
      for (let i = 0; i < 45; i++) rSim.step(1 / 60, { x: 0, z: 0, mag: 0, shoveHeld: false });
      if (lai.body.x <= startX + 0.5) {
        console.error('Mr. Lai failed to charge into the train car on door open', { startX, endX: lai.body.x });
        process.exit(1);
      }
      console.log(`Mr. Lai (rusher) immediate door-open charge ok (${startX.toFixed(2)} → ${lai.body.x.toFixed(2)})`);
    }
  }

  // From L20: sitters block the seat aisles, commuters lean on both sides of every door,
  // and loudmouths / stench stand on the walk up to the door — not only in the
  // bottom-door pocket. Spawn and the open mouth stay clear.
  {
    const R = TUNING.types.loud.radius;
    const seeds = [1, 2, 3, 4, 7, 11];
    let sawTwoDoor = false;
    let sawStench = false;
    let sawFamilySeat = false;
    const checkLoud = (id: number, minLoud: number) => {
      for (const seed of seeds) {
        const lv = LEVELS.find((l) => l.id === id)!;
        const sim = new Sim(lv, modifiersFromSkills(defaultSkills()), mulberry32(seed));
        const louds = sim.crowd.agents.filter((a) => a.kind === 'loud' && !a.boss);
        if (louds.length) sawTwoDoor = sawTwoDoor || id !== 26;
        const bay = nearestDoorBay(sim.player.body.z, sim.openBays);
        const mouthX = doorWallX() + 0.35;
        const bad: string[] = [];
        if (louds.length < minLoud) bad.push(`louds=${louds.length}`);
        if (sim.crowd.noiseAt(sim.player.body.x, sim.player.body.z) > 0) bad.push('spawn in noise');
        if (sim.crowd.noiseAt(mouthX, bay) > 0) bad.push('door in noise');
        for (const open of sim.openBays) {
          if (sim.crowd.noiseAt(mouthX, open) > 0) bad.push(`open door ${open} in noise`);
        }
        const upward = louds.filter((a) => a.body.z < bay - 0.5);
        if (louds.length > 0 && upward.length < 1) bad.push('no loud on the upward walk');
        if (id === 26 && upward.length < 2) bad.push(`upward louds=${upward.length}`);
        if (louds.length > 0 && louds.every((a) => a.body.z > 1.9)) bad.push('all louds in the bottom door pocket');
        for (const a of louds) {
          for (const open of sim.openBays) {
            if (Math.hypot(a.body.x - mouthX, a.body.z - open) < R) bad.push(`on door (${a.body.x.toFixed(2)},${a.body.z.toFixed(2)})`);
          }
        }
        if (bad.length) {
          const where = louds.map((a) => `(${a.body.x.toFixed(2)},${a.body.z.toFixed(2)})`).join(' ');
          console.error(`L${id} seed ${seed} loud layout: ${bad.join('; ')} | ${where}`);
          process.exit(1);
        }
      }
    };
    const checkShape = (id: number) => {
      for (const seed of seeds) {
        const lv = LEVELS.find((l) => l.id === id)!;
        const sim = new Sim(lv, modifiersFromSkills(defaultSkills()), mulberry32(seed));
        const seated = sim.crowd.agents.filter((a) => a.seated);
        const doors = sim.crowd.agents.filter((a) => a.posted && !a.seated && a.mode === 'rider' && !a.boss && a.body.x < -1.2);
        const bad: string[] = [];
        if (seated.length < 6) bad.push(`seated=${seated.length}`);
        if (doors.length < 4) bad.push(`door-side=${doors.length}`);
        const glassSpecial = doors.some((a) => a.kind !== 'normal' && a.kind !== 'loud' && a.kind !== 'stench');
        if ((id === 24 || id === 33) && !glassSpecial) bad.push('no special at the glass');
        const upGlass = doors.some((a) => a.kind !== 'normal' && a.kind !== 'loud' && a.kind !== 'stench' && a.body.z < 0.2);
        if ((id === 24 || id === 33) && !upGlass) bad.push('specials only on the bottom side of the doors');
        for (const bay of sim.openBays) {
          const sealed = sim.crowd.agents.some((a) => {
            const bodies = a.caseBody ? [a.body, a.caseBody] : [a.body];
            return bodies.some((b) => Math.hypot(b.x + 1.52, b.z - bay) < b.r + 0.12);
          });
          if (sealed) bad.push(`door gap sealed ${bay}`);
        }
        const laneBlocked = (x: number, z: number) => seated.some((a) => Math.hypot(a.body.x - x, a.body.z - z) < a.body.r + 0.05);
        if (!laneBlocked(0.98, 1.3) && !laneBlocked(0.98, 0.96) && !laneBlocked(0.98, 1.64)) bad.push('far seat lane open');
        if (!laneBlocked(-0.98, 1.3) && !laneBlocked(-0.98, 0.96) && !laneBlocked(-0.98, 1.64)) bad.push('door seat lane open');
        for (const bay of [-2.6, 0, 2.6]) {
          const side = doors.some((a) => Math.abs(a.body.z - bay) < 0.7 && a.body.x < -1.2);
          const party = sim.doorBlock != null && sim.doorBlock.minZ <= bay && bay <= sim.doorBlock.maxZ;
          if (!side && !party) bad.push(`no flank at ${bay}`);
        }
        const mouthX = doorWallX() + 0.35;
        for (const bay of sim.openBays) {
          if (sim.crowd.noiseAt(mouthX, bay) > 0) bad.push(`mouth noise ${bay}`);
          if (sim.crowd.auraSlowAt(mouthX, bay) > 0) bad.push(`mouth stench ${bay}`);
        }
        if (sim.crowd.noiseAt(sim.player.body.x, sim.player.body.z) > 0) bad.push('spawn noise');
        if (sim.crowd.auraSlowAt(sim.player.body.x, sim.player.body.z) > 0) bad.push('spawn stench');
        const stenches = sim.crowd.agents.filter((a) => a.kind === 'stench' && !a.boss && a.mode === 'rider');
        if (stenches.some((a) => a.posted)) sawStench = true;
        if (id === 24 || id === 33) {
          const fam = sim.crowd.agents.filter((a) => a.kind === 'family' && !a.boss && a.mode === 'rider');
          const by = new Map<number, typeof fam>();
          for (const a of fam) {
            if (!a.clusterId) continue;
            const g = by.get(a.clusterId) ?? [];
            g.push(a);
            by.set(a.clusterId, g);
          }
          let seatedHere = false;
          for (const g of by.values()) {
            const kids = g.filter((a) => a.isKid && a.seated);
            if (!kids.length) continue;
            seatedHere = true;
            const parent = g.find((a) => !a.isKid && !a.seated && a.posted && Math.abs(a.body.x) < 0.9);
            if (kids.length !== 2 || !parent) bad.push(`family split kids=${kids.length}`);
            else {
              const z0 = Math.min(kids[0].body.z, kids[1].body.z);
              const z1 = Math.max(kids[0].body.z, kids[1].body.z);
              if (parent.body.z < z0 - 0.05 || parent.body.z > z1 + 0.05) bad.push('parent not between the children');
              if (Math.abs(parent.body.x) >= Math.abs(kids[0].body.x) - 0.05) bad.push('parent not in front of the seat');
            }
          }
          if (seatedHere) sawFamilySeat = true;
          else if (fam.length) bad.push('family present but none on a seat');
        }
        for (const a of stenches) {
          if (!a.posted) bad.push('stench not on the way out');
          for (const bay of sim.openBays) {
            if (Math.hypot(a.body.x - mouthX, a.body.z - bay) < TUNING.types.stench.auraRadius) bad.push('stench on mouth');
          }
        }
        if (stenches.length > 0 && stenches.every((a) => a.body.z > 1.6)) bad.push('stench only in the bottom pocket');
        if (bad.length) {
          console.error(`L${id} seed ${seed} car shape: ${bad.join('; ')}`);
          process.exit(1);
        }
      }
    };
    checkLoud(26, 2);
    checkLoud(64, 0);
    checkShape(26);
    checkShape(24);
    checkShape(33);
    const early = new Sim(LEVELS.find((l) => l.id === 19)!, modifiersFromSkills(defaultSkills()), mulberry32(1));
    if (early.crowd.agents.some((a) => a.seated || (a.posted && a.kind === 'normal'))) {
      console.error('L19 should still be an open car');
      process.exit(1);
    }
    if (!sawTwoDoor) {
      console.error('L64 never spawned a loudmouth to check the two-door detour');
      process.exit(1);
    }
    if (!sawStench) {
      console.error('L24 never spawned a stench on the way out');
      process.exit(1);
    }
    if (!sawFamilySeat) {
      console.error('L24/L33 never seated a family with a parent standing in front');
      process.exit(1);
    }
    console.log('loud layout ok');
  }

  // Shut near door: one static party blocks that mouth. An open near door has none.
  {
    const near = DOOR_BAYS[2];
    const mid = DOOR_BAYS[1];
    const openLv = new Sim(LEVELS.find((l) => l.id === 1)!, modifiersFromSkills(defaultSkills()), mulberry32(1));
    if (openLv.doorBlock) {
      console.error('L1 left door is open — no blocking party');
      process.exit(1);
    }
    const shutLv = new Sim(LEVELS.find((l) => l.id === 20)!, modifiersFromSkills(defaultSkills()), mulberry32(1));
    const block = shutLv.doorBlock;
    if (!block) {
      console.error('L20 missing the left-door blocking party');
      process.exit(1);
    }
    const covers = (z: number) => block.minZ <= z && z <= block.maxZ;
    if (!covers(near) || covers(mid) || block.maxX > -0.7 || block.minX < doorWallX()) {
      console.error('blocking party covers the wrong door', block);
      process.exit(1);
    }
    const boxed = shutLv.world.boxes.some(
      (b) => b.minX === block.minX && b.maxX === block.maxX && b.minZ === block.minZ && b.maxZ === block.maxZ,
    );
    if (!boxed) {
      console.error('blocking party is not one static box');
      process.exit(1);
    }
    const pl = shutLv.player.body;
    const hit =
      pl.x + pl.r > block.minX &&
      pl.x - pl.r < block.maxX &&
      pl.z + pl.r > block.minZ &&
      pl.z - pl.r < block.maxZ;
    if (hit) {
      console.error('blocking party covers the player spawn');
      process.exit(1);
    }
    console.log('door block ok');
  }

  // Seat AABB: benches must not overlap any door vestibule [bayZ ± doorHalf].
  {
    const sim = new Sim(LEVELS.find((l) => l.id === 1)!, modifiersFromSkills(defaultSkills()), mulberry32(1));
    const dh = TUNING.car.doorHalf;
    const hw = TUNING.car.halfWidth;
    let seatBoxes = 0;
    for (const box of sim.world.boxes) {
      const w = Math.abs(box.maxX - box.minX);
      const len = box.maxZ - box.minZ;
      // Seat colliders: ~0.62 wide, ≥0.7 long, both edges inside the car near ±halfWidth.
      if (w < 0.45 || w > 0.75 || len < 0.7) continue;
      const ax = Math.abs(box.minX);
      const bx = Math.abs(box.maxX);
      const nearSide = Math.min(ax, bx) > hw - 1.05 && Math.max(ax, bx) < hw - 0.02;
      if (!nearSide) continue;
      seatBoxes++;
      for (const bay of DOOR_BAYS) {
        const v0 = bay - dh;
        const v1 = bay + dh;
        const overlap = !(box.maxZ <= v0 + 1e-6 || box.minZ >= v1 - 1e-6);
        if (overlap) {
          console.error(`seat AABB overlaps vestibule bay=${bay}: z[${box.minZ.toFixed(3)},${box.maxZ.toFixed(3)}] vs [${v0},${v1}]`);
          process.exit(1);
        }
      }
    }
    if (seatBoxes < 2) {
      console.error(`expected ≥2 seat boxes, got ${seatBoxes}`);
      process.exit(1);
    }
    console.log(`seat AABB ok (${seatBoxes} benches, no vestibule overlap)`);
  }

  console.log(
    `runs=${RUNS}  workers=${WORKERS}  dt=${DT.toFixed(4)}  maxBodies=${TUNING.physics.maxBodies}  (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
  );
  console.log('char  lvl dens press timer | loadout      win%  medT  medLeft  <10s  bodies maxPen ms/step shove angry ults  loud  yld hit | target');
  let failures = 0;
  const rows: Record<string, unknown>[] = [];
  const heroBand: Record<string, number> = {};
  for (const char of CHARS) {
  for (const lv of levels) {
    for (const lo of loadEnv ?? DEFAULT_LOADOUTS(lv.id)) {
      const runs = results.filter((r) => r.level === lv.id && r.loadout === lo && (r.char ?? 'hero') === char).map((r) => r.run);
      const wins = runs.filter((r) => r.win);
      const wr = wins.length / runs.length;
      const medT = median(wins.map((r) => r.t));
      const medLeft = median(wins.map((r) => r.timeLeft));
      const fast = wins.filter((r) => r.t < 10).length / Math.max(1, runs.length);
      const bodies = Math.max(...runs.map((r) => r.maxBodies));
      const pen = Math.max(...runs.map((r) => r.maxPen));
      const avg = (k: keyof Run): number => runs.reduce((a, r) => a + (r[k] as number), 0) / runs.length;
      if (bodies > TUNING.physics.maxBodies) failures++;
      if (pen > 0.75) failures++;
      const tg = target(lv.id, lo);
      const mark = tg ? `${wr >= tg[0] - 1e-9 && wr <= tg[1] + 1e-9 ? 'ok ' : 'off'} ${Math.round(tg[0] * 100)}–${Math.round(tg[1] * 100)}%` : '';
      const key = `${lv.id}:${lo}`;
      if (char === 'hero') heroBand[key] = wr;
      const delta = char !== 'hero' && key in heroBand ? wr - heroBand[key] : 0;
      const deltaMark = char !== 'hero' ? ` Δ${delta >= 0 ? '+' : ''}${Math.round(delta * 100)}pp` : '';
      rows.push({
        char,
        level: lv.id,
        loadout: lo,
        runs: runs.length,
        winRate: wr,
        deltaVsHero: char === 'hero' ? 0 : delta,
        medT,
        medLeft,
        fast,
        timer: lv.timer,
        losses: runs.filter((r) => !r.win).map((r) => [+r.endX.toFixed(2), +r.endZ.toFixed(2)]),
        times: wins.map((r) => +r.t.toFixed(2)).sort((a, b) => a - b),
      });
      console.log(
        `${char.padEnd(5)} ${String(lv.id).padStart(3)} ${String(lv.density).padStart(4)} ${lv.pressure.toFixed(2)} ${String(lv.timer).padStart(5)} | ${lo.padEnd(11)} ${String(Math.round(wr * 100)).padStart(4)}% ${f1(medT)} ${f1(medLeft, 7)} ${String(Math.round(fast * 100)).padStart(4)}%  ${String(bodies).padStart(5)}  ${pen.toFixed(2)}  ${avg('stepMs').toFixed(3)} ${f1(avg('shoves'))} ${f1(avg('angryHits'))} ${f1(avg('ults'), 4)} ${f1(avg('loudDrain'), 5)} ${f1(avg('bossYields'), 4)} ${f1(avg('bossHits'), 3)} | ${mark}${deltaMark}`,
      );
    }
  }
  }
  if (process.env.JSON) writeFileSync(process.env.JSON, JSON.stringify(rows, null, 2));
  if (failures) {
    console.error(`\n${failures} sanity check(s) failed`);
    process.exit(1);
  }
  console.log('\nOK: no NaNs, body cap respected, overlap bounded.');
}
