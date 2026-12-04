import * as THREE from 'three';
import { TrainScene, DOOR_Z, PLAYER_START } from './TrainScene';
import { openDoorBays } from './sim/tuning';
import { Player } from './Player';
import { Crowd } from './Crowd';
import { Effects } from './Effects';
import { InputController } from './Input';
import { GameAudio } from './Audio';
import { haptic } from './haptics';
import { getLevel, isLevelUnlocked, playableLevels, type LevelDef } from './levels';
import { modifiersFromSkills, resetActiveLoadout, switchLoadout } from './SkillTree';
import { CHARACTERS, characterOf, modsFor, activeTreeState, type CharacterId, type PlayerMods } from './charactersDef';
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
} from './techKit';
import { IS_STORE_BUILD } from './platform';
import { resolveSpellBar, trialSpellState } from './SpellTree';
import { initEntitlements, entitlements } from './entitlements';
import { warmCharPortraits } from './charPortraits';
import { earnedFromProgress, progressOf, recordClear, recordClearMeta, spentOf, sumStarsOfProgress, syncTopLevelProgress, shouldFtueHold } from './storage';
import { clearElapsed, starsForClear, STARS_PER_SKILL_POINT } from './stars';
import { submitLocalClear, localRank } from './leaderboard';
import { submitOnlineClear } from '../native/gameCenter';
import { playClearWipe, playDoorTransition } from '../ui/clearWipe';
import type { IntroKind } from './intros';
import type { PassengerKind } from './PassengerTypes';
import { loadSave, writeSave, type QualityLevel, type QualitySetting, type SaveData, type SkillState } from './storage';
import { FpsProbe, PROBE_MIN_FPS, pixelRatioFor, resolveQuality } from './quality';
import { setLang, getLang, t, fmt } from '../i18n';
import { Sim } from './sim/Sim';
import { TUNING } from './sim/tuning';
import type { SimEvent, UltKind } from './sim/events';
import type { PlayerInput } from './sim/PlayerSim';
import * as lifecycle from './flow/lifecycle';
import * as screens from './flow/screenFlow';
import * as settings from './flow/settingsBridge';
import * as hud from './flow/hudBridge';
import * as feedback from './flow/simFeedback';

import { BACKDROP_SCREENS, type GameScreen } from './flow/constants';
export type { GameScreen } from './flow/constants';
export { BOSS_CUT_FULL, BOSS_CUT_SHORT } from './flow/constants';

export interface GameHooks {
  onState: () => void;
  /** Transient notice (e.g. storage unavailable). */
  onToast?: (msg: string) => void;
}

/** Result of the last clear, for the win overlay. */
export interface ClearResult {
  /** How many times this level has now been cleared. */
  count: number;
  /** Whether this clear awarded skill points (15-star crossings). Tech coins come from best stars. */
  awarded: boolean;
  /** Coins this tech clear added. Absent for hero and mage. */
  coins?: number;
  /** Elapsed clear time in seconds. */
  elapsed?: number;
  /** Stars earned this clear (1–3). */
  stars?: number;
  /** Best stars for this level after the clear. */
  bestStars?: number;
  /** Best clear time for this level after the clear. */
  bestTime?: number;
  /** Skill points gained this clear (crossings of every 15 best stars). */
  spGained?: number;
  /** Local Top10 rank after submit (1–10), or 0. */
  lbRank?: number;
}

const NO_INPUT: PlayerInput = { x: 0, z: 0, mag: 0, shoveHeld: false };

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly train: TrainScene;
  readonly player: Player;
  readonly crowd: Crowd;
  readonly effects: Effects;
  readonly input: InputController;
  readonly audio = new GameAudio();
  save: SaveData;
  screen: GameScreen = 'menu';
  level: LevelDef | null = null;
  sim: Sim | null = null;
  /** Real time of the last milestone (for HUD pulse). */
  milestoneAt = -10;
  /** Screen to return to when the skill tree closes (menu, or a paused / finished run). */
  skillsReturn: GameScreen = 'menu';
  /** True when the current pause was triggered by backgrounding / blur. */
  autoPaused = false;
  /** Skills the current run was started with (spending mid-run applies on the next run). */
  runSkills: SkillState;
  /** v0.8 resolved mods for the current run. */
  runMods: PlayerMods;
  lastClear: ClearResult | null = null;
  /** True while the clear/lose door transition overlay is playing (freeze result path). */
  clearWiping = false;
  /** Brief HUD callout pill when a skill/spell/gadget/黎生 event fires. */
  skillCallout: { text: string; color: string; until: number } | null = null;
  /** Rate-limit crowd density toasts. */
  crowdToastAt = -10;
  crowdTeachShown = false;
  /** v0.7: running boss entrance cutscene (screen === 'boss'). */
  bossCut: { t: number; start: number; dur: number; full: boolean; slammed: boolean; hold?: boolean } | null = null;
  /** Active intro card kind (screen === 'intro'). */
  pendingIntro: IntroKind | null = null;
  /** HUD tip chip kind while playing a reinforce level. */
  activeTip: PassengerKind | null = null;
  /** Show FTUE ghost-hand on L1. */
  showFtueGhost = false;
  /** Seconds remaining for FTUE ghost (visual only). */
  ftueGhostT = 0;
  /** First-run L1: door timer waits until the player actually steers. */
  ftueHoldTimer = false;
  /** Seconds after entering play before a steer can end the FTUE hold (ignores residual input). */
  ftuePlayGrace = 0;
  /** Brief early-run teach chip: hold-shove / breeze / gloves / first boss. */
  teachTip: 'shove' | 'cast' | 'gear' | 'boss' | null = null;
  /** Seconds left on the teach chip (visual; chip hides via CSS). */
  teachTipT = 0;
  /** Empty-book Breeze pulse stays up until the first successful w1. */
  teachSticky = false;
  /** Level-start door-count banner countdown (seconds). 0 = hidden. */
  doorBannerT = 0;
  /** Open-door count shown on the level-start banner. */
  doorBannerOpen = 0;
  /** Rate-limit closed-door toast (sim time of last toast). */
  closedDoorToastAt = -99;
  /** Resolved render tier currently applied. */
  quality: QualityLevel = 'high';
  /** Whether the WebGL context was created with antialias (fixed for its lifetime). */
  readonly antialias: boolean;
  probe = new FpsProbe();
  saveWarned = false;
  shoveBtn = false;
  acc = 0;
  hitStop = 0;
  raf = 0;
  /** False after dispose, so a late OS resume cannot restart the loop. */
  alive = true;
  lastT = 0;
  /** Real seconds since boot (render clock). */
  clock = 0;
  hudT = 0;
  beepT = 0;
  /** Closing-door chime already played this run. */
  doorMinded = false;
  /** Doors-shut station call before the run starts. Null once the doors have opened. */
  arrival: { hold: number; phase: 'call' | 'open'; open: number } | null = null;
  ghostT = 0;
  stinkT = 0;
  /** 大聲公 chatter-blip timer. */
  chatterT = 0;
  resultDelay = -1;
  hooks: GameHooks;
  canvas: HTMLCanvasElement;
  vignette: HTMLDivElement;
  vg = { g: 0, r: 0, b: 0, f: 0, fr: 0 };
  vgApplied = { g: -1, r: -1, b: -1, f: -1 };

  constructor(canvas: HTMLCanvasElement, hooks: GameHooks) {
    this.canvas = canvas;
    this.hooks = hooks;
    this.save = loadSave();
    {
      // Always grant after reconcile — `||` short-circuit used to skip gloves when
      // reconcile wiped a priced G1 and returned true.
      const a = reconcileTech(this.save);
      const b = grantTechStarterIfNeeded(this.save.tech);
      if (a || b) writeSave(this.save);
    }
    initEntitlements(this.save.entitlementCache);
    // Fail-closed: if selected character isn't owned, fall back to hero.
    if (!entitlements().canPlay(this.save.character)) this.save.character = 'hero';
    this.runSkills = { ...activeTreeState(this.save) };
    this.runMods = this.computeMods(this.runSkills);
    setLang(this.save.lang);
    this.audio.applySettings({
      master: this.save.masterVol,
      music: this.save.musicVol,
      sfx: this.save.sfxVol,
      muted: this.save.muted,
    });

    const q = resolveQuality(this.save.quality, this.save.autoQuality);
    this.antialias = q === 'high';
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: this.antialias, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.train = new TrainScene(window.innerWidth / window.innerHeight);
    this.player = new Player();
    this.train.scene.add(this.player.mesh);
    this.crowd = new Crowd();
    this.train.scene.add(this.crowd.group);
    this.effects = new Effects();
    this.train.scene.add(this.effects.group);
    this.crowd.setIcons(this.save.typeIcons);
    this.applyQuality(q);
    this.probe.done = !this.probeWanted();

    const app = canvas.parentElement ?? document.body;
    this.vignette = document.createElement('div');
    this.vignette.className = 'fx-vignette';
    app.insertBefore(this.vignette, canvas.nextSibling);
    this.input = new InputController(canvas, app);
    this.input.cb = {
      onUlt: (k) => this.tryUltimate(k),
      onPause: () => {
        if (this.screen === 'skills') this.closeSkills();
        else if (this.screen === 'playing' || this.screen === 'paused') this.togglePause();
      },
    };

    // Ambient crowd behind the menu.
    this.makeAmbient();

    const params = new URLSearchParams(location.search);
    if (import.meta.env.DEV || params.has('debug')) {
      (window as unknown as Record<string, unknown>).__game = this;
      (window as unknown as Record<string, unknown>).TUNING = TUNING;
    }

    window.addEventListener('resize', this.onResize);
    // Mobile lifecycle: never let the door timer run while the player can't see it.
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('pagehide', this.onBackground);
    window.addEventListener('pageshow', this.onForeground);
    window.addEventListener('blur', this.onWindowBlur);
    this.lastT = performance.now();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
    // Loaded in a background tab: visibilitychange will not fire until it flips.
    if (document.hidden) this.onBackground();
  }


  /** Trial car: preset kit, no rewards. iOS only. */
  trial: { character: CharacterId } | null = null;

  computeMods(skills: SkillState): PlayerMods {
    const id = this.trial?.character ?? this.save.character;
    const char = characterOf(id);
    if (id === 'tech') {
      const tech = this.trial ? trialTech() : this.save.tech;
      return modsFor(char, skills, [], resolveKit(tech));
    }
    const savedBar = this.save.mage.spellBars[this.save.mage.active];
    const bar = id === 'mage'
      ? resolveSpellBar(skills, this.trial?.character === 'mage' ? undefined : savedBar)
      : [];
    return modsFor(char, skills, bar);
  }

  get selectedCharacter(): CharacterId {
    return this.save.character;
  }

  selectCharacter(id: CharacterId): boolean {
    return screens.selectCharacter(this, id);
  }

  openCharacters(): void {
    return screens.openCharacters(this);
  }

  makeAmbient(): void {
    const lv = getLevel(5) ?? getLevel(1);
    if (!lv) return;
    const sim = new Sim(lv, this.computeMods(activeTreeState(this.save)), Math.random);
    sim.ambient = true;
    sim.player.body.enabled = false;
    this.bindSim(sim);
    this.setStationFor(lv);
    this.train.setOpenBays(openDoorBays(lv.id, lv.openDoors));
  }

  /** Platform sign + strip map: this level's station with its neighbours in the level list. */
  setStationFor(lv: LevelDef): void {
    const list = playableLevels();
    const i = Math.max(0, list.findIndex((l) => l.id === lv.id));
    const lo = Math.max(0, Math.min(i - 2, list.length - 5));
    this.train.setStation(lv, list.slice(lo, lo + 5));
  }

  bindSim(sim: Sim): void {
    this.sim = sim;
    this.crowd.bind(sim.crowd);
    this.crowd.setDoorBlock(sim.doorBlock);
    this.effects.clear();
    this.acc = 0;
  }

  onResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.train.setAspect(w / h);
  };

  onVisibility = (): void => {
    if (document.hidden) this.onBackground();
    else this.onForeground();
  };

  /** Tab hidden / app backgrounded / page unloading: pause the run and silence audio. */
  onBackground = (): void => {
    return lifecycle.onBackground(this);
  };

  /** Capacitor pause / appStateChange inactive. The door timer must not run. */
  noteOsBackground(): void {
    this.onBackground();
  }

  /**
   * Capacitor resume / appStateChange active.
   * Audio may come back; the run stays paused until Resume.
   * Do not wait on `document.hidden` — WKWebView often stays "visible"
   * across the native transition, or flips a beat later.
   */
  noteOsForeground(): void {
    return lifecycle.noteOsForeground(this);
  }

  /** Back in view: resume audio, but the run stays paused until the player taps Resume. */
  onForeground = (): void => {
    return lifecycle.onForeground(this);
  };

  stopLoop(): void {
    return lifecycle.stopLoop(this);
  }

  kickLoop(): void {
    return lifecycle.kickLoop(this);
  }

  /** Entitlement flags changed. Repaint; the save's stars and coins are already intact. */
  noteEntitlements(): void {
    return settings.noteEntitlements(this);
  }

  onWindowBlur = (): void => {
    this.pause(true);
  };

  /** Public toast helper for UI screens (hooks stay private). */
  toast(msg: string): void {
    this.hooks.onToast?.(msg);
  }

  persist(): void {
    return settings.persist(this);
  }

  // ----------------------------------------------------------------- quality

  /** Apply a render tier live. Antialias is fixed per WebGL context (see `antialias`). */
  applyQuality(q: QualityLevel): void {
    return settings.applyQuality(this, q);
  }

  probeWanted(): boolean {
    return this.save.quality === 'auto' && this.save.autoQuality === null;
  }

  /** User setting: auto → low → high. Re-runs the probe when switching back to auto. */
  setQuality(setting: QualitySetting): void {
    return settings.setQuality(this, setting);
  }

  /** Settings toggle: floating passenger-type icons. */
  setMuted(muted: boolean): void {
    return settings.setMuted(this, muted);
  }

  toggleMute(): void {
    return settings.toggleMute(this);
  }

  setMasterVol(v: number): void {
    return settings.setMasterVol(this, v);
  }

  setMusicVol(v: number): void {
    return settings.setMusicVol(this, v);
  }

  setSfxVol(v: number): void {
    return settings.setSfxVol(this, v);
  }

  setTypeIcons(on: boolean): void {
    return settings.setTypeIcons(this, on);
  }

  /** True when the chosen tier wants a different antialias than the live context has. */
  needsReloadForAA(): boolean {
    return settings.needsReloadForAA(this);
  }

  tickProbe(rawDt: number): void {
    if (this.probe.done || document.hidden) return;
    const fps = this.probe.sample(rawDt);
    if (fps === null) return;
    const result: QualityLevel = this.quality === 'high' && fps < PROBE_MIN_FPS ? 'low' : this.quality;
    this.save.autoQuality = result;
    if (result !== this.quality) this.applyQuality(result);
    this.persist();
    if (this.screen !== 'playing') this.hooks.onState();
  }

  // ------------------------------------------------------------------ HUD API

  get timeLeft(): number {
    return hud.timeLeft(this);
  }

  staminaFrac(): number {
    return hud.staminaFrac(this);
  }

  manaFrac(): number {
    return hud.manaFrac(this);
  }

  /** 大聲公: current loudmouth noise drain on the player (stamina/s; 0 outside every zone). */
  noiseDrain(): number {
    return hud.noiseDrain(this);
  }

  isWinded(): boolean {
    return hud.isWinded(this);
  }

  /** 0 = ready … 1 = just used. */
  shoveCooldown(): number {
    return hud.shoveCooldown(this);
  }

  shoveCharge(): number {
    return hud.shoveCharge(this);
  }

  ultCooldown(kind: UltKind): number {
    return hud.ultCooldown(this, kind);
  }

  /** 0–1 remaining cooldown of a Tier-3 active ('leap' | 'wind'). */
  activeCooldown(id: 'leap' | 'wind'): number {
    return hud.activeCooldown(this, id);
  }

  ultActive(kind: UltKind): boolean {
    return hud.ultActive(this, kind);
  }

  doorProgress(): number {
    return hud.doorProgress(this);
  }

  setShoveHeld(held: boolean): void {
    this.shoveBtn = held;
  }

  // -------------------------------------------------------------- flow control

  startLevel(id: number): void {
    return screens.startLevel(this, id);
  }

  /**
   * Doors open after a short hold. Japanese then English keeps playing into the run.
   * The run (boss cut, intro card, or play) starts once the doors are open.
   */
  tickArrival(dt: number): void {
    return screens.tickArrival(this, dt);
  }

  /** Hand off to the boss cut, the intro card, or play. Doors are already open. */
  beginRun(): void {
    return screens.beginRun(this);
  }

  /** Tap to skip (or natural end) of the boss cutscene → intro card or play. */
  skipBossCut(): void {
    return screens.skipBossCut(this);
  }

  /** Where the cutscene camera looks: the boss (or the middle of the L100 gauntlet). */
  bossFocus(sim: Sim): { x: number; z: number; k: number } | null {
    const bs = sim.crowd.bosses();
    if (!bs.length) return null;
    let x = 0;
    let z = 0;
    for (const a of bs) {
      x += a.body.x;
      z += a.body.z;
    }
    return { x: x / bs.length, z: z / bs.length, k: bs.length > 2 ? 0.55 : 1 };
  }

  /** Dismiss the intro card and start the door timer. */
  dismissIntro(markSeen = true): void {
    return screens.dismissIntro(this, markSeen);
  }

  /** Re-show an intro card from the legend (does not start a level). */
  reviewIntro(kind: IntroKind): void {
    return screens.reviewIntro(this, kind);
  }

  /** Close a legend-only intro review. */
  closeIntroReview(): void {
    return screens.closeIntroReview(this);
  }

  /** Mark FTUE complete once the player has dragged or time ran out. */
  completeFtue(): void {
    return screens.completeFtue(this);
  }

  releaseFtueHold(): void {
    return screens.releaseFtueHold(this);
  }

  /** Re-bind FTUE hold when the run actually becomes interactive; ignore residual input briefly. */
  armFtuePlay(): void {
    return screens.armFtuePlay(this);
  }

  /** One-shot: first lean or bounce on any king explains the temper bar. */
  noteBossWear(): void {
    return screens.noteBossWear(this);
  }

  /** Light L1–L5 shove / first Mage Breeze / first Gear L gloves chip. */
  armEarlyTeach(): void {
    return screens.armEarlyTeach(this);
  }

  /** Pause a running level (no-op otherwise). `auto` = backgrounded / blurred. */
  pause(auto = false): void {
    return screens.pause(this, auto);
  }

  resume(): void {
    return screens.resume(this);
  }

  togglePause(): void {
    return screens.togglePause(this);
  }

  /** Show a brief coloured skill/action callout pill on the HUD. */
  showSkillCallout(text: string, color = '#ffd54f', dur = 1.25): void {
    this.skillCallout = { text, color, until: this.clock + dur };
  }

  /**
   * Close matte-black train screen doors → start level behind closed doors →
   * hold ~1s (or loading) → open doors to reveal the train / intro UI.
   */
  transitionToLevel(id: number): void {
    const lv = getLevel(id);
    if (!lv || !lv.playable) return;
    if (!this.trial && !isLevelUnlocked(this.save, id)) {
      this.hooks.onToast?.(id === 100 ? t().finaleLocked : t().levelLocked);
      return;
    }
    this.audio.unlock();
    const en = getLang() === 'en';
    const title = `${lv.id} · ${en ? lv.stationEn : lv.stationZh}`;
    const subtitle = en ? lv.flavourEn : lv.flavourZh;
    void playDoorTransition({
      parent: document.getElementById('app'),
      holdMs: 950,
      title,
      subtitle,
      variant: 'default',
      onCloseSound: () => this.audio.doorSlideClose(),
      onOpenSound: () => this.audio.doorSlideOpen(),
      onCovered: () => {
        this.startLevel(id);
      },
    });
  }

  /** Close black train screen doors → return to menu behind closed doors → open doors. */
  transitionGoMenu(): void {
    this.audio.unlock();
    void playDoorTransition({
      parent: document.getElementById('app'),
      holdMs: 800,
      title: t().title,
      subtitle: t().titleCantonese,
      variant: 'default',
      onCloseSound: () => this.audio.doorSlideClose(),
      onOpenSound: () => this.audio.doorSlideOpen(),
      onCovered: () => {
        this.goMenu();
      },
    });
  }

  /** Snappy black train screen door wipe between major menu screens. */
  transitionOpenScreen(screen: 'levels' | 'legend' | 'menu' | 'characters'): void {
    this.audio.unlock();
    const dict = t();
    const title = screen === 'levels' ? dict.levelsTitle : screen === 'legend' ? dict.legendTitle : screen === 'characters' ? dict.charTitle : dict.title;
    void playDoorTransition({
      parent: document.getElementById('app'),
      holdMs: 420,
      title,
      variant: 'fast',
      onCloseSound: () => this.audio.doorSlideClose(),
      onOpenSound: () => this.audio.doorSlideOpen(),
      onCovered: () => {
        if (screen === 'characters') this.openCharacters();
        else this.openScreen(screen);
      },
    });
  }

  /** Menu sub-screens (level select, passenger legend). Only from outside a run. */
  openScreen(screen: 'levels' | 'legend' | 'menu' | 'characters'): void {
    return screens.openScreen(this, screen);
  }

  /** True while a full-screen menu backdrop hides the 3D view. */
  get backdrop(): boolean {
    return BACKDROP_SCREENS.includes(this.screen) || (this.screen === 'skills' && !this.skillsOverRun);
  }

  /** Explicitly abandon the run (if any) and return to the main menu. */
  goMenu(): void {
    return screens.goMenu(this);
  }

  /**
   * Open the skill tree as an overlay. From a run it pauses first and remembers
   * where to go back to; the run itself is untouched.
   */
  openSkills(): void {
    return screens.openSkills(this);
  }

  /** True while the skill tree is open on top of a (paused or finished) run. */
  get skillsOverRun(): boolean {
    return this.screen === 'skills' && this.skillsReturn !== 'menu' && !!this.level;
  }

  /** Close the skill tree and return to wherever it was opened from. */
  closeSkills(): void {
    return screens.closeSkills(this);
  }

  /** v0.7: switch active skill loadout (配點1/2/3). Applies from the next run (runSkills is a copy). */
  setLoadout(idx: number): void {
    return settings.setLoadout(this, idx);
  }

  /** v0.7: free instant respec of the active loadout (refunds everything incl. ultimates). */
  resetSkills(): void {
    return settings.resetSkills(this);
  }

  /** iOS trial car. Preset kit, no coins or clears. */
  startTrial(id: CharacterId): void {
    return screens.startTrial(this, id);
  }

  techBuy(id: string): boolean {
    return settings.techBuy(this, id);
  }

  techSell(id: string): boolean {
    return settings.techSell(this, id);
  }

  techExpand(): boolean {
    return settings.techExpand(this);
  }

  techPlace(p: Placement): boolean {
    return settings.techPlace(this, p);
  }

  techRemove(index: number): void {
    return settings.techRemove(this, index);
  }

  techRotate(index: number): boolean {
    return settings.techRotate(this, index);
  }

  techSetTier(index: number, tier: Tier): boolean {
    return settings.techSetTier(this, index, tier);
  }

  techAutoPack(): void {
    return settings.techAutoPack(this);
  }

  techRecommend(levelId: number): void {
    return settings.techRecommend(this, levelId);
  }

  techUseSet(index: number): void {
    return settings.techUseSet(this, index);
  }

  /** v0.7 / v0.8.1 / clear-UX: one-time SP / coin / stars migration notices. */
  consumeRespecNotice(): boolean {
    return settings.consumeRespecNotice(this);
  }

  /** Set or clear display name; marks rename sheet as seen. */
  setDisplayName(name: string | null): void {
    return settings.setDisplayName(this, name);
  }

  /** Skip rename sheet (keeps empty name → placeholder on boards). */
  skipRename(): void {
    return settings.skipRename(this);
  }

  /** Drop ice cube shells on agents caught in a frost burst. */
  paintFreezeShells(x: number, z: number, radius: number): void {
    return feedback.paintFreezeShells(this, x, z, radius);
  }

  /** Icy body tint so pure ice / mixes read on people (uses chill window). */
  paintIceTint(x: number, z: number, radius: number): void {
    return feedback.paintIceTint(this, x, z, radius);
  }

  /** Downward squash kick on agents (gravity / freezing-sink / funnel). */
  paintSquash(x: number, z: number, radius: number, amount = 0.8): void {
    return feedback.paintSquash(this, x, z, radius, amount);
  }

  /** Wind shove pose: offset + velocity along the cone so the lane reads mid-cast. */
  paintWindShove(x: number, z: number, dx: number, dz: number, range: number, width: number): void {
    return feedback.paintWindShove(this, x, z, dx, dz, range, width);
  }

  /** Amber sink pillars on each freeze-shell target (ig hybrid). */
  paintSinkPillars(x: number, z: number, radius: number): void {
    return feedback.paintSinkPillars(this, x, z, radius);
  }

  /** Drain sim.events into VFX immediately (UI casts happen between frames). */
  flushSimEvents(): void {
    return feedback.flushSimEvents(this);
  }

  tryUltimate(kind: UltKind): void {
    return feedback.tryUltimate(this, kind);
  }

  tryLeap(): void {
    return feedback.tryLeap(this);
  }

  trySecondWind(): void {
    return feedback.trySecondWind(this);
  }

  /** v0.8 mage spell bar. */
  tryAbility(id: string): void {
    return feedback.tryAbility(this, id);
  }

  onWin(): void {
    return screens.onWin(this);
  }

  onLose(): void {
    return screens.onLose(this);
  }

  // ------------------------------------------------------------------- juice

  handleEvent(e: SimEvent): void {
    return feedback.handleEvent(this, e);
  }

  updateVignette(dt: number): void {
    return hud.updateVignette(this, dt);
  }

  /**
   * Screen stick → sim input. intentX is screen-right, intentZ is screen-up.
   * The sim applies world (x, −z), so pass world X and negated world Z.
   * Basis is the camera from the previous frame (follow runs after this sample).
   */
  stickInput(d: { intentX: number; intentZ: number; magnitude: number }): PlayerInput {
    const { fx, fz, rx, rz } = this.train.groundAxes();
    const wx = d.intentX * rx + d.intentZ * fx;
    const wz = d.intentX * rz + d.intentZ * fz;
    const who = this.trial?.character ?? this.save.character;
    const gloves = who === 'tech' && this.runMods.techGloves === true;
    return { x: wx, z: -wz, mag: d.magnitude, shoveHeld: (who === 'hero' || gloves) && (this.shoveBtn || this.input.shoveKey) };
  }

  // -------------------------------------------------------------------- loop

  loop(now: number): void {
    this.raf = requestAnimationFrame(this.loop);
    const rawDt = (now - this.lastT) / 1000;
    const dt = Math.min(0.1, Math.max(0, rawDt));
    this.lastT = now;
    this.tickProbe(rawDt);
    this.clock += dt;

    const playing = this.screen === 'playing';
    if (this.input.enabled && !playing) this.input.reset();
    this.input.enabled = playing;
    this.input.tick(dt);
    const sim = this.sim;
    let alpha = 1;

    if (sim) {
      this.tickArrival(dt);
      const active = this.screen === 'playing' || ((this.screen === 'win' || this.screen === 'lose') && !sim.ambient);
      const runAmbient = sim.ambient && (this.screen === 'skills' || BACKDROP_SCREENS.includes(this.screen));
      if (active || runAmbient) {
        const fixed = 1 / TUNING.physics.hz;
        if (this.hitStop > 0) {
          this.hitStop -= dt;
        } else {
          this.acc += dt;
        }
        const d = this.input.drag;
        const input: PlayerInput =
          this.screen === 'playing' && !sim.ambient && this.resultDelay < 0
            ? this.stickInput(d)
            : NO_INPUT;
        let steps = 0;
        while (this.acc >= fixed && steps < TUNING.physics.maxSubSteps) {
          sim.step(fixed, input);
          this.acc -= fixed;
          steps++;
        }
        if (steps >= TUNING.physics.maxSubSteps) this.acc = 0;
        alpha = this.acc / fixed;
        for (const e of sim.events) this.handleEvent(e);
        sim.events.length = 0;
      }

      if (!sim.ambient) this.updatePlayFrame(sim, dt);
      this.train.setDoorOpenValue(sim.doorOpen);
      const pb = sim.player.body;
      const cut = this.screen === 'boss';
      this.crowd.faceBosses(cut ? this.train.camera.position : null);
      this.crowd.allBossTags = cut;
      // Cutscene: no type badges (focus far away) so the king owns the frame.
      this.crowd.update(alpha, dt, this.clock, this.train.camera, sim.ambient ? null : cut ? { x: 99, z: 99 } : { x: pb.x, z: pb.z });
      this.player.mesh.visible = !sim.ambient;
      this.player.update(sim.player, alpha, dt, sim.time, this.clock);
      const b = sim.player.body;
      const camTarget = sim.ambient ? { x: 0, z: PLAYER_START.z + Math.sin(this.clock * 0.2) * 0.6 } : { x: b.px + (b.x - b.px) * alpha, z: b.pz + (b.z - b.pz) * alpha };
      let focus: { x: number; z: number; k: number } | null = null;
      if (this.screen === 'boss' && this.bossCut) {
        const c = this.bossCut;
        const prevT = c.t;
        // Wall clock, so the 3D camera stays in sync with the CSS title-card timeline.
        if (!c.hold) c.t = (performance.now() - c.start) / 1000;
        const f = this.bossFocus(sim);
        if (f) {
          // Ease in over 0.45 s, hold, ease back out over the last 0.35 s.
          const ein = Math.min(1, c.t / 0.45);
          const eout = Math.min(1, Math.max(0, (c.dur - c.t) / 0.35));
          f.k *= Math.min(ein * ein * (3 - 2 * ein), eout);
          focus = f;
          // Boss pose: a stomp + puff when the title slams in.
          if (!c.slammed && c.t > (c.full ? 0.55 : 0.25)) {
            c.slammed = true;
            for (const a of sim.crowd.bosses()) {
              a.bumpAcc = 1;
              this.effects.puff(a.body.x, 0.3, a.body.z, 14, 0xffc928, 2.2, 1.1, 0.5);
            }
            this.train.addTrauma(0.35);
            this.audio.angryHit();
            haptic([30, 40, 60], 0);
          } else if (c.slammed && Math.floor(c.t * 3) !== Math.floor(prevT * 3)) {
            for (const a of sim.crowd.bosses()) a.bumpAcc = Math.max(a.bumpAcc, 0.45);
          }
        }
        if (c.t >= c.dur && !c.hold) this.skipBossCut();
      }
      this.train.follow(camTarget, dt, focus);
    } else {
      this.train.follow({ x: 0, z: PLAYER_START.z }, dt);
    }

    if (sim && !sim.ambient) this.train.setGuideFocus(sim.player.body.z, this.showFtueGhost);
    else this.train.setGuideFocus(null, false);
    this.train.update(dt);
    this.effects.update(dt);
    this.updateVignette(dt);
    // Menus cover the canvas with key art: don't burn GPU / battery drawing under it.
    if (!this.backdrop) this.renderer.render(this.train.scene, this.train.camera);
  }

  updatePlayFrame(sim: Sim, dt: number): void {
    const p = sim.player;
    const b = p.body;
    const now = sim.time;

    // Result handling (short celebration / slam before the overlay).
    if (this.screen === 'playing') {
      if (this.ftuePlayGrace > 0) this.ftuePlayGrace = Math.max(0, this.ftuePlayGrace - dt);
      const moved = this.input.drag.magnitude > 0.25;
      if (this.ftueHoldTimer) {
        // Green-door cue stays for the whole hold. It only leaves on a real steer (after grace).
        this.showFtueGhost = true;
        if (this.sim) this.sim.holdDoorTimer = true;
        if (moved && this.ftuePlayGrace <= 0) {
          this.releaseFtueHold();
          this.completeFtue();
          this.armEarlyTeach();
          this.hooks.onState();
        }
      } else if (this.showFtueGhost) {
        this.ftueGhostT -= dt;
        if (this.ftueGhostT <= 0) {
          this.showFtueGhost = false;
          this.ftueGhostT = 0;
          this.armEarlyTeach();
          this.hooks.onState();
        }
      }
      if (this.teachTipT > 0 && !(this.teachSticky && this.teachTip === 'cast')) {
        this.teachTipT = Math.max(0, this.teachTipT - dt);
      }
    }

    if (sim.result && this.screen === 'playing') {
      if (sim.result === 'win') {
        // Black train screen doors close → swap to Win UI behind closed doors → 1s hold → doors open revealing Win UI.
        if (!this.clearWiping) {
          this.clearWiping = true;
          this.resultDelay = 99;
          this.train.setDoorsOpen(true);
          this.train.setWarning(0);
          void playClearWipe({
            parent: document.getElementById('app'),
            holdMs: 1000,
            title: t().win,
            subtitle: this.level ? `${this.level.id} · ${getLang() === 'en' ? this.level.stationEn : this.level.stationZh}` : undefined,
            showExitIcon: true,
            variant: 'win',
            onCloseSound: () => this.audio.doorSlideClose(),
            onOpenSound: () => this.audio.doorSlideOpen(),
            onCovered: () => {
              if (this.sim?.result === 'win' && this.screen === 'playing') this.onWin();
            },
          }).then(() => {
            this.clearWiping = false;
            this.resultDelay = 0;
            if (this.sim?.result === 'win' && this.screen === 'playing') this.onWin();
          });
        }
      } else {
        if (!this.clearWiping) {
          this.clearWiping = true;
          this.resultDelay = 99;
          this.audio.doorClose();
          this.train.addTrauma(0.5);
          void playDoorTransition({
            parent: document.getElementById('app'),
            holdMs: 1000,
            title: t().lose,
            subtitle: this.level ? `${this.level.id} · ${getLang() === 'en' ? this.level.stationEn : this.level.stationZh}` : undefined,
            variant: 'lose',
            onCloseSound: () => this.audio.doorSlideClose(),
            onOpenSound: () => this.audio.doorSlideOpen(),
            onCovered: () => {
              if (this.sim?.result === 'lose' && this.screen === 'playing') this.onLose();
            },
          }).then(() => {
            this.clearWiping = false;
            this.resultDelay = 0;
            if (this.sim?.result === 'lose' && this.screen === 'playing') this.onLose();
          });
        }
      }
    }

    if (this.screen !== 'playing') {
      this.effects.setPath([], this.clock);
      return;
    }

    // Door-closing warning: lights + beeps speeding up in the last seconds.
    const W = TUNING.door.warnTime;
    if (!sim.result && sim.timeLeft < W && sim.timeLeft > 0) {
      if (!this.doorMinded) {
        this.doorMinded = true;
        this.beepT = 0.75;
        this.audio.doorWarn();
        this.hooks.onToast?.(t().doorMind);
      }
      const u = 1 - sim.timeLeft / W;
      this.train.setWarning(u);
      this.beepT -= dt;
      if (this.beepT <= 0) {
        this.beepT = 0.6 - 0.47 * u;
        this.audio.warnBeep(u);
        if (u > 0.6) haptic(6, 0);
      }
    } else {
      this.train.setWarning(0);
    }

    // Closed-door push feedback (toast + flash + buzz), rate-limited ~2s.
    if (!sim.result) {
      const d = this.input.drag;
      // Same world X the sim stepped with. Raw screen intentX is no longer "toward the door".
      const bay = sim.closedBayPush(this.stickInput(d).x, d.magnitude);
      if (bay !== null && now - this.closedDoorToastAt >= 2) {
        this.closedDoorToastAt = now;
        this.train.flashClosedBay(bay);
        this.audio.deny();
        haptic(10, 30);
        this.hooks.onToast?.(t().doorClosedToast);
      }
    }

    if (this.doorBannerT > 0) {
      this.doorBannerT = Math.max(0, this.doorBannerT - dt);
    }

    // SPD / Leap afterimages.
    if (p.isDashing(now) || p.isLeaping(now)) {
      this.ghostT -= dt;
      if (this.ghostT <= 0) {
        this.ghostT = 0.04;
        this.effects.ghost(b.x, b.z, Math.atan2(p.faceX, p.faceZ));
      }
      this.train.setFovExtra(p.isDashing(now) ? 6 : 3.5);
    } else {
      this.train.setFovExtra(0);
    }
    // Distinct per-character movement trail particles so all 3 characters read uniquely in motion!
    const sp = Math.hypot(b.vx, b.vz);
    const who = this.trial?.character ?? this.save.character;
    if (p.isCharging(now) && Math.random() < dt * 25) {
      this.effects.puff(b.x, 0.1, b.z, 1, 0xff8a80, 0.8, 0.9, 0.4, 0.4);
    } else if (p.isRushing(now) && Math.random() < dt * 18) {
      // Hero Momentum Rush: golden-orange power sparks!
      this.effects.puff(b.x, 0.35, b.z, 1, 0xffb74d, 1.1, 0.85, 0.35, 0.5);
    } else if (who === 'mage' && sp > 0.85 && Math.random() < dt * 11) {
      // Katie: violet/teal weather motes trailing her fast stride
      this.effects.puff(b.x, 0.45, b.z, 1, 0xb388ff, 0.65, 0.7, 0.38, 0.45);
    } else if (who === 'tech' && sp > 0.9 && Math.random() < dt * 9) {
      // Gear L: crisp cyber-emerald micro sparks
      this.effects.puff(b.x, 0.25, b.z, 1, 0x39ff8a, 0.55, 0.6, 0.3, 0.3);
    } else if (who === 'hero' && p.mods.moveSpeed >= 1.15 && sp > 1.3 && Math.random() < dt * 10) {
      // Hero Light Feet / Open Lane speed trail
      this.effects.puff(b.x, 0.12, b.z, 1, 0x80deea, 0.7, 0.65, 0.32, 0.25);
    }
    // WIS path highlight.
    this.effects.setPath([], this.clock);
    // Stench clouds, angry steam, and 黎生 (rusher) sprint dust!
    this.stinkT -= dt;
    if (this.stinkT <= 0) {
      this.stinkT = 0.18;
      const low = this.quality === 'low';
      for (const a of sim.crowd.agents) {
        if (a.kind === 'stench' && Math.random() < (low ? 0.5 : 0.15)) {
          this.effects.puff(a.body.x, 1.0, a.body.z, 1, 0x9ccc65, 0.25, 1.3, 1.1, 0.5, 0.2);
        } else if (a.kind === 'angry' && a.windup >= 0) {
          const side = Math.random() < 0.5 ? -1 : 1;
          this.effects.puff(a.body.x + side * 0.2, 1.35, a.body.z, 2, 0xf4f4f4, 0.5, 1.1, 0.55, 1.6, 0.4);
        } else if (a.kind === 'rusher' && a.mode === 'boarder' && a.rusherChargeUntil > now) {
          this.effects.puff(a.body.x - 0.18, 0.16, a.body.z, 2, 0xffcdd2, 0.9, 0.75, 0.32, 0.35);
        }
      }
    }
    // Squeeze feedback: pushing hard into a wall of people.
    if (p.pushing && b.pressure > 0.08 && Math.random() < dt * 6) {
      this.effects.puff(b.x + p.faceX * 0.3, 0.9, b.z + p.faceZ * 0.3, 1, 0xffffff, 0.6, 0.6, 0.3);
      this.train.addTrauma(0.02);
    }

    // 大聲公: muffled chatter blips while you're inside a noise zone (synth only).
    this.chatterT -= dt;
    if (p.noiseDrain > 0 && this.chatterT <= 0) {
      this.chatterT = 0.28 + Math.random() * 0.3;
      this.audio.chatter(Math.min(1, p.noiseDrain / TUNING.types.loud.drainPeak));
    }
    // HUD refresh at ~12 Hz.
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.08;
      this.hooks.onState();
    }
  }

  dispose(): void {
    this.alive = false;
    this.stopLoop();
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('pagehide', this.onBackground);
    window.removeEventListener('pageshow', this.onForeground);
    window.removeEventListener('blur', this.onWindowBlur);
    this.crowd.dispose();
    this.input.dispose();
    this.renderer.dispose();
  }
}

export { DOOR_Z };
