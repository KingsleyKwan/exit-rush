import type { Lang } from '../i18n';
import { DEFAULT_AUDIO } from './Audio';
import { earnedSpForStarSum } from './stars';

export interface SkillState {
  str: number; // 0–60 filled, then ultimate via flag
  spd: number;
  /** Stamina branch (v0.6). Old saves used `wis` — see migrateLegacySkillSlot. */
  sta: number;
  ultStr: boolean;
  ultSpd: boolean;
  /** Stamina ultimate (v0.6). Old `ultWis` migrates here. One flag, never two. */
  ultSta: boolean;
  points: number;
  /**
   * Mage spell ids (wind / ice / gravity). Absent on the hero.
   * When this list is non-empty, it is the whole book — str/spd/sta are not mage power.
   */
  known?: string[];
}

/** v0.8 Mage spell loadouts. The book lives in `known` (wind / ice / gravity). */
export interface MageProgress {
  loadouts: SkillState[];
  active: number;
  /** Up to 3 spell ability ids per loadout slot. */
  spellBars: string[][];
}

/** v0.8 Tech kit stub (full grid/shop lands in a later pass). */
export interface TechProgress {
  items: Record<string, 0 | 1 | 2 | 3>;
  /** 0 = 2×2, 1 = 2×3. Saves may still say 2–4; reconcileTech clamps those. */
  gridTier: 0 | 1 | 2 | 3 | 4;
  sets: { placements: { id: string; tier: 1 | 2 | 3; x: number; y: number; rot: 0 | 1 | 2 | 3 }[] }[];
  activeSet: number;
  stock: Record<string, number>;
  ledger: Record<string, { replays: number; fast: boolean }>;
  consumableSpend: number;
  retroGranted: boolean;
  coinNotice: boolean;
  /** One-shot Hydraulic Gloves G1 for an empty first bag. Old saves default false. */
  starterGranted: boolean;
}

export type CharacterIdSave = 'hero' | 'mage' | 'tech';

/** v0.8.1: per-character run progress (clears / unlocks / boss cutscenes). */
export interface CharRunProgress {
  cleared: number[];
  clears: Record<string, number>;
  highestCleared: number;
  seenBosses: number[];
  /** Best clear elapsed time (s) per level id. */
  bestTime: Record<string, number>;
  /** Best star count (1–3) per level id. */
  bestStars: Record<string, number>;
}

/** User-facing graphics setting. `auto` picks low/high from device hints + an FPS probe. */
export type QualitySetting = 'auto' | 'low' | 'high';
/** Resolved render tier. */
export type QualityLevel = 'low' | 'high';

export interface SaveData {
  version: 1;
  lang: Lang;
  skills: SkillState;
  /**
   * Top-level clear mirrors of the *active* character (kept in sync by syncTopLevelProgress).
   * Prefer progressOf(save) / save.progress[id] for reads that care about a specific character.
   */
  highestCleared: number;
  cleared: number[];
  /** Clears per level id (active character mirror). */
  clears: Record<string, number>;
  /** v0.2.2: graphics setting (default `auto`). */
  quality: QualitySetting;
  /** v0.2.2: cached result of the auto-quality probe (null = not probed yet). */
  autoQuality: QualityLevel | null;
  /** v0.3: floating passenger-type icons above special passengers (default on). */
  typeIcons: boolean;
  /** v0.4: mixer — master / music / sfx volumes 0–1 and mute toggle. */
  masterVol: number;
  musicVol: number;
  sfxVol: number;
  muted: boolean;
  /** v0.5: passenger kinds whose intro card has been shown (or re-viewed from legend). */
  seenIntros: string[];
  /** Active-character mirror of boss cutscene flags (see progress[id].seenBosses). */
  seenBosses: number[];
  /** v0.5: first-run FTUE (auto L1 + ghost hand) completed. */
  ftueDone: boolean;
  /**
   * v0.7: three skill loadouts (配點1/2/3). Each stores its own allocation from the SAME earned total;
   * `skills` is always the active slot (kept in sync on switch / persist). `points` = earned − spent.
   */
  loadouts: SkillState[];
  activeLoadout: number;
  /** v0.7: one-time 「技能點已重新計算」 notice pending (economy change refunded a save). */
  respecNotice: boolean;
  /**
   * v0.8: selected character. v0.8.1: each character has its own clears / SP (see `progress`).
   */
  character: CharacterIdSave;
  /**
   * Verified non-consumables. Kept for offline / Airplane Mode.
   * A failed StoreKit read must not clear this.
   */
  entitlementCache: { mage: boolean; tech: boolean; noAds: boolean; at: number };
  mage: MageProgress;
  tech: TechProgress;
  /** Cosmetic "cleared with" marks per level (completionist; not unlock gates). */
  clearedWith: Record<string, CharacterIdSave[]>;
  trialsPlayed: Record<string, number>;
  /** v0.8.1: per-character cleared / unlocks / boss intros. */
  progress: Record<CharacterIdSave, CharRunProgress>;
  /** v0.8.1: one-time notice after mage spell points were refunded to match mage-only clears. */
  progressSplitNotice: boolean;
  /** v0.8.6: first boss contact already taught the temper-bar wear-down. */
  bossWearSeen: boolean;
  /** Display name for local leaderboards (empty until set / skipped). */
  displayName: string;
  /** True once the first-run rename sheet was shown (confirm or skip). */
  renameSeen: boolean;
  /** One-shot notice after SP was migrated to floor(best stars / 15). */
  starsSpNotice: boolean;
}

/** @deprecated Kept for old comments / tests; SP is floor(best stars / 15). */
export const SP_PER_CLEAR = 1;
/** @deprecated Replaced by floor(best stars / 15) (see STARS_PER_SKILL_POINT). */
export const LEVELS_PER_SKILL_POINT = 5;
export const LOADOUT_SLOTS = 3;

/**
 * @deprecated Star SP has no drip ladder. Returns null always so UI can hide the old progress line.
 */
export function skillPointDrip(_clearedCount: number): { into: number; step: number; remaining: number } | null {
  return null;
}
/**
 * Skills bought. One tree only — a book and branch power are never both counted.
 * Hero: each 10 power in a branch is one skill. An ultimate is one skill.
 * Partial power below the next 10 (old saves) does not count as an extra skill.
 * Mage: one point per id in `known`, once that list exists. Branch power is ignored.
 */
export function spentOf(s: SkillState): number {
  if (s.known && s.known.length > 0) return Math.min(10, s.known.length);
  return heroSpent(s);
}

function heroSpent(s: SkillState): number {
  const nodes = (v: number) => Math.min(6, Math.floor(Math.max(0, v) / 10));
  return nodes(s.str) + nodes(s.spd) + nodes(s.sta)
    + (s.ultStr ? 1 : 0) + (s.ultSpd ? 1 : 0) + (s.ultSta ? 1 : 0);
}

/** New ids, plus the old column ids mapped onto the same rank. iw before i and w. */
const WEATHER_ID = /^(iw|ig|wg|w|i|g)[1-4]$/;
const OLD_WEATHER: Record<string, string> = {
  wind_1: 'w1', wind_2: 'w2', wind_3: 'w3', wind_4: 'w4',
  ice_1: 'i1', ice_2: 'i2', ice_3: 'i3', ice_4: 'i4',
  grav_1: 'g1', grav_2: 'g2', grav_3: 'g3', grav_4: 'g4',
};
/**
 * Same graph as SpellTree.ts. This file must not import it.
 * Three lines leave the start. iw2 needs i2, w2, and iw1. iw3 needs i3, w3, and iw2.
 * iw4 needs iw3, not i4 or w4. Same shape for ig and wg.
 */
const WEATHER_NEED: Record<string, readonly string[]> = {
  w1: [], w2: ['w1'], w3: ['w2'], w4: ['w3'],
  i1: [], i2: ['i1'], i3: ['i2'], i4: ['i3'],
  g1: [], g2: ['g1'], g3: ['g2'], g4: ['g3'],
  iw1: ['i1', 'w1'], iw2: ['i2', 'w2', 'iw1'], iw3: ['i3', 'w3', 'iw2'], iw4: ['iw3'],
  ig1: ['i1', 'g1'], ig2: ['i2', 'g2', 'ig1'], ig3: ['i3', 'g3', 'ig2'], ig4: ['ig3'],
  wg1: ['w1', 'g1'], wg2: ['w2', 'g2', 'wg1'], wg3: ['w3', 'g3', 'wg2'], wg4: ['wg3'],
};

function mapWeatherId(id: string): string | null {
  const next = OLD_WEATHER[id] ?? id;
  return WEATHER_ID.test(next) && WEATHER_NEED[next] ? next : null;
}

function weatherLine(id: string): string {
  if (id.startsWith('iw') || id.startsWith('ig') || id.startsWith('wg')) return id.slice(0, 2);
  return id.slice(0, 1);
}

/** Rank-4 ids share an element when one letter sits in both line names. */
function rank4Shares(a: string, b: string): boolean {
  if (!a.endsWith('4') || !b.endsWith('4')) return false;
  const ea = weatherLine(a);
  const eb = weatherLine(b);
  const parts = (s: string) => (s.length === 2 ? [s[0], s[1]] : [s]);
  return parts(ea).some((e) => parts(eb).includes(e));
}

/**
 * Keep ids that are in the book, whose needs are already kept, and that do not
 * clash with a kept last rank. Dropped ids give the point back through spentOf.
 */
function cleanKnown(ids: readonly string[]): string[] {
  const pool: string[] = [];
  for (const raw of ids) {
    const id = mapWeatherId(raw);
    if (!id || pool.includes(id)) continue;
    pool.push(id);
  }
  const out: string[] = [];
  let progressed = true;
  while (progressed && out.length < 10) {
    progressed = false;
    for (const id of pool) {
      if (out.length >= 10 || out.includes(id)) continue;
      if (!WEATHER_NEED[id].every((req) => out.includes(req))) continue;
      if (id.endsWith('4') && out.some((k) => rank4Shares(id, k))) continue;
      out.push(id);
      progressed = true;
    }
  }
  return out;
}

/** One id per line, upgraded to the best rank she still knows. */
function upgradeBar(ids: readonly string[], known: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = mapWeatherId(raw);
    if (!id) continue;
    const line = weatherLine(id);
    if (seen.has(line)) continue;
    let best = '';
    let rank = 0;
    for (const k of known) {
      if (weatherLine(k) !== line) continue;
      const n = Number(k.slice(line.length));
      if (n > rank) { rank = n; best = k; }
    }
    if (!best) continue;
    seen.add(line);
    out.push(best);
    if (out.length >= 6) break;
  }
  return out;
}
/**
 * Skill points earned from a cleared-id list (legacy). Prefer earnedFromProgress / earnedFromStars.
 * Kept so call sites that only have cleared[] still compile during migration; returns 0
 * so normalizeSave must use bestStars instead.
 */
export function earnedFrom(cleared: readonly number[]): number {
  // Legacy: each cleared id counts as 1★, using the same front-loaded SP curve.
  return earnedSpForStarSum(new Set(cleared).size);
}

/** Total clamped best stars for a character (cleared + orphan keys). */
export function sumStarsOfProgress(p: Pick<CharRunProgress, 'bestStars' | 'cleared'>): number {
  let sum = 0;
  const stars = p.bestStars ?? {};
  const seen = new Set<string>();
  for (const id of p.cleared) {
    const k = String(id);
    seen.add(k);
    const s = stars[k];
    sum += typeof s === 'number' && Number.isFinite(s) ? Math.min(3, Math.max(0, Math.floor(s))) : 1;
  }
  for (const [k, v] of Object.entries(stars)) {
    if (seen.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) sum += Math.min(3, Math.floor(v));
  }
  return sum;
}

/** Hero/mage earned SP from front-loaded best-star thresholds. */
export function earnedFromProgress(p: Pick<CharRunProgress, 'bestStars' | 'cleared'>): number {
  return earnedSpForStarSum(sumStarsOfProgress(p));
}
/** Re-derive `points` from earned − spent; refund everything if over-spent. Returns [state, wasRefunded]. */
export function reconcileSlot(s: SkillState, earned: number): [SkillState, boolean] {
  const spent = spentOf(s);
  if (spent > earned) return [{ ...defaultSkills(), points: earned }, true];
  return [{ ...s, points: earned - spent }, false];
}

export function emptyProgress(): CharRunProgress {
  return { cleared: [], clears: {}, highestCleared: 0, seenBosses: [], bestTime: {}, bestStars: {} };
}

function normalizeProgress(raw: Partial<CharRunProgress> | null | undefined): CharRunProgress {
  const cleared = Array.isArray(raw?.cleared)
    ? [...new Set(raw!.cleared!.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)))]
    : [];
  const clears: Record<string, number> = {};
  if (raw?.clears && typeof raw.clears === 'object') {
    for (const [k, v] of Object.entries(raw.clears)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) clears[k] = Math.floor(v);
    }
  }
  for (const id of cleared) if (!clears[String(id)]) clears[String(id)] = 1;
  const highestCleared = Math.max(
    typeof raw?.highestCleared === 'number' && Number.isFinite(raw.highestCleared) ? raw.highestCleared : 0,
    ...cleared,
    0,
  );
  const seenBosses = Array.isArray(raw?.seenBosses)
    ? [...new Set(raw!.seenBosses!.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= 100))]
    : [];
  const bestTime: Record<string, number> = {};
  if (raw?.bestTime && typeof raw.bestTime === 'object') {
    for (const [k, v] of Object.entries(raw.bestTime)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) bestTime[k] = v;
    }
  }
  const bestStars: Record<string, number> = {};
  if (raw?.bestStars && typeof raw.bestStars === 'object') {
    for (const [k, v] of Object.entries(raw.bestStars)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 1) bestStars[k] = Math.min(3, Math.floor(v));
    }
  }
  // Migrate: cleared levels without stars → 1★ each.
  for (const id of cleared) {
    const k = String(id);
    if (!bestStars[k]) bestStars[k] = 1;
  }
  return { cleared, clears, highestCleared, seenBosses, bestTime, bestStars };
}

/** True when no character has cleared anything (cold profile / empty progress). */
export function isVirginProgress(save: Pick<SaveData, 'progress'>): boolean {
  for (const id of ['hero', 'mage', 'tech'] as const) {
    const p = save.progress[id];
    if (p && (p.highestCleared > 0 || p.cleared.length > 0)) return false;
  }
  return true;
}

/**
 * First-run L1 FTUE: hold the door clock + show the green-door ghost.
 * Any character on a virgin save (or while ftueDone is still false).
 */
export function shouldFtueHold(save: SaveData, levelId: number, trial: boolean): boolean {
  if (trial || levelId !== 1) return false;
  if (!save.ftueDone) return true;
  // Repair: ftueDone stuck true with zero clears still gets the hold.
  return isVirginProgress(save);
}

/** Active (or named) character's run progress. */
export function progressOf(save: Pick<SaveData, 'progress' | 'character'>, id?: CharacterIdSave): CharRunProgress {
  const key = id ?? save.character;
  return save.progress[key] ?? emptyProgress();
}

/** Copy active character progress into top-level mirrors (cleared / clears / highest / seenBosses). */
export function syncTopLevelProgress(save: SaveData): void {
  const p = progressOf(save);
  save.cleared = [...p.cleared];
  save.clears = { ...p.clears };
  save.highestCleared = p.highestCleared;
  save.seenBosses = [...p.seenBosses];
}

/** Record a clear for the active character. Returns clear count + whether it was a first clear. */
export function recordClear(save: SaveData, levelId: number): { count: number; first: boolean } {
  const p = progressOf(save);
  const key = String(levelId);
  const count = (p.clears[key] ?? 0) + 1;
  p.clears[key] = count;
  const first = !p.cleared.includes(levelId);
  if (first) p.cleared.push(levelId);
  p.highestCleared = Math.max(p.highestCleared, levelId);
  save.progress[save.character] = p;
  syncTopLevelProgress(save);
  return { count, first };
}

/**
 * Update best time / best stars for the active character after a clear.
 * Returns previous best stars, new best stars, and SP delta (0 if no improvement).
 */
export function recordClearMeta(
  save: SaveData,
  levelId: number,
  elapsed: number,
  stars: number,
): { prevStars: number; bestStars: number; spDelta: number; bestTime: number; timeImproved: boolean } {
  const p = progressOf(save);
  const key = String(levelId);
  const prevStars = p.bestStars[key] ?? 0;
  const nextStars = Math.min(3, Math.max(1, Math.floor(stars)));
  const bestStars = Math.max(prevStars, nextStars);
  p.bestStars[key] = bestStars;
  const prevTime = p.bestTime[key];
  let timeImproved = false;
  let bestTime = typeof prevTime === 'number' ? prevTime : elapsed;
  if (typeof prevTime !== 'number' || elapsed < prevTime) {
    p.bestTime[key] = elapsed;
    bestTime = elapsed;
    timeImproved = typeof prevTime === 'number';
  } else {
    bestTime = prevTime;
  }
  save.progress[save.character] = p;
  syncTopLevelProgress(save);
  const spDelta = Math.max(0, bestStars - prevStars);
  return { prevStars, bestStars, spDelta, bestTime, timeImproved };
}

/** Save key (v0.6.3: renamed with the repo → `exit-rush`). */
export const SAVE_KEY = 'exit-rush-v1';
const KEY = SAVE_KEY;
const KEY_PREFIX = 'exit-rush';
/**
 * Legacy key prefix from pre-rename builds (old repo/package name). Built from parts on purpose
 * so the old operator-like letters never appear literally in the source (or, unlike
 * a string concat, in the minified bundle — esbuild doesn't fold Array#join).
 */
const LEGACY_PREFIX = ['hk', ['m', 't', 'r'].join(''), 'exit-rush'].join('-');

/** Minimal Storage surface (lets the sim test pass a fake). */
export interface KeyValueStore {
  readonly length: number;
  key(i: number): string | null;
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

/**
 * One-time migration of every pre-rename key (`<legacy>-v1`, plus any other `<legacy>…` keys such
 * as settings) to the matching new `exit-rush…` key. An existing new key always wins (never
 * overwritten); the legacy key is deleted either way. Returns the migrated new key names.
 */
export function migrateLegacyKeys(store: KeyValueStore): string[] {
  const legacy: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k && k.startsWith(LEGACY_PREFIX)) legacy.push(k);
  }
  const moved: string[] = [];
  for (const oldKey of legacy) {
    const newKey = KEY_PREFIX + oldKey.slice(LEGACY_PREFIX.length);
    const v = store.getItem(oldKey);
    if (v != null && store.getItem(newKey) == null) {
      store.setItem(newKey, v);
      moved.push(newKey);
    }
    // Only drop the old key once the new one is safely present.
    if (store.getItem(newKey) != null) store.removeItem(oldKey);
  }
  return moved;
}

let migrated = false;
function migrateOnce(): void {
  if (migrated) return;
  migrated = true;
  try {
    migrateLegacyKeys(localStorage);
  } catch {
    /* storage blocked / quota — keep legacy data untouched */
  }
}

/**
 * In-memory fallback used when localStorage is unavailable (Safari private mode,
 * quota exceeded, storage blocked). Progress then lasts for the session only.
 */
let memory: string | null = null;
/**
 * When localStorage cannot take the native blob, `loadSave` must use this
 * copy. Otherwise an older localStorage value or a fresh default wins.
 */
let preferMemory = false;

/** Plant a JSON blob for `loadSave` without writing localStorage. */
export function seedMemorySave(json: string, prefer: boolean): void {
  memory = json;
  preferMemory = prefer;
}

export function defaultSkills(): SkillState {
  return {
    str: 0,
    spd: 0,
    sta: 0,
    ultStr: false,
    ultSpd: false,
    ultSta: false,
    points: 0,
  };
}

/**
 * Raw skill blob. Web `localStorage` and iOS Preferences both store this shape
 * inside `exit-rush-v1`. `loadSave` is the only reader, so both platforms share
 * `migrateLegacySkillSlot`.
 */
interface LegacySkillBlob {
  str?: unknown;
  spd?: unknown;
  sta?: unknown;
  ultStr?: unknown;
  ultSpd?: unknown;
  ultSta?: unknown;
  /** Pre-v0.6 wisdom fill. Never added to `sta`. */
  wis?: unknown;
  /** Pre-v0.6 wisdom ultimate. Folded into the single `ultSta` flag. */
  ultWis?: unknown;
  known?: unknown;
}

const BRANCH_CAP = 60;

function nonNeg(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function capBranch(v: unknown): number {
  const n = nonNeg(v);
  return Math.min(BRANCH_CAP, Math.floor(n ?? 0));
}

/**
 * Wisdom → stamina without stacking.
 * A present `sta` wins, including explicit 0 (a respec must not resurrect `wis`).
 * `ultSta` and `ultWis` collapse to one boolean. True | true is still one ultimate.
 */
function adoptBranches(raw: LegacySkillBlob): SkillState {
  const staGiven = nonNeg(raw.sta);
  const wis = nonNeg(raw.wis) ?? 0;
  return {
    str: capBranch(raw.str),
    spd: capBranch(raw.spd),
    sta: Math.min(BRANCH_CAP, Math.floor(staGiven ?? wis)),
    ultStr: raw.ultStr === true,
    ultSpd: raw.ultSpd === true,
    ultSta: raw.ultSta === true || raw.ultWis === true,
    points: 0,
  };
}

/**
 * Legacy skill / spell migration. One tree's stats come out.
 *
 * - Hero: drop `known`. Spell ids must not spend constellation points or sit
 *   on the same slot as str/spd/sta.
 * - Mage, weather book present: zero str/spd/sta and ultimates. Alias ids
 *   (`wind_1` and `w1`) collapse to one entry. Hero power is not kept beside
 *   the book, so the two trees cannot both modify a run.
 * - Mage, empty book but branch power: the retired fire / lightning book.
 *   Refund it. Those numbers are not retargeted onto wind / ice / gravity.
 *
 * Idempotent: the result has no `wis` / `ultWis`, and a second pass does not
 * raise any fill or add a second ultimate.
 */
export function migrateLegacySkillSlot(
  raw: unknown,
  tree: 'hero' | 'mage',
): { state: SkillState; attackBook: boolean } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as LegacySkillBlob;
  const base = adoptBranches(o);
  if (tree === 'hero') return { state: base, attackBook: false };

  const hadList = Array.isArray(o.known);
  const known = hadList
    ? cleanKnown((o.known as unknown[]).filter((id): id is string => typeof id === 'string'))
    : [];
  const attackBook = known.length === 0 && heroSpent(base) > 0;
  if (attackBook) return { state: { ...defaultSkills(), points: 0, known: [] }, attackBook: true };
  if (!hadList) return { state: base, attackBook: false };
  if (known.length === 0) return { state: { ...base, known: [] }, attackBook: false };
  return {
    state: {
      str: 0,
      spd: 0,
      sta: 0,
      ultStr: false,
      ultSpd: false,
      ultSta: false,
      points: 0,
      known,
    },
    attackBook: false,
  };
}

/** One cast per line. Old ids map onto the best rank she still knows. */
export function migrateLegacySpellBar(ids: readonly string[], known: readonly string[]): string[] {
  return upgradeBar(ids, known);
}

export function defaultSave(): SaveData {
  return {
    version: 1,
    lang: 'zh-HK',
    skills: defaultSkills(),
    highestCleared: 0,
    cleared: [],
    clears: {},
    quality: 'auto',
    autoQuality: null,
    typeIcons: true,
    masterVol: DEFAULT_AUDIO.master,
    musicVol: DEFAULT_AUDIO.music,
    sfxVol: DEFAULT_AUDIO.sfx,
    muted: DEFAULT_AUDIO.muted,
    seenIntros: [],
    seenBosses: [],
    ftueDone: false,
    loadouts: [defaultSkills(), defaultSkills(), defaultSkills()],
    activeLoadout: 0,
    respecNotice: false,
    character: 'hero',
    entitlementCache: { mage: false, tech: false, noAds: false, at: 0 },
    mage: {
      loadouts: [defaultSkills(), defaultSkills(), defaultSkills()],
      active: 0,
      spellBars: [[], [], []],
    },
    tech: {
      items: {},
      gridTier: 0,
      sets: [{ placements: [] }, { placements: [] }, { placements: [] }],
      activeSet: 0,
      stock: {},
      ledger: {},
      consumableSpend: 0,
      retroGranted: false,
      coinNotice: false,
      starterGranted: false,
    },
    clearedWith: {},
    trialsPlayed: {},
    progress: { hero: emptyProgress(), mage: emptyProgress(), tech: emptyProgress() },
    progressSplitNotice: false,
    bossWearSeen: false,
    displayName: '',
    renameSeen: false,
    starsSpNotice: false,
  };
}

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
const vol = (v: unknown, d: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return d;
  return Math.min(1, Math.max(0, v));
};

/** Merge a parsed (possibly old / partial / corrupted) save over defaults. */
export function normalizeSave(parsed: Partial<SaveData> | null | undefined): SaveData {
  const d = defaultSave();
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return d;
  const sk = (parsed.skills ?? {}) as LegacySkillBlob;
  const cleared = Array.isArray(parsed.cleared)
    ? [...new Set(parsed.cleared.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)))]
    : [];
  const clears: Record<string, number> = {};
  if (parsed.clears && typeof parsed.clears === 'object') {
    for (const [k, v] of Object.entries(parsed.clears)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) clears[k] = Math.floor(v);
    }
  }
  for (const id of cleared) if (!clears[String(id)]) clears[String(id)] = 1;
  const q = parsed.quality;
  const aq = parsed.autoQuality;
  // v0.8.1: build per-character progress BEFORE reconciling SP.
  const rawCwEarly = (parsed as { clearedWith?: Record<string, unknown> }).clearedWith;
  const clearedWithEarly: Record<string, CharacterIdSave[]> = {};
  if (rawCwEarly && typeof rawCwEarly === 'object') {
    for (const [k, v] of Object.entries(rawCwEarly)) {
      if (Array.isArray(v)) {
        clearedWithEarly[k] = [...new Set(v.filter((c): c is CharacterIdSave => c === 'hero' || c === 'mage' || c === 'tech'))];
      }
    }
  }
  const rawProgress = (parsed as { progress?: Partial<Record<CharacterIdSave, Partial<CharRunProgress>>> }).progress;
  const migratingSplit = !(rawProgress && typeof rawProgress === 'object' && rawProgress.hero);
  let progress: Record<CharacterIdSave, CharRunProgress>;
  if (!migratingSplit) {
    progress = {
      hero: normalizeProgress(rawProgress!.hero),
      mage: normalizeProgress(rawProgress!.mage),
      tech: normalizeProgress(rawProgress!.tech),
    };
  } else {
    // Pre-0.8.1: all top-level clears belong to hero. Mage/tech seed only from clearedWith marks.
    const heroProg = normalizeProgress({
      cleared,
      clears,
      highestCleared: num(parsed.highestCleared, 0),
      seenBosses: Array.isArray(parsed.seenBosses) ? parsed.seenBosses as number[] : [],
    });
    const fromMarks = (id: CharacterIdSave): CharRunProgress => {
      const ids: number[] = [];
      for (const [k, chars] of Object.entries(clearedWithEarly)) {
        if (chars.includes(id)) {
          const n = Number(k);
          if (Number.isFinite(n)) ids.push(n);
        }
      }
      const clearsMap: Record<string, number> = {};
      for (const idn of ids) clearsMap[String(idn)] = clears[String(idn)] ?? 1;
      return normalizeProgress({ cleared: ids, clears: clearsMap, highestCleared: ids.length ? Math.max(...ids) : 0, seenBosses: [] });
    };
    progress = { hero: heroProg, mage: fromMarks('mage'), tech: fromMarks('tech') };
  }

  // Detect one-shot SP migration from floor(clears/5) → floor(best stars / 15).
  const legacyHeroSp = Math.floor(progress.hero.cleared.length / LEVELS_PER_SKILL_POINT) * SP_PER_CLEAR;
  const starHeroSp = earnedFromProgress(progress.hero);
  const rawHeroBest = (rawProgress && typeof rawProgress === 'object' && rawProgress.hero && typeof rawProgress.hero === 'object')
    ? (rawProgress.hero as { bestStars?: Record<string, unknown> }).bestStars
    : undefined;
  const hadMissingStars = progress.hero.cleared.some((id) => !(rawHeroBest && String(id) in rawHeroBest));
  const starsMigrating =
    migratingSplit
    || (hadMissingStars && progress.hero.cleared.length > 0 && starHeroSp !== legacyHeroSp)
    || (hadMissingStars && progress.hero.cleared.length >= LEVELS_PER_SKILL_POINT);

  // Hero SP from best stars (not shared).
  const heroEarned = earnedFromProgress(progress.hero);
  const active = Number.isInteger(parsed.activeLoadout) && (parsed.activeLoadout as number) >= 0 && (parsed.activeLoadout as number) < LOADOUT_SLOTS ? (parsed.activeLoadout as number) : 0;
  const rawSlots = Array.isArray(parsed.loadouts) ? parsed.loadouts : [];
  let refunded = false;
  const loadouts: SkillState[] = [];
  for (let i = 0; i < LOADOUT_SLOTS; i++) {
    // Active slot follows top-level `skills` (the mirror). Other slots migrate on their own.
    const src = i === active ? sk : (rawSlots[i] ?? {});
    const [slot, r] = reconcileSlot(migrateLegacySkillSlot(src, 'hero').state, heroEarned);
    loadouts.push(slot);
    refunded ||= r;
  }

  // v0.8 character layer (defaults keep v0.7 hero saves intact).
  const rawChar = (parsed as { character?: string }).character;
  const character: CharacterIdSave = rawChar === 'mage' || rawChar === 'tech' || rawChar === 'hero' ? rawChar : 'hero';
  const ec = (parsed as { entitlementCache?: Partial<{ mage: boolean; tech: boolean; noAds: boolean; at: number }> }).entitlementCache ?? {};
  const entitlementCache = {
    mage: ec.mage === true,
    tech: ec.tech === true,
    noAds: ec.noAds === true,
    at: typeof ec.at === 'number' && Number.isFinite(ec.at) ? ec.at : 0,
  };
  const rawMage = (parsed as { mage?: Partial<MageProgress> }).mage ?? {};
  const mageActive = Number.isInteger(rawMage.active) && (rawMage.active as number) >= 0 && (rawMage.active as number) < LOADOUT_SLOTS ? (rawMage.active as number) : 0;
  const mageRawSlots = Array.isArray(rawMage.loadouts) ? rawMage.loadouts : [];
  const mageEarned = earnedFromProgress(progress.mage);
  let mageRefunded = false;
  let weatherRefund = false;
  const slotRefunds: boolean[] = [];
  const mageLoadouts: SkillState[] = [];
  for (let i = 0; i < LOADOUT_SLOTS; i++) {
    const migrated = migrateLegacySkillSlot(mageRawSlots[i] ?? {}, 'mage');
    if (migrated.attackBook) weatherRefund = true;
    slotRefunds.push(migrated.attackBook);
    const [slot, r] = reconcileSlot(migrated.state, mageEarned);
    mageLoadouts.push(slot);
    mageRefunded ||= r || migrated.attackBook;
  }
  const rawBars = Array.isArray(rawMage.spellBars) ? rawMage.spellBars : [];
  const spellBars: string[][] = [];
  for (let i = 0; i < LOADOUT_SLOTS; i++) {
    const known = mageLoadouts[i].known ?? [];
    const mapped = Array.isArray(rawBars[i])
      ? rawBars[i].filter((s): s is string => typeof s === 'string')
      : [];
    let bar = migrateLegacySpellBar(mapped, known);
    // Fresh mage after refund: clear bars so defaults re-apply on next open.
    if (slotRefunds[i] || (mageRefunded && mageEarned === 0)) bar = [];
    spellBars.push(bar);
  }
  const rawTech = (parsed as { tech?: Partial<TechProgress> }).tech ?? {};
  const tech: TechProgress = {
    items: rawTech.items && typeof rawTech.items === 'object' ? { ...rawTech.items } as TechProgress['items'] : {},
    gridTier: ([0, 1, 2, 3, 4] as const).includes(rawTech.gridTier as 0) ? (rawTech.gridTier as 0 | 1 | 2 | 3 | 4) : 0,
    sets: Array.isArray(rawTech.sets) && rawTech.sets.length
      ? rawTech.sets.slice(0, 3).map((s) => ({ placements: Array.isArray(s?.placements) ? s.placements : [] }))
      : [{ placements: [] }, { placements: [] }, { placements: [] }],
    activeSet: Number.isInteger(rawTech.activeSet) && (rawTech.activeSet as number) >= 0 && (rawTech.activeSet as number) < 3 ? (rawTech.activeSet as number) : 0,
    stock: rawTech.stock && typeof rawTech.stock === 'object' ? { ...rawTech.stock } : {},
    ledger: rawTech.ledger && typeof rawTech.ledger === 'object' ? { ...rawTech.ledger } : {},
    consumableSpend: num(rawTech.consumableSpend, 0),
    retroGranted: rawTech.retroGranted === true,
    coinNotice: rawTech.coinNotice === true,
    starterGranted: rawTech.starterGranted === true,
  };
  while (tech.sets.length < 3) tech.sets.push({ placements: [] });
  const clearedWith = clearedWithEarly;
  const trialsPlayed: Record<string, number> = {};
  const rawTr = (parsed as { trialsPlayed?: Record<string, unknown> }).trialsPlayed;
  if (rawTr && typeof rawTr === 'object') {
    for (const [k, v] of Object.entries(rawTr)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) trialsPlayed[k] = Math.floor(v);
    }
  }
  const progressSplitNotice =
    (parsed as { progressSplitNotice?: boolean }).progressSplitNotice === true
    || (migratingSplit && mageRefunded);
  const bossWearSeen = (parsed as { bossWearSeen?: boolean }).bossWearSeen === true;

  const out: SaveData = {
    version: 1,
    lang: parsed.lang === 'en' || parsed.lang === 'zh-HK' ? parsed.lang : d.lang,
    skills: { ...loadouts[active] },
    highestCleared: 0,
    cleared: [],
    clears: {},
    quality: q === 'low' || q === 'high' || q === 'auto' ? q : 'auto',
    autoQuality: aq === 'low' || aq === 'high' ? aq : null,
    typeIcons: typeof parsed.typeIcons === 'boolean' ? parsed.typeIcons : true,
    masterVol: vol(parsed.masterVol, d.masterVol),
    musicVol: vol(parsed.musicVol, d.musicVol),
    sfxVol: vol(parsed.sfxVol, d.sfxVol),
    muted: typeof parsed.muted === 'boolean' ? parsed.muted : false,
    seenIntros: Array.isArray(parsed.seenIntros)
      ? [...new Set(parsed.seenIntros.filter((s): s is string => typeof s === 'string'))]
      : [],
    seenBosses: [],
    ftueDone: parsed.ftueDone === true,
    loadouts,
    activeLoadout: active,
    respecNotice: parsed.respecNotice === true || refunded || (weatherRefund && !migratingSplit),
    character,
    entitlementCache,
    mage: { loadouts: mageLoadouts, active: mageActive, spellBars },
    tech,
    clearedWith,
    trialsPlayed,
    progress,
    progressSplitNotice,
    bossWearSeen,
    displayName: typeof (parsed as { displayName?: unknown }).displayName === 'string'
      ? String((parsed as { displayName: string }).displayName).trim().slice(0, 16)
      : '',
    renameSeen: (parsed as { renameSeen?: unknown }).renameSeen === true,
    starsSpNotice: (parsed as { starsSpNotice?: unknown }).starsSpNotice === true || starsMigrating,
  };
  syncTopLevelProgress(out);
  // Cold profile repair: never skip L1 FTUE when nobody has cleared a level.
  if (isVirginProgress(out)) out.ftueDone = false;
  // Empty save defaults: hero + zh-HK unless the player already picked otherwise
  // (character/lang from parsed are kept). Virgin + missing character → hero.
  if (isVirginProgress(out) && (parsed as { character?: string }).character == null) {
    out.character = 'hero';
  }
  if (isVirginProgress(out) && (parsed as { lang?: string }).lang == null) {
    out.lang = 'zh-HK';
  }
  return out;
}

function readRaw(): string | null {
  migrateOnce();
  if (preferMemory && memory != null) return memory;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw != null) return raw;
  } catch {
    /* storage blocked — fall through to memory */
  }
  return memory;
}

export function loadSave(): SaveData {
  try {
    const raw = readRaw();
    if (!raw) return defaultSave();
    return normalizeSave(JSON.parse(raw) as Partial<SaveData>);
  } catch {
    return defaultSave();
  }
}

/**
 * Persist the save. Never throws: on failure the data is kept in memory for this
 * session and `false` is returned so the caller can warn the player once.
 *
 * On iOS cold start this stays closed until `saveBridge` finishes reading
 * Preferences. A default blob must not land in localStorage or the native
 * mirror before that read — that used to replace the on-device save.
 */
let durableSaves = true;
let mirrorSave: ((json: string) => void) | null = null;

/** Block disk / native writes. In-memory `SaveData` objects are left as they are. */
export function holdDurableSaves(): void {
  durableSaves = false;
}

/** Re-open disk / native writes after hydration. */
export function releaseDurableSaves(): void {
  durableSaves = true;
}

/** Native shell registers a Preferences mirror. Web leaves this unset. */
export function setSaveMirror(fn: ((json: string) => void) | null): void {
  mirrorSave = fn;
}

/**
 * StoreKit flags only. Level stars, coins, clears, and loadouts stay put.
 * Safe to call on every refresh / restore.
 */
export function patchEntitlementCache(
  save: SaveData,
  cache: { mage: boolean; tech: boolean; noAds: boolean },
): void {
  const mage = cache.mage === true;
  const tech = cache.tech === true;
  save.entitlementCache = {
    mage,
    tech,
    noAds: cache.noAds === true || mage || tech,
    at: Date.now(),
  };
}

export function writeSave(data: SaveData): boolean {
  // Dropped on purpose: hydration has not finished, so this must not become
  // the blob that replaces Preferences.
  if (!durableSaves) return true;
  // v0.7: the active loadout slot mirrors `skills`.
  if (Array.isArray(data.loadouts) && data.loadouts[data.activeLoadout]) data.loadouts[data.activeLoadout] = { ...data.skills };
  // v0.8.1: keep top-level cleared mirrors equal to the active character.
  if (data.progress) syncTopLevelProgress(data);
  let json: string;
  try {
    json = JSON.stringify(data);
  } catch {
    return false;
  }
  memory = json;
  preferMemory = false;
  try {
    localStorage.setItem(KEY, json);
    mirrorSave?.(json);
    return true;
  } catch {
    // Session copy wins when the disk write failed (quota / blocked storage).
    preferMemory = true;
    return false;
  }
}
