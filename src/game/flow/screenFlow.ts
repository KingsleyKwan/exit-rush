import { openDoorBays } from '../sim/tuning';
import { haptic } from '../haptics';
import { getLevel, isLevelUnlocked, playableLevels, type LevelDef } from '../levels';
import { CHARACTERS, characterOf, modsFor, activeTreeState, type CharacterId, type PlayerMods } from '../charactersDef';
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
import { IS_STORE_BUILD } from '../platform';
import { resolveSpellBar, trialSpellState } from '../SpellTree';
import { initEntitlements, entitlements } from '../entitlements';
import { warmCharPortraits } from '../charPortraits';
import { earnedFromProgress, progressOf, recordClear, recordClearMeta, spentOf, sumStarsOfProgress, syncTopLevelProgress, shouldFtueHold } from '../storage';
import { clearElapsed, starsForClear, STARS_PER_SKILL_POINT } from '../stars';
import { submitLocalClear, localRank } from '../leaderboard';
import { submitOnlineClear } from '../../native/gameCenter';
import type { IntroKind } from '../intros';
import { setLang, getLang, t, fmt } from '../../i18n';
import { stationReading } from '../stations';
import { Sim } from '../sim/Sim';
import type { Game } from '../Game';
import { BACKDROP_SCREENS, BOSS_CUT_FULL, BOSS_CUT_SHORT } from './constants';

/** Screen transitions, level start, pause, and clear/fail. The frame loop still calls tickArrival and the win/lose handlers on the Game façade. */
export function selectCharacter(g: Game, id: CharacterId): boolean {
  if (!entitlements().canPlay(id)) return false;
  g.save.character = id;
  // Sync active tree into runSkills for UI.
  if (id === 'hero') {
    g.save.skills = { ...g.save.loadouts[g.save.activeLoadout] };
  } else if (id === 'mage') {
    const slot = g.save.mage.loadouts[g.save.mage.active] ?? g.save.mage.loadouts[0];
    const earned = earnedFromProgress(progressOf(g.save, 'mage'));
    slot.points = Math.max(0, earned - spentOf(slot));
    g.save.mage.loadouts[g.save.mage.active] = slot;
  } else if (id === 'tech') {
    grantTechStarterIfNeeded(g.save.tech);
  }
  syncTopLevelProgress(g.save);
  g.persist();
  g.hooks.onState();
  return true;
}

export function openCharacters(g: Game): void {
  warmCharPortraits();
  g.screen = 'characters';
  g.hooks.onState();
}

export function startLevel(g: Game, id: number): void {
  const level = getLevel(id);
  if (!level || !level.playable) return;
  // Trials are scripted cars, not the station grid. Everyone else plays in order.
  if (!g.trial && !isLevelUnlocked(g.save, id)) {
    g.hooks.onToast?.(id === 100 ? t().finaleLocked : t().levelLocked);
    return;
  }
  g.audio.unlock();
  g.level = level;
  g.setStationFor(level);
  g.train.setOpenBays(openDoorBays(level.id, level.openDoors));
  g.train.flashAnnouncement(level, getLang());
  g.audio.startAmbience(level.density, level.id === 100);
  g.lastClear = null;
  g.autoPaused = false;
  g.pendingIntro = null;
  g.activeTip = level.tipKind ?? null;
  const openN = openDoorBays(level.id, level.openDoors).length;
  // Banner when fewer than 3 doors open (L8–15: 2, L16+: 1, v0.7 relief levels: 2).
  g.doorBannerOpen = openN;
  g.doorBannerT = openN < 3 ? 3.6 : 0;
  g.closedDoorToastAt = -99;
  const who = g.trial?.character ?? g.save.character;
  if (who === 'tech' && !g.trial) {
    if (grantTechStarterIfNeeded(g.save.tech)) g.persist();
  }
  g.runSkills = g.trial?.character === 'mage'
    ? trialSpellState()
    : { ...activeTreeState(g.save) };
  // Run-only Breeze: empty Mage book would otherwise have no cast and no shove.
  // Not persisted. starterBreeze is a mild w1 bump for this grant only.
  let starterBreeze = false;
  if (who === 'mage' && !g.trial && !(g.runSkills.known && g.runSkills.known.length)) {
    g.runSkills = { ...g.runSkills, known: ['w1'] };
    starterBreeze = true;
  }
  g.runMods = g.computeMods(g.runSkills);
  if (starterBreeze) g.runMods = { ...g.runMods, starterBreeze: true };
  // Cold-start assert: Gear L must shove after grant. Re-grant + recompute if not.
  if (who === 'tech' && !g.trial && g.runMods.techGloves !== true) {
    grantTechStarterIfNeeded(g.save.tech);
    g.persist();
    g.runMods = g.computeMods(g.runSkills);
  }
  const sim = new Sim(level, g.runMods, Math.random);
  g.bindSim(sim);
  g.player.setSkin(characterOf(g.trial?.character ?? g.save.character).skin);
  g.player.mesh.visible = true;
  g.resultDelay = -1;
  g.clearWiping = false;
  g.crowdTeachShown = false;
  g.crowdToastAt = -10;
  g.hitStop = 0;
  g.beepT = 0;
  g.doorMinded = false;
  g.input.reset();
  g.shoveBtn = false;
  sim.doorOpen = 0;
  g.train.setDoorOpenValue(0);
  g.train.setWarning(0);

  // FTUE ghost on first L1 (any character, virgin / !ftueDone) — door clock waits until steer.
  if (shouldFtueHold(g.save, id, !!g.trial) && g.save.ftueDone) {
    g.save.ftueDone = false;
  }
  g.ftueHoldTimer = shouldFtueHold(g.save, id, !!g.trial);
  g.showFtueGhost = g.ftueHoldTimer;
  g.ftueGhostT = g.showFtueGhost ? 6 : 0;
  g.ftuePlayGrace = 0;
  sim.holdDoorTimer = g.ftueHoldTimer;
  g.teachTip = null;
  g.teachTipT = 0;
  g.teachSticky = false;
  if (!g.showFtueGhost) g.armEarlyTeach();

  const intro = level.introKind;
  if (intro && !g.save.seenIntros.includes(intro)) {
    g.pendingIntro = intro as IntroKind;
  }
  // Boss entrance waits until the doors have opened, so its clock starts then.
  g.bossCut = null;
  g.arrival = { hold: 0, phase: 'call', open: 0 };
  g.screen = 'arrival';
  const dict = t();
  g.audio.stationCall(
    fmt(dict.trainCallJa, { station: stationReading(level.stationEn) }),
    fmt(dict.trainCallEn, { station: level.stationEn }),
  );
  g.hooks.onState();
}

/**
 * Doors open after a short hold. Japanese then English keeps playing into the run.
 * The run (boss cut, intro card, or play) starts once the doors are open.
 */
export function tickArrival(g: Game, dt: number): void {
  const a = g.arrival;
  if (g.screen !== 'arrival' || !a || !g.sim) return;
  if (document.hidden) return;
  a.hold += dt;
  if (a.phase === 'call' && a.hold >= 0.45) {
    a.phase = 'open';
    g.audio.doorOpen();
  }
  if (a.phase === 'open') {
    a.open = Math.min(1, a.open + dt / 0.85);
    g.sim.doorOpen = a.open;
    if (a.open >= 1) g.beginRun();
  } else {
    g.sim.doorOpen = 0;
  }
}

/** Hand off to the boss cut, the intro card, or play. Doors are already open. */
export function beginRun(g: Game): void {
  if (!g.level) return;
  g.arrival = null;
  if (g.sim) g.sim.doorOpen = 1;
  g.train.setDoorOpenValue(1);
  g.bossCut = null;
  if (g.level.boss?.length) {
    const full = !progressOf(g.save).seenBosses.includes(g.level.id);
    g.bossCut = { t: 0, start: performance.now(), dur: full ? BOSS_CUT_FULL : BOSS_CUT_SHORT, full, slammed: false };
    g.screen = 'boss';
  } else {
    g.screen = g.pendingIntro ? 'intro' : 'playing';
  }
  if (g.screen === 'playing') g.armFtuePlay();
  g.lastT = performance.now();
  g.acc = 0;
  g.hooks.onState();
}

/** Tap to skip (or natural end) of the boss cutscene → intro card or play. */
export function skipBossCut(g: Game): void {
  if (g.screen !== 'boss' || !g.bossCut || !g.level) return;
  if (!progressOf(g.save).seenBosses.includes(g.level.id)) {
    progressOf(g.save).seenBosses.push(g.level.id);
    syncTopLevelProgress(g.save);
    g.persist();
  }
  g.bossCut = null;
  g.screen = g.pendingIntro ? 'intro' : 'playing';
  if (g.screen === 'playing') g.armFtuePlay();
  g.lastT = performance.now();
  g.audio.unlock();
  g.hooks.onState();
}

/** Dismiss the intro card and start the door timer. */
export function dismissIntro(g: Game, markSeen = true): void {
  if (g.screen !== 'intro' || !g.pendingIntro) return;
  if (markSeen && !g.save.seenIntros.includes(g.pendingIntro)) {
    g.save.seenIntros.push(g.pendingIntro);
    g.persist();
  }
  g.activeTip = g.pendingIntro;
  g.pendingIntro = null;
  g.screen = 'playing';
  g.armFtuePlay();
  g.lastT = performance.now();
  g.audio.unlock();
  g.hooks.onState();
}

/** Re-show an intro card from the legend (does not start a level). */
export function reviewIntro(g: Game, kind: IntroKind): void {
  if (g.level) return; // only from menu/legend
  g.pendingIntro = kind;
  if (!g.save.seenIntros.includes(kind)) {
    g.save.seenIntros.push(kind);
    g.persist();
  }
  g.screen = 'intro';
  g.skillsReturn = 'legend';
  g.hooks.onState();
}

/** Close a legend-only intro review. */
export function closeIntroReview(g: Game): void {
  if (g.screen !== 'intro' || g.level) return;
  g.pendingIntro = null;
  g.screen = 'legend';
  g.hooks.onState();
}

/** Mark FTUE complete once the player has dragged or time ran out. */
export function completeFtue(g: Game): void {
  if (!g.save.ftueDone) {
    g.save.ftueDone = true;
    g.persist();
  }
  g.showFtueGhost = false;
  g.ftueGhostT = 0;
}

export function releaseFtueHold(g: Game): void {
  g.ftueHoldTimer = false;
  g.ftuePlayGrace = 0;
  if (g.sim) g.sim.holdDoorTimer = false;
}

/** Re-bind FTUE hold when the run actually becomes interactive; ignore residual input briefly. */
export function armFtuePlay(g: Game): void {
  if (!g.ftueHoldTimer) return;
  g.showFtueGhost = true;
  g.ftueGhostT = Math.max(g.ftueGhostT, 6);
  g.ftuePlayGrace = 0.35;
  if (g.sim) g.sim.holdDoorTimer = true;
  g.input.reset();
}

/** One-shot: first lean or bounce on any king explains the temper bar. */
export function noteBossWear(g: Game): void {
  if (g.save.bossWearSeen) return;
  g.save.bossWearSeen = true;
  if (!g.trial) g.persist();
  // Keep the sticky Breeze button if she still has not cast.
  if (g.teachSticky && g.teachTip === 'cast') {
    g.hooks.onToast?.(t().tipBossWear);
    return;
  }
  g.teachTip = 'boss';
  g.teachTipT = 6.5;
  g.teachSticky = false;
  g.hooks.onState();
}

/** Light L1–L5 shove / first Mage Breeze / first Gear L gloves chip. */
export function armEarlyTeach(g: Game): void {
  if (g.teachTip || g.showFtueGhost) return;
  const who = g.trial?.character ?? g.save.character;
  const id = g.level?.id ?? 0;
  if (who === 'hero' && id >= 1 && id <= 5 && progressOf(g.save).highestCleared < 5) {
    g.teachTip = 'shove';
    g.teachTipT = 6;
  } else if (who === 'mage' && !g.trial) {
    const saved = activeTreeState(g.save);
    if (!(saved.known && saved.known.length)) {
      g.teachTip = 'cast';
      g.teachTipT = 6;
      g.teachSticky = true;
    }
  } else if (
    who === 'tech' && !g.trial
    && g.runMods.techGloves === true
    && progressOf(g.save).highestCleared === 0
  ) {
    g.teachTip = 'gear';
    g.teachTipT = 6;
  }
}

/** Pause a running level (no-op otherwise). `auto` = backgrounded / blurred. */
export function pause(g: Game, auto = false): void {
  if (g.screen === 'intro') return;
  if (g.screen !== 'playing') return;
  g.screen = 'paused';
  g.autoPaused = auto;
  g.input.reset();
  g.shoveBtn = false;
  g.audio.stopVoice();
  g.hooks.onState();
}

export function resume(g: Game): void {
  if (g.screen !== 'paused') return;
  g.screen = 'playing';
  g.autoPaused = false;
  g.lastT = performance.now();
  g.audio.unlock();
  g.hooks.onState();
}

export function togglePause(g: Game): void {
  if (g.screen === 'playing') g.pause();
  else if (g.screen === 'paused') g.resume();
}

/** Menu sub-screens (level select, passenger legend). Only from outside a run. */
export function openScreen(g: Game, screen: 'levels' | 'legend' | 'menu' | 'characters'): void {
  if (g.level) return g.goMenu();
  g.screen = screen;
  g.hooks.onState();
}

/** Explicitly abandon the run (if any) and return to the main menu. */
export function goMenu(g: Game): void {
  g.trial = null;
  g.screen = 'menu';
  g.skillsReturn = 'menu';
  g.autoPaused = false;
  g.pendingIntro = null;
  g.activeTip = null;
  g.showFtueGhost = false;
  g.ftueHoldTimer = false;
  g.ftuePlayGrace = 0;
  g.teachTip = null;
  g.teachTipT = 0;
  g.teachSticky = false;
  g.level = null;
  g.arrival = null;
  g.input.reset();
  g.train.setWarning(0);
  g.audio.stopVoice();
  g.audio.stopAmbience();
  g.makeAmbient();
  g.hooks.onState();
}

/**
 * Open the skill tree as an overlay. From a run it pauses first and remembers
 * where to go back to; the run itself is untouched.
 */
export function openSkills(g: Game): void {
  if (g.screen === 'skills') return;
  if (g.screen === 'playing') g.pause();
  g.skillsReturn = g.screen;
  g.screen = 'skills';
  g.hooks.onState();
}

/** Close the skill tree and return to wherever it was opened from. */
export function closeSkills(g: Game): void {
  if (g.screen !== 'skills') return;
  // v0.7: back to the level select / legend when opened from there (pre-level respec).
  g.screen = g.level || BACKDROP_SCREENS.includes(g.skillsReturn) ? g.skillsReturn : 'menu';
  g.skillsReturn = 'menu';
  g.persist();
  g.hooks.onState();
}

/** iOS trial car. Preset kit, no coins or clears. */
export function startTrial(g: Game, id: CharacterId): void {
  if (!IS_STORE_BUILD || entitlements().canPlay(id) || id === 'hero') return;
  g.trial = { character: id };
  g.startLevel(id === 'tech' || id === 'mage' ? 6 : 6);
}

export function onWin(g: Game): void {
  if (!g.level) return;
  g.train.setDoorsOpen(true);
  g.train.setWarning(0);
  g.audio.win();
  haptic([20, 40, 20, 40, 80], 0);
  g.train.addTrauma(0.2);
  const id = g.level.id;
  const timeLeft = g.sim?.timeLeft ?? 0;
  const timer = g.level.timer;
  const elapsed = clearElapsed(timer, timeLeft);
  const stars = starsForClear(g.level, elapsed);
  if (g.trial) {
    g.trial = null;
    g.lastClear = { count: 0, awarded: false, elapsed, stars };
    g.audio.stopAmbience();
    g.screen = 'win';
    g.hooks.onState();
    return;
  }
  const techRun = g.save.character === 'tech';
  const coinsBefore = techRun ? coinBalance(g.save) : 0;
  const { count, first } = recordClear(g.save, id);
  const meta = recordClearMeta(g.save, id, elapsed, stars);
  if (techRun) {
    noteTechResult(g.save, id, true, timeLeft, timer, first, g.sim?.player.consumables);
  }
  const coins = techRun ? Math.max(0, coinBalance(g.save) - coinsBefore) : 0;
  // Hero/mage: +1 SP each time best-star total crosses another multiple of 15.
  let gained = 0;
  if (!techRun && meta.spDelta > 0) {
    const sumAfter = sumStarsOfProgress(progressOf(g.save));
    const sumBefore = Math.max(0, sumAfter - meta.spDelta);
    gained = Math.floor(sumAfter / STARS_PER_SKILL_POINT) - Math.floor(sumBefore / STARS_PER_SKILL_POINT);
  }
  const awarded = gained > 0;
  if (awarded) {
    if (g.save.character === 'mage') {
      for (const lo of g.save.mage.loadouts) lo.points += gained;
    } else if (g.save.character === 'hero') {
      g.save.skills.points += gained;
      for (const lo of g.save.loadouts) lo.points += gained;
    }
    g.audio.skillPoint();
  }
  {
    const key = String(id);
    const list = g.save.clearedWith[key] ?? [];
    const ch = g.save.character;
    if (!list.includes(ch)) g.save.clearedWith[key] = [...list, ch];
  }
  const boardName = g.save.displayName.trim() || t().renamePlaceholder;
  submitLocalClear(g.save.character, id, { name: boardName, time: elapsed, stars });
  const rank = localRank(g.save.character, id, boardName);
  // Fire-and-forget Game Center (iOS). Failures stay silent.
  void submitOnlineClear(g.save.character, id, stars, elapsed);
  if (id === 1) g.completeFtue();
  g.lastClear = {
    count,
    awarded,
    coins: techRun ? coins : undefined,
    elapsed,
    stars,
    bestStars: meta.bestStars,
    bestTime: meta.bestTime,
    spGained: gained,
    lbRank: rank,
  };
  g.audio.stopAmbience();
  g.persist();
  g.screen = 'win';
  g.hooks.onState();
  // First clear of L20/30/40… may show a non-personalized interstitial (store builds only).
  void import('../../native/ads')
    .then(({ maybeShowInterstitialAfterClear }) => maybeShowInterstitialAfterClear(id, first))
    .catch(() => undefined);
}

export function onLose(g: Game): void {
  if (g.trial && g.level) {
    g.trial = null;
    g.train.setDoorsOpen(false);
    g.train.setWarning(0);
    g.audio.doorClose();
    g.audio.lose();
    g.audio.stopAmbience();
    haptic([80, 50, 120], 0);
    g.screen = 'lose';
    g.hooks.onState();
    return;
  }
  if (g.save.character === 'tech' && g.level && g.sim) {
    noteTechResult(g.save, g.level.id, false, g.sim.timeLeft, g.level.timer, false);
    g.persist();
  }
  g.train.setDoorsOpen(false);
  g.train.setWarning(0);
  g.audio.doorClose();
  g.audio.lose();
  g.audio.stopAmbience();
  haptic([80, 50, 120], 0);
  g.screen = 'lose';
  g.hooks.onState();
}
