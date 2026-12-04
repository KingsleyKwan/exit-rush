/**
 * CharacterDef layer (v0.8) — pure data, no three.js.
 * Name avoids clashing with render-side `characters.ts`.
 * See docs/CHARACTERS.md.
 */
import { SKILL_NODES, ULT_DEFS, modifiersFromSkills, type Branch, type SkillModifiers, type SkillNodeDef } from './SkillTree';
import { SPELL_NODES, SPELL_ULT_DEFS, modifiersFromSpells, type SpellSchool } from './SpellTree';
import type { SaveData, SkillState } from './storage';
import { TUNING } from './sim/tuning';
import { resolveKit, type ActiveKit } from './techKit';

export type CharacterId = 'hero' | 'mage' | 'tech';
export type ProgressionKind = 'tree' | 'shop';
export type SkinId = 'hero' | 'mage' | 'tech';

export interface BaseStats {
  mass: number;
  pushMul: number;
  speedMul: number;
  staminaMax: number;
  staminaRegen: number;
  manaMax?: number;
  manaRegen?: number;
}

export interface TreeDef {
  kind: 'tree';
  /** Branch ids used by the hero spend UI. The mage book does not spend these. */
  branches: Branch[];
  colours: Record<Branch, string>;
  nodes: SkillNodeDef[];
  ults: typeof ULT_DEFS;
  /** i18n key prefix for branch labels. */
  labelKey: 'hero' | 'mage';
}

export interface CharacterDef {
  id: CharacterId;
  nameEn: string;
  nameZh: string;
  pitchEn: string;
  pitchZh: string;
  skin: SkinId;
  base: BaseStats;
  progression: TreeDef | { kind: 'shop' };
  entitlement?: 'mage' | 'tech';
  hud: { resource2?: 'mana'; maxActives: number };
  /** Playstyle icons for the select card. */
  styleIcons: [string, string, string];
}

/** Hero tree — existing SKILL_NODES / ULT_DEFS without changing ids. */
export const HERO_TREE: TreeDef = {
  kind: 'tree',
  branches: ['str', 'spd', 'sta'],
  colours: { str: '#e57373', spd: '#64b5f6', sta: '#81c784' },
  nodes: SKILL_NODES,
  ults: ULT_DEFS,
  labelKey: 'hero',
};

/** Mage spellbook — wind, ice, gravity. Not the hero's three arms. */
export const SPELL_TREE: TreeDef = {
  kind: 'tree',
  branches: ['str', 'spd', 'sta'],
  colours: { str: '#26a69a', spd: '#fb8c00', sta: '#1e88e5' },
  nodes: SPELL_NODES as unknown as SkillNodeDef[],
  ults: SPELL_ULT_DEFS as unknown as typeof ULT_DEFS,
  labelKey: 'mage',
};

export const CHARACTERS: Record<CharacterId, CharacterDef> = {
  hero: {
    id: 'hero',
    nameEn: 'Office Worker',
    nameZh: '上班族',
    pitchEn: 'Brawler: shoulder-shove triggers Rush speed!',
    pitchZh: '硬撼衝鋒：推中即爆「衝勁」加速！',
    skin: 'hero',
    base: {
      mass: 1.35,
      pushMul: 1.08,
      speedMul: 1.0,
      staminaMax: 100,
      staminaRegen: 13,
    },
    progression: HERO_TREE,
    hud: { maxActives: 3 },
    styleIcons: ['str', 'spd', 'sta'],
  },
  mage: {
    id: 'mage',
    nameEn: 'Katie',
    nameZh: '凱婷',
    pitchEn: 'Nimble caster: fast footwork, wind, ice & gravity!',
    pitchZh: '輕盈法師：高速走位，風・冰・重力控場！',
    skin: 'mage',
    base: {
      mass: TUNING.mage?.baseMass ?? 0.98,
      pushMul: TUNING.mage?.pushMul ?? 0.85,
      speedMul: TUNING.mage?.speedMul ?? 1.15,
      staminaMax: TUNING.mage?.staminaMax ?? 100,
      staminaRegen: TUNING.mage?.staminaRegen ?? 14,
      manaMax: TUNING.mage?.manaMax ?? 135,
      manaRegen: TUNING.mage?.manaRegen ?? 14,
    },
    progression: SPELL_TREE,
    entitlement: 'mage',
    hud: { resource2: 'mana', maxActives: 6 },
    styleIcons: ['wind', 'ice', 'grav'],
  },
  tech: {
    id: 'tech',
    nameEn: 'Gear L',
    nameZh: '裝備L',
    pitchEn: 'Gadget tactician: starter Turbo Fan + backpack kit!',
    pitchZh: '裝備戰術家：開局即有手提風扇＋背囊砌裝！',
    skin: 'tech',
    base: {
      mass: 1.45,
      pushMul: 1.0,
      speedMul: 0.98,
      staminaMax: 95,
      staminaRegen: 12,
    },
    progression: { kind: 'shop' },
    entitlement: 'tech',
    hud: { maxActives: 3 },
    styleIcons: ['shop', 'bag', 'star'],
  },
};

export const CHARACTER_ORDER: CharacterId[] = ['hero', 'mage', 'tech'];

/** PlayerMods = SkillModifiers + character base + mage extras. Hero path must stay bit-identical on skill fields. */
export interface PlayerMods extends SkillModifiers {
  characterId: CharacterId;
  mass0: number;
  pushMul: number;
  speedMul: number;
  manaMax: number;
  manaRegen: number;
  spellPower: number;
  cdr: number;
  /** Unlocked spell actives on the bar (mage). */
  spellBar: string[];
  /** Mage passive flags beyond SkillModifiers. */
  hotBlood: boolean;
  burningUrgency: boolean;
  cleansingFlame: boolean;
  tooHotToHold: boolean;
  coolHead: boolean;
  frostShield: boolean;
  chillOut: boolean;
  iceGlide: boolean;
  staticStep: boolean;
  conductor: boolean;
  droppedCall: boolean;
  thunderStep: boolean;
  ultFire: boolean;
  ultIce: boolean;
  ultVolt: boolean;
  /** Which weather schools she has learned. */
  hasWind: boolean;
  hasIce: boolean;
  hasGrav: boolean;
  /** Crosswind: the breeze is wider. */
  crosswind: boolean;
  /** Gear L. Absent on hero/mage — hero skill fields stay bit-identical. */
  techLeapCd?: number;
  techUltCd?: number;
  /** Loudmouth drain fraction removed (0–1) when not full Unbothered. */
  techLoudCut?: number;
  /** Angry shove impulse that still lands (1 = full). */
  techAngryRemain?: number;
  techHurdlePace?: number;
  techPassBossCase?: boolean;
  techGpRadius?: number;
  techGpLuggage?: number;
  /**
   * Run-only Breeze (empty persisted book). Mild cone bump on w1 only.
   * Learned Breeze does not set this.
   */
  starterBreeze?: boolean;
  /** G1–G3 worn. Hold-to-shove exists only with these. */
  techGloves?: boolean;
  techActives?: string[];
  techCore?: 'str' | 'spd' | 'sta' | null;
  techConsumables?: string[];
  techTier?: Record<string, 1 | 2 | 3>;
}

function emptyMageFlags(): Pick<
  PlayerMods,
  | 'hotBlood' | 'burningUrgency' | 'cleansingFlame' | 'tooHotToHold'
  | 'coolHead' | 'frostShield' | 'chillOut' | 'iceGlide'
  | 'staticStep' | 'conductor' | 'droppedCall' | 'thunderStep'
  | 'ultFire' | 'ultIce' | 'ultVolt'
  | 'hasWind' | 'hasIce' | 'hasGrav' | 'crosswind'
> {
  return {
    hotBlood: false,
    burningUrgency: false,
    cleansingFlame: false,
    tooHotToHold: false,
    coolHead: false,
    frostShield: false,
    chillOut: false,
    iceGlide: false,
    staticStep: false,
    conductor: false,
    droppedCall: false,
    thunderStep: false,
    ultFire: false,
    ultIce: false,
    ultVolt: false,
    hasWind: false,
    hasIce: false,
    hasGrav: false,
    crosswind: false,
  };
}

/** Active skill/spell state for the selected character. */
export function activeTreeState(save: SaveData): SkillState {
  if (save.character === 'mage') {
    const slot = save.mage.loadouts[save.mage.active] ?? save.mage.loadouts[0];
    return slot;
  }
  return save.skills;
}

/**
 * Pure mods for a character + tree state.
 * Hero: bit-identical SkillModifiers to modifiersFromSkills(), then base mass/push/speed from hero.
 */
export function modsFor(char: CharacterDef, skills: SkillState, spellBar?: string[], kit?: ActiveKit | null): PlayerMods {
  if (char.id === 'hero') {
    const sm = modifiersFromSkills(skills);
    return {
      ...sm,
      characterId: 'hero',
      mass0: char.base.mass,
      pushMul: char.base.pushMul,
      speedMul: char.base.speedMul,
      manaMax: 0,
      manaRegen: 0,
      spellPower: 1,
      cdr: 1,
      spellBar: [],
      ...emptyMageFlags(),
    };
  }
  if (char.id === 'mage') {
    const sm = modifiersFromSpells(skills);
    const bar = (spellBar ?? []).filter(Boolean).slice(0, 6);
    return {
      ...sm.skillMods,
      characterId: 'mage',
      mass0: char.base.mass,
      pushMul: char.base.pushMul * (sm.hotBlood ? 1.1 : 1),
      speedMul: char.base.speedMul * (sm.staticStep ? 1.1 : 1),
      manaMax: (char.base.manaMax ?? 100) + sm.manaMaxBonus,
      manaRegen: (char.base.manaRegen ?? 8) + sm.manaRegenBonus,
      spellPower: sm.spellPower,
      cdr: sm.cdr,
      spellBar: bar,
      hotBlood: sm.hotBlood,
      burningUrgency: sm.burningUrgency,
      cleansingFlame: sm.cleansingFlame,
      tooHotToHold: sm.tooHotToHold,
      coolHead: sm.coolHead,
      frostShield: sm.frostShield,
      chillOut: sm.chillOut,
      iceGlide: sm.iceGlide,
      staticStep: sm.staticStep,
      conductor: sm.conductor,
      droppedCall: sm.droppedCall,
      thunderStep: sm.thunderStep,
      ultFire: false,
      ultIce: false,
      ultVolt: false,
      hasWind: sm.hasWind,
      hasIce: sm.hasIce,
      hasGrav: sm.hasGrav,
      crosswind: sm.crosswind,
    };
  }
  const resolved = kit ?? resolveKit({
    items: {},
    gridTier: 0,
    sets: [{ placements: [] }, { placements: [] }, { placements: [] }],
    activeSet: 0,
    stock: {},
  });
  const bar = resolved.actives.filter((id) => id !== 'S2');
  return {
    ...resolved.mods,
    characterId: 'tech',
    mass0: resolved.extras.mass0 ?? char.base.mass,
    pushMul: char.base.pushMul,
    speedMul: char.base.speedMul,
    manaMax: 0,
    manaRegen: 0,
    spellPower: 1,
    cdr: 1,
    ...emptyMageFlags(),
    ...resolved.extras,
    spellBar: bar,
  };
}

function defaultEmptySkills(): SkillState {
  return { str: 0, spd: 0, sta: 0, ultStr: false, ultSpd: false, ultSta: false, points: 0 };
}

export function characterOf(id: CharacterId | undefined | null): CharacterDef {
  return CHARACTERS[id && id in CHARACTERS ? id : 'hero'];
}

/** Ult slot for a school: wind → str, gravity → spd, ice → sta. */
export function spellBranchToSkill(b: SpellSchool): Branch {
  if (b === 'wind') return 'str';
  if (b === 'grav') return 'spd';
  return 'sta';
}

export function skillBranchToSpell(b: Branch): SpellSchool {
  if (b === 'str') return 'wind';
  if (b === 'spd') return 'grav';
  return 'ice';
}
