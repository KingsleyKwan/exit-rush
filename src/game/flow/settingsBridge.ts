import * as THREE from 'three';
import { modifiersFromSkills, resetActiveLoadout, switchLoadout } from '../SkillTree';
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
import { earnedFromProgress, progressOf, recordClear, recordClearMeta, spentOf, sumStarsOfProgress, syncTopLevelProgress, shouldFtueHold } from '../storage';
import { loadSave, writeSave, type QualityLevel, type QualitySetting, type SaveData, type SkillState } from '../storage';
import { FpsProbe, PROBE_MIN_FPS, pixelRatioFor, resolveQuality } from '../quality';
import { setLang, getLang, t, fmt } from '../../i18n';
import type { Game } from '../Game';
import { BACKDROP_SCREENS, BOSS_CUT_FULL, BOSS_CUT_SHORT } from './constants';

/** Save, audio levels, render quality, skill loadouts, and the tech shop. These do not step the simulation. */
/** Entitlement flags changed. Repaint; the save's stars and coins are already intact. */
export function noteEntitlements(g: Game): void {
  g.hooks.onState();
}

export function persist(g: Game): void {
  g.save.lang = getLang();
  const ok = writeSave(g.save);
  if (!ok && !g.saveWarned) {
    g.saveWarned = true;
    g.hooks.onToast?.(t().saveFailed);
  }
}

/** Apply a render tier live. Antialias is fixed per WebGL context (see `antialias`). */
export function applyQuality(g: Game, q: QualityLevel): void {
  g.quality = q;
  g.renderer.setPixelRatio(pixelRatioFor(q));
  g.renderer.setSize(window.innerWidth, window.innerHeight);
  const shadows = q === 'high';
  g.train.setShadows(shadows);
  g.crowd.setDetail(q);
  if (g.renderer.shadowMap.enabled !== shadows) {
    g.renderer.shadowMap.enabled = shadows;
    // Shadow defines are baked into shader programs — force a recompile.
    g.train.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(m)) m.forEach((x) => (x.needsUpdate = true));
      else if (m) m.needsUpdate = true;
    });
  }
}

/** User setting: auto → low → high. Re-runs the probe when switching back to auto. */
export function setQuality(g: Game, setting: QualitySetting): void {
  g.save.quality = setting;
  if (setting === 'auto') {
    g.save.autoQuality = null;
    g.probe.reset();
  } else {
    g.probe.done = true;
  }
  g.applyQuality(resolveQuality(setting, g.save.autoQuality));
  g.persist();
  g.hooks.onState();
}

/** Settings toggle: floating passenger-type icons. */
export function setMuted(g: Game, muted: boolean): void {
  g.save.muted = muted;
  g.audio.setMuted(muted);
  g.persist();
  g.hooks.onState();
}

export function toggleMute(g: Game): void {
  g.setMuted(!g.save.muted);
}

export function setMasterVol(g: Game, v: number): void {
  g.save.masterVol = v;
  g.audio.setMaster(v);
  g.persist();
}

export function setMusicVol(g: Game, v: number): void {
  g.save.musicVol = v;
  g.audio.setMusic(v);
  g.persist();
}

export function setSfxVol(g: Game, v: number): void {
  g.save.sfxVol = v;
  g.audio.setSfx(v);
  g.persist();
}

export function setTypeIcons(g: Game, on: boolean): void {
  g.save.typeIcons = on;
  g.crowd.setIcons(on);
  g.persist();
  g.hooks.onState();
}

/** True when the chosen tier wants a different antialias than the live context has. */
export function needsReloadForAA(g: Game): boolean {
  return (g.quality === 'high') !== g.antialias;
}

/** v0.7: switch active skill loadout (配點1/2/3). Applies from the next run (runSkills is a copy). */
export function setLoadout(g: Game, idx: number): void {
  if (g.save.character === 'mage') {
    if (!Number.isInteger(idx) || idx < 0 || idx >= 3 || idx === g.save.mage.active) return;
    g.save.mage.active = idx;
    const earned = earnedFromProgress(progressOf(g.save, 'mage'));
    const slot = g.save.mage.loadouts[idx];
    slot.points = Math.max(0, earned - spentOf(slot));
    g.save.mage.loadouts[idx] = slot;
  } else {
    switchLoadout(g.save, idx);
  }
  g.persist();
  g.hooks.onState();
}

/** v0.7: free instant respec of the active loadout (refunds everything incl. ultimates). */
export function resetSkills(g: Game): void {
  if (g.save.character === 'mage') {
    const earned = earnedFromProgress(progressOf(g.save, 'mage'));
    const empty = { str: 0, spd: 0, sta: 0, ultStr: false, ultSpd: false, ultSta: false, points: earned, known: [] as string[] };
    g.save.mage.loadouts[g.save.mage.active] = { ...empty };
    g.save.mage.spellBars[g.save.mage.active] = [];
  } else {
    resetActiveLoadout(g.save);
  }
  g.persist();
  g.hooks.onState();
}

export function techBuy(g: Game, id: string): boolean {
  if (g.save.character !== 'tech' || !isItemId(id)) return false;
  const ok = buyItem(g.save, id);
  if (ok) g.persist();
  g.hooks.onState();
  return ok;
}

export function techSell(g: Game, id: string): boolean {
  if (g.save.character !== 'tech' || !isItemId(id)) return false;
  const ok = sellItem(g.save, id);
  if (ok) g.persist();
  g.hooks.onState();
  return ok;
}

export function techExpand(g: Game): boolean {
  if (g.save.character !== 'tech') return false;
  const ok = expandGrid(g.save);
  if (ok) g.persist();
  g.hooks.onState();
  return ok;
}

export function techPlace(g: Game, p: Placement): boolean {
  if (g.save.character !== 'tech') return false;
  const chk = placeInto(g.save.tech, p);
  if (chk.ok) g.persist();
  g.hooks.onState();
  return chk.ok;
}

export function techRemove(g: Game, index: number): void {
  if (g.save.character !== 'tech') return;
  removeAt(g.save.tech, index);
  g.persist();
  g.hooks.onState();
}

export function techRotate(g: Game, index: number): boolean {
  if (g.save.character !== 'tech') return false;
  const ok = rotateAt(g.save.tech, index);
  if (ok) g.persist();
  g.hooks.onState();
  return ok;
}

export function techSetTier(g: Game, index: number, tier: Tier): boolean {
  if (g.save.character !== 'tech') return false;
  const ok = retierAt(g.save.tech, index, tier);
  if (ok) g.persist();
  g.hooks.onState();
  return ok;
}

export function techAutoPack(g: Game): void {
  if (g.save.character !== 'tech') return;
  packActive(g.save.tech);
  g.persist();
  g.hooks.onState();
}

export function techRecommend(g: Game, levelId: number): void {
  if (g.save.character !== 'tech') return;
  applyRecommend(g.save, levelId);
  g.persist();
  g.hooks.onState();
}

export function techUseSet(g: Game, index: number): void {
  if (g.save.character !== 'tech') return;
  if (index < 0 || index > 2) return;
  g.save.tech.activeSet = index;
  g.persist();
  g.hooks.onState();
}

/** v0.7 / v0.8.1 / clear-UX: one-time SP / coin / stars migration notices. */
export function consumeRespecNotice(g: Game): boolean {
  if (g.save.tech?.coinNotice) {
    g.save.tech.coinNotice = false;
    g.persist();
    g.hooks.onToast?.(t().coinNotice);
    return true;
  }
  if (g.save.progressSplitNotice) {
    g.save.progressSplitNotice = false;
    g.persist();
    g.hooks.onToast?.(t().progressSplitNotice);
    return true;
  }
  if (g.save.starsSpNotice) {
    g.save.starsSpNotice = false;
    g.persist();
    g.hooks.onToast?.(t().starsSpMigrated);
    return true;
  }
  if (!g.save.respecNotice) return false;
  g.save.respecNotice = false;
  g.persist();
  g.hooks.onToast?.(t().respecNotice);
  return true;
}

/** Set or clear display name; marks rename sheet as seen. */
export function setDisplayName(g: Game, name: string | null): void {
  const trimmed = (name ?? '').trim().slice(0, 16);
  g.save.displayName = trimmed;
  g.save.renameSeen = true;
  g.persist();
  g.hooks.onState();
}

/** Skip rename sheet (keeps empty name → placeholder on boards). */
export function skipRename(g: Game): void {
  g.save.renameSeen = true;
  g.persist();
  g.hooks.onState();
}
