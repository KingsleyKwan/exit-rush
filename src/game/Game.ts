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
import { playClearWipe } from '../ui/clearWipe';
import type { IntroKind } from './intros';
import type { PassengerKind } from './PassengerTypes';
import { loadSave, writeSave, type QualityLevel, type QualitySetting, type SaveData, type SkillState } from './storage';
import { FpsProbe, PROBE_MIN_FPS, pixelRatioFor, resolveQuality } from './quality';
import { setLang, getLang, t, fmt } from '../i18n';
import { stationReading } from './stations';
import { Sim } from './sim/Sim';
import { TUNING } from './sim/tuning';
import type { SimEvent, UltKind } from './sim/events';
import type { PlayerInput } from './sim/PlayerSim';

export type GameScreen = 'menu' | 'levels' | 'legend' | 'characters' | 'boss' | 'intro' | 'arrival' | 'playing' | 'paused' | 'skills' | 'win' | 'lose';

/** v0.7 boss entrance cutscene lengths (s): first time / repeat visits. */
export const BOSS_CUT_FULL = 2.6;
export const BOSS_CUT_SHORT = 1.1;

/** Screens drawn over the full-bleed key art (the 3D view is hidden, so skip rendering it). */
const BACKDROP_SCREENS: GameScreen[] = ['menu', 'levels', 'legend', 'characters'];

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
  /** True while the clear wipe overlay is playing (freeze win path). */
  private clearWiping = false;
  /** Rate-limit crowd density toasts. */
  private crowdToastAt = -10;
  private crowdTeachShown = false;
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
  private ftuePlayGrace = 0;
  /** Brief early-run teach chip: hold-shove / breeze / gloves / first boss. */
  teachTip: 'shove' | 'cast' | 'gear' | 'boss' | null = null;
  /** Seconds left on the teach chip (visual; chip hides via CSS). */
  teachTipT = 0;
  /** Empty-book Breeze pulse stays up until the first successful w1. */
  private teachSticky = false;
  /** Level-start door-count banner countdown (seconds). 0 = hidden. */
  doorBannerT = 0;
  /** Open-door count shown on the level-start banner. */
  doorBannerOpen = 0;
  /** Rate-limit closed-door toast (sim time of last toast). */
  private closedDoorToastAt = -99;
  /** Resolved render tier currently applied. */
  quality: QualityLevel = 'high';
  /** Whether the WebGL context was created with antialias (fixed for its lifetime). */
  readonly antialias: boolean;
  private probe = new FpsProbe();
  private saveWarned = false;
  private shoveBtn = false;
  private acc = 0;
  private hitStop = 0;
  private raf = 0;
  /** False after dispose, so a late OS resume cannot restart the loop. */
  private alive = true;
  private lastT = 0;
  /** Real seconds since boot (render clock). */
  clock = 0;
  private hudT = 0;
  private beepT = 0;
  /** Closing-door chime already played this run. */
  private doorMinded = false;
  /** Doors-shut station call before the run starts. Null once the doors have opened. */
  private arrival: { hold: number; phase: 'call' | 'open'; open: number } | null = null;
  private ghostT = 0;
  private stinkT = 0;
  /** 大聲公 chatter-blip timer. */
  private chatterT = 0;
  private resultDelay = -1;
  private hooks: GameHooks;
  private canvas: HTMLCanvasElement;
  private vignette: HTMLDivElement;
  private vg = { g: 0, r: 0, b: 0, f: 0, fr: 0 };
  private vgApplied = { g: -1, r: -1, b: -1, f: -1 };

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

  private computeMods(skills: SkillState): PlayerMods {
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
    if (!entitlements().canPlay(id)) return false;
    this.save.character = id;
    // Sync active tree into runSkills for UI.
    if (id === 'hero') {
      this.save.skills = { ...this.save.loadouts[this.save.activeLoadout] };
    } else if (id === 'mage') {
      const slot = this.save.mage.loadouts[this.save.mage.active] ?? this.save.mage.loadouts[0];
      const earned = earnedFromProgress(progressOf(this.save, 'mage'));
      slot.points = Math.max(0, earned - spentOf(slot));
      this.save.mage.loadouts[this.save.mage.active] = slot;
    } else if (id === 'tech') {
      grantTechStarterIfNeeded(this.save.tech);
    }
    syncTopLevelProgress(this.save);
    this.persist();
    this.hooks.onState();
    return true;
  }

  openCharacters(): void {
    warmCharPortraits();
    this.screen = 'characters';
    this.hooks.onState();
  }

  private makeAmbient(): void {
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
  private setStationFor(lv: LevelDef): void {
    const list = playableLevels();
    const i = Math.max(0, list.findIndex((l) => l.id === lv.id));
    const lo = Math.max(0, Math.min(i - 2, list.length - 5));
    this.train.setStation(lv, list.slice(lo, lo + 5));
  }

  private bindSim(sim: Sim): void {
    this.sim = sim;
    this.crowd.bind(sim.crowd);
    this.crowd.setDoorBlock(sim.doorBlock);
    this.effects.clear();
    this.acc = 0;
  }

  private onResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.train.setAspect(w / h);
  };

  private onVisibility = (): void => {
    if (document.hidden) this.onBackground();
    else this.onForeground();
  };

  /** Tab hidden / app backgrounded / page unloading: pause the run and silence audio. */
  private onBackground = (): void => {
    this.pause(true);
    this.input.reset();
    this.shoveBtn = false;
    this.audio.suspend();
    this.stopLoop();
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
    this.lastT = performance.now();
    this.acc = 0;
    this.probe.restart();
    this.kickLoop();
    this.audio.resume(true);
  }

  /** Back in view: resume audio, but the run stays paused until the player taps Resume. */
  private onForeground = (): void => {
    if (document.hidden) return;
    this.lastT = performance.now();
    this.acc = 0;
    this.probe.restart();
    this.kickLoop();
    this.audio.resume();
  };

  private stopLoop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private kickLoop(): void {
    if (!this.alive || this.raf) return;
    this.lastT = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  /** Entitlement flags changed. Repaint; the save's stars and coins are already intact. */
  noteEntitlements(): void {
    this.hooks.onState();
  }

  private onWindowBlur = (): void => {
    this.pause(true);
  };

  /** Public toast helper for UI screens (hooks stay private). */
  toast(msg: string): void {
    this.hooks.onToast?.(msg);
  }

  persist(): void {
    this.save.lang = getLang();
    const ok = writeSave(this.save);
    if (!ok && !this.saveWarned) {
      this.saveWarned = true;
      this.hooks.onToast?.(t().saveFailed);
    }
  }

  // ----------------------------------------------------------------- quality

  /** Apply a render tier live. Antialias is fixed per WebGL context (see `antialias`). */
  private applyQuality(q: QualityLevel): void {
    this.quality = q;
    this.renderer.setPixelRatio(pixelRatioFor(q));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    const shadows = q === 'high';
    this.train.setShadows(shadows);
    this.crowd.setDetail(q);
    if (this.renderer.shadowMap.enabled !== shadows) {
      this.renderer.shadowMap.enabled = shadows;
      // Shadow defines are baked into shader programs — force a recompile.
      this.train.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(m)) m.forEach((x) => (x.needsUpdate = true));
        else if (m) m.needsUpdate = true;
      });
    }
  }

  private probeWanted(): boolean {
    return this.save.quality === 'auto' && this.save.autoQuality === null;
  }

  /** User setting: auto → low → high. Re-runs the probe when switching back to auto. */
  setQuality(setting: QualitySetting): void {
    this.save.quality = setting;
    if (setting === 'auto') {
      this.save.autoQuality = null;
      this.probe.reset();
    } else {
      this.probe.done = true;
    }
    this.applyQuality(resolveQuality(setting, this.save.autoQuality));
    this.persist();
    this.hooks.onState();
  }

  /** Settings toggle: floating passenger-type icons. */
  setMuted(muted: boolean): void {
    this.save.muted = muted;
    this.audio.setMuted(muted);
    this.persist();
    this.hooks.onState();
  }

  toggleMute(): void {
    this.setMuted(!this.save.muted);
  }

  setMasterVol(v: number): void {
    this.save.masterVol = v;
    this.audio.setMaster(v);
    this.persist();
  }

  setMusicVol(v: number): void {
    this.save.musicVol = v;
    this.audio.setMusic(v);
    this.persist();
  }

  setSfxVol(v: number): void {
    this.save.sfxVol = v;
    this.audio.setSfx(v);
    this.persist();
  }

  setTypeIcons(on: boolean): void {
    this.save.typeIcons = on;
    this.crowd.setIcons(on);
    this.persist();
    this.hooks.onState();
  }

  /** True when the chosen tier wants a different antialias than the live context has. */
  needsReloadForAA(): boolean {
    return (this.quality === 'high') !== this.antialias;
  }

  private tickProbe(rawDt: number): void {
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
    return this.sim && !this.sim.ambient ? this.sim.timeLeft : 0;
  }

  staminaFrac(): number {
    const p = this.sim?.player;
    return p ? p.stamina / p.staminaMax : 1;
  }

  manaFrac(): number {
    const p = this.sim?.player;
    if (!p || p.manaMax <= 0) return 0;
    return Math.max(0, Math.min(1, p.mana / p.manaMax));
  }

  /** 大聲公: current loudmouth noise drain on the player (stamina/s; 0 outside every zone). */
  noiseDrain(): number {
    return this.sim && !this.sim.ambient ? this.sim.player.noiseDrain : 0;
  }

  isWinded(): boolean {
    return this.sim?.player.winded ?? false;
  }

  /** 0 = ready … 1 = just used. */
  shoveCooldown(): number {
    const p = this.sim?.player;
    return p ? p.shoveCd / TUNING.player.shove.cooldown : 0;
  }

  shoveCharge(): number {
    return this.sim?.player.shoveCharge ?? 0;
  }

  ultCooldown(kind: UltKind): number {
    const p = this.sim?.player;
    if (!p) return 0;
    const who = this.trial?.character ?? this.save.character;
    const worn = who === 'tech' && this.runMods.techCore === kind ? this.runMods.techUltCd : undefined;
    return p.ultCd[kind] / (worn || TUNING.ult.cooldown);
  }

  /** 0–1 remaining cooldown of a Tier-3 active ('leap' | 'wind'). */
  activeCooldown(id: 'leap' | 'wind'): number {
    const p = this.sim?.player;
    if (!p) return 0;
    const K = TUNING.skills;
    return id === 'leap' ? p.activeCd.leap / K.leapCd : p.activeCd.wind / K.secondWindCd;
  }

  ultActive(kind: UltKind): boolean {
    const p = this.sim?.player;
    if (!p || !this.sim) return false;
    const now = this.sim.time;
    return kind === 'str' ? p.isCharging(now) : kind === 'spd' ? p.isDashing(now) : p.isSensing(now);
  }

  doorProgress(): number {
    return this.sim && !this.sim.ambient ? this.sim.doorProgress() : 0;
  }

  setShoveHeld(held: boolean): void {
    this.shoveBtn = held;
  }

  // -------------------------------------------------------------- flow control

  startLevel(id: number): void {
    const level = getLevel(id);
    if (!level || !level.playable) return;
    // Trials are scripted cars, not the station grid. Everyone else plays in order.
    if (!this.trial && !isLevelUnlocked(this.save, id)) {
      this.hooks.onToast?.(id === 100 ? t().finaleLocked : t().levelLocked);
      return;
    }
    this.audio.unlock();
    this.level = level;
    this.setStationFor(level);
    this.train.setOpenBays(openDoorBays(level.id, level.openDoors));
    this.train.flashAnnouncement(level, getLang());
    this.audio.startAmbience(level.density, level.id === 100);
    this.lastClear = null;
    this.autoPaused = false;
    this.pendingIntro = null;
    this.activeTip = level.tipKind ?? null;
    const openN = openDoorBays(level.id, level.openDoors).length;
    // Banner when fewer than 3 doors open (L8–15: 2, L16+: 1, v0.7 relief levels: 2).
    this.doorBannerOpen = openN;
    this.doorBannerT = openN < 3 ? 3.6 : 0;
    this.closedDoorToastAt = -99;
    const who = this.trial?.character ?? this.save.character;
    if (who === 'tech' && !this.trial) {
      if (grantTechStarterIfNeeded(this.save.tech)) this.persist();
    }
    this.runSkills = this.trial?.character === 'mage'
      ? trialSpellState()
      : { ...activeTreeState(this.save) };
    // Run-only Breeze: empty Mage book would otherwise have no cast and no shove.
    // Not persisted. starterBreeze is a mild w1 bump for this grant only.
    let starterBreeze = false;
    if (who === 'mage' && !this.trial && !(this.runSkills.known && this.runSkills.known.length)) {
      this.runSkills = { ...this.runSkills, known: ['w1'] };
      starterBreeze = true;
    }
    this.runMods = this.computeMods(this.runSkills);
    if (starterBreeze) this.runMods = { ...this.runMods, starterBreeze: true };
    // Cold-start assert: Gear L must shove after grant. Re-grant + recompute if not.
    if (who === 'tech' && !this.trial && this.runMods.techGloves !== true) {
      grantTechStarterIfNeeded(this.save.tech);
      this.persist();
      this.runMods = this.computeMods(this.runSkills);
    }
    const sim = new Sim(level, this.runMods, Math.random);
    this.bindSim(sim);
    this.player.setSkin(characterOf(this.trial?.character ?? this.save.character).skin);
    this.player.mesh.visible = true;
    this.resultDelay = -1;
    this.clearWiping = false;
    this.crowdTeachShown = false;
    this.crowdToastAt = -10;
    this.hitStop = 0;
    this.beepT = 0;
    this.doorMinded = false;
    this.input.reset();
    this.shoveBtn = false;
    sim.doorOpen = 0;
    this.train.setDoorOpenValue(0);
    this.train.setWarning(0);

    // FTUE ghost on first L1 (any character, virgin / !ftueDone) — door clock waits until steer.
    if (shouldFtueHold(this.save, id, !!this.trial) && this.save.ftueDone) {
      this.save.ftueDone = false;
    }
    this.ftueHoldTimer = shouldFtueHold(this.save, id, !!this.trial);
    this.showFtueGhost = this.ftueHoldTimer;
    this.ftueGhostT = this.showFtueGhost ? 6 : 0;
    this.ftuePlayGrace = 0;
    sim.holdDoorTimer = this.ftueHoldTimer;
    this.teachTip = null;
    this.teachTipT = 0;
    this.teachSticky = false;
    if (!this.showFtueGhost) this.armEarlyTeach();

    const intro = level.introKind;
    if (intro && !this.save.seenIntros.includes(intro)) {
      this.pendingIntro = intro as IntroKind;
    }
    // Boss entrance waits until the doors have opened, so its clock starts then.
    this.bossCut = null;
    this.arrival = { hold: 0, phase: 'call', open: 0 };
    this.screen = 'arrival';
    const dict = t();
    this.audio.stationCall(
      fmt(dict.trainCallJa, { station: stationReading(level.stationEn) }),
      fmt(dict.trainCallEn, { station: level.stationEn }),
    );
    this.hooks.onState();
  }

  /**
   * Doors open after a short hold. Japanese then English keeps playing into the run.
   * The run (boss cut, intro card, or play) starts once the doors are open.
   */
  private tickArrival(dt: number): void {
    const a = this.arrival;
    if (this.screen !== 'arrival' || !a || !this.sim) return;
    if (document.hidden) return;
    a.hold += dt;
    if (a.phase === 'call' && a.hold >= 0.45) {
      a.phase = 'open';
      this.audio.doorOpen();
    }
    if (a.phase === 'open') {
      a.open = Math.min(1, a.open + dt / 0.85);
      this.sim.doorOpen = a.open;
      if (a.open >= 1) this.beginRun();
    } else {
      this.sim.doorOpen = 0;
    }
  }

  /** Hand off to the boss cut, the intro card, or play. Doors are already open. */
  private beginRun(): void {
    if (!this.level) return;
    this.arrival = null;
    if (this.sim) this.sim.doorOpen = 1;
    this.train.setDoorOpenValue(1);
    this.bossCut = null;
    if (this.level.boss?.length) {
      const full = !progressOf(this.save).seenBosses.includes(this.level.id);
      this.bossCut = { t: 0, start: performance.now(), dur: full ? BOSS_CUT_FULL : BOSS_CUT_SHORT, full, slammed: false };
      this.screen = 'boss';
    } else {
      this.screen = this.pendingIntro ? 'intro' : 'playing';
    }
    if (this.screen === 'playing') this.armFtuePlay();
    this.lastT = performance.now();
    this.acc = 0;
    this.hooks.onState();
  }

  /** Tap to skip (or natural end) of the boss cutscene → intro card or play. */
  skipBossCut(): void {
    if (this.screen !== 'boss' || !this.bossCut || !this.level) return;
    if (!progressOf(this.save).seenBosses.includes(this.level.id)) {
      progressOf(this.save).seenBosses.push(this.level.id);
      syncTopLevelProgress(this.save);
      this.persist();
    }
    this.bossCut = null;
    this.screen = this.pendingIntro ? 'intro' : 'playing';
    if (this.screen === 'playing') this.armFtuePlay();
    this.lastT = performance.now();
    this.audio.unlock();
    this.hooks.onState();
  }

  /** Where the cutscene camera looks: the boss (or the middle of the L100 gauntlet). */
  private bossFocus(sim: Sim): { x: number; z: number; k: number } | null {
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
    if (this.screen !== 'intro' || !this.pendingIntro) return;
    if (markSeen && !this.save.seenIntros.includes(this.pendingIntro)) {
      this.save.seenIntros.push(this.pendingIntro);
      this.persist();
    }
    this.activeTip = this.pendingIntro;
    this.pendingIntro = null;
    this.screen = 'playing';
    this.armFtuePlay();
    this.lastT = performance.now();
    this.audio.unlock();
    this.hooks.onState();
  }

  /** Re-show an intro card from the legend (does not start a level). */
  reviewIntro(kind: IntroKind): void {
    if (this.level) return; // only from menu/legend
    this.pendingIntro = kind;
    if (!this.save.seenIntros.includes(kind)) {
      this.save.seenIntros.push(kind);
      this.persist();
    }
    this.screen = 'intro';
    this.skillsReturn = 'legend';
    this.hooks.onState();
  }

  /** Close a legend-only intro review. */
  closeIntroReview(): void {
    if (this.screen !== 'intro' || this.level) return;
    this.pendingIntro = null;
    this.screen = 'legend';
    this.hooks.onState();
  }

  /** Mark FTUE complete once the player has dragged or time ran out. */
  completeFtue(): void {
    if (!this.save.ftueDone) {
      this.save.ftueDone = true;
      this.persist();
    }
    this.showFtueGhost = false;
    this.ftueGhostT = 0;
  }

  private releaseFtueHold(): void {
    this.ftueHoldTimer = false;
    this.ftuePlayGrace = 0;
    if (this.sim) this.sim.holdDoorTimer = false;
  }

  /** Re-bind FTUE hold when the run actually becomes interactive; ignore residual input briefly. */
  private armFtuePlay(): void {
    if (!this.ftueHoldTimer) return;
    this.showFtueGhost = true;
    this.ftueGhostT = Math.max(this.ftueGhostT, 6);
    this.ftuePlayGrace = 0.35;
    if (this.sim) this.sim.holdDoorTimer = true;
    this.input.reset();
  }

  /** One-shot: first lean or bounce on any king explains the temper bar. */
  private noteBossWear(): void {
    if (this.save.bossWearSeen) return;
    this.save.bossWearSeen = true;
    if (!this.trial) this.persist();
    // Keep the sticky Breeze button if she still has not cast.
    if (this.teachSticky && this.teachTip === 'cast') {
      this.hooks.onToast?.(t().tipBossWear);
      return;
    }
    this.teachTip = 'boss';
    this.teachTipT = 6.5;
    this.teachSticky = false;
    this.hooks.onState();
  }

  /** Light L1–L5 shove / first Mage Breeze / first Gear L gloves chip. */
  private armEarlyTeach(): void {
    if (this.teachTip || this.showFtueGhost) return;
    const who = this.trial?.character ?? this.save.character;
    const id = this.level?.id ?? 0;
    if (who === 'hero' && id >= 1 && id <= 5 && progressOf(this.save).highestCleared < 5) {
      this.teachTip = 'shove';
      this.teachTipT = 6;
    } else if (who === 'mage' && !this.trial) {
      const saved = activeTreeState(this.save);
      if (!(saved.known && saved.known.length)) {
        this.teachTip = 'cast';
        this.teachTipT = 6;
        this.teachSticky = true;
      }
    } else if (
      who === 'tech' && !this.trial
      && this.runMods.techGloves === true
      && progressOf(this.save).highestCleared === 0
    ) {
      this.teachTip = 'gear';
      this.teachTipT = 6;
    }
  }

  /** Pause a running level (no-op otherwise). `auto` = backgrounded / blurred. */
  pause(auto = false): void {
    if (this.screen === 'intro') return;
    if (this.screen !== 'playing') return;
    this.screen = 'paused';
    this.autoPaused = auto;
    this.input.reset();
    this.shoveBtn = false;
    this.audio.stopVoice();
    this.hooks.onState();
  }

  resume(): void {
    if (this.screen !== 'paused') return;
    this.screen = 'playing';
    this.autoPaused = false;
    this.lastT = performance.now();
    this.audio.unlock();
    this.hooks.onState();
  }

  togglePause(): void {
    if (this.screen === 'playing') this.pause();
    else if (this.screen === 'paused') this.resume();
  }

  /** Menu sub-screens (level select, passenger legend). Only from outside a run. */
  openScreen(screen: 'levels' | 'legend' | 'menu' | 'characters'): void {
    if (this.level) return this.goMenu();
    this.screen = screen;
    this.hooks.onState();
  }

  /** True while a full-screen menu backdrop hides the 3D view. */
  get backdrop(): boolean {
    return BACKDROP_SCREENS.includes(this.screen) || (this.screen === 'skills' && !this.skillsOverRun);
  }

  /** Explicitly abandon the run (if any) and return to the main menu. */
  goMenu(): void {
    this.trial = null;
    this.screen = 'menu';
    this.skillsReturn = 'menu';
    this.autoPaused = false;
    this.pendingIntro = null;
    this.activeTip = null;
    this.showFtueGhost = false;
    this.ftueHoldTimer = false;
    this.ftuePlayGrace = 0;
    this.teachTip = null;
    this.teachTipT = 0;
    this.teachSticky = false;
    this.level = null;
    this.arrival = null;
    this.input.reset();
    this.train.setWarning(0);
    this.audio.stopVoice();
    this.audio.stopAmbience();
    this.makeAmbient();
    this.hooks.onState();
  }

  /**
   * Open the skill tree as an overlay. From a run it pauses first and remembers
   * where to go back to; the run itself is untouched.
   */
  openSkills(): void {
    if (this.screen === 'skills') return;
    if (this.screen === 'playing') this.pause();
    this.skillsReturn = this.screen;
    this.screen = 'skills';
    this.hooks.onState();
  }

  /** True while the skill tree is open on top of a (paused or finished) run. */
  get skillsOverRun(): boolean {
    return this.screen === 'skills' && this.skillsReturn !== 'menu' && !!this.level;
  }

  /** Close the skill tree and return to wherever it was opened from. */
  closeSkills(): void {
    if (this.screen !== 'skills') return;
    // v0.7: back to the level select / legend when opened from there (pre-level respec).
    this.screen = this.level || BACKDROP_SCREENS.includes(this.skillsReturn) ? this.skillsReturn : 'menu';
    this.skillsReturn = 'menu';
    this.persist();
    this.hooks.onState();
  }

  /** v0.7: switch active skill loadout (配點1/2/3). Applies from the next run (runSkills is a copy). */
  setLoadout(idx: number): void {
    if (this.save.character === 'mage') {
      if (!Number.isInteger(idx) || idx < 0 || idx >= 3 || idx === this.save.mage.active) return;
      this.save.mage.active = idx;
      const earned = earnedFromProgress(progressOf(this.save, 'mage'));
      const slot = this.save.mage.loadouts[idx];
      slot.points = Math.max(0, earned - spentOf(slot));
      this.save.mage.loadouts[idx] = slot;
    } else {
      switchLoadout(this.save, idx);
    }
    this.persist();
    this.hooks.onState();
  }

  /** v0.7: free instant respec of the active loadout (refunds everything incl. ultimates). */
  resetSkills(): void {
    if (this.save.character === 'mage') {
      const earned = earnedFromProgress(progressOf(this.save, 'mage'));
      const empty = { str: 0, spd: 0, sta: 0, ultStr: false, ultSpd: false, ultSta: false, points: earned, known: [] as string[] };
      this.save.mage.loadouts[this.save.mage.active] = { ...empty };
      this.save.mage.spellBars[this.save.mage.active] = [];
    } else {
      resetActiveLoadout(this.save);
    }
    this.persist();
    this.hooks.onState();
  }

  /** iOS trial car. Preset kit, no coins or clears. */
  startTrial(id: CharacterId): void {
    if (!IS_STORE_BUILD || entitlements().canPlay(id) || id === 'hero') return;
    this.trial = { character: id };
    this.startLevel(id === 'tech' || id === 'mage' ? 6 : 6);
  }

  techBuy(id: string): boolean {
    if (this.save.character !== 'tech' || !isItemId(id)) return false;
    const ok = buyItem(this.save, id);
    if (ok) this.persist();
    this.hooks.onState();
    return ok;
  }

  techSell(id: string): boolean {
    if (this.save.character !== 'tech' || !isItemId(id)) return false;
    const ok = sellItem(this.save, id);
    if (ok) this.persist();
    this.hooks.onState();
    return ok;
  }

  techExpand(): boolean {
    if (this.save.character !== 'tech') return false;
    const ok = expandGrid(this.save);
    if (ok) this.persist();
    this.hooks.onState();
    return ok;
  }

  techPlace(p: Placement): boolean {
    if (this.save.character !== 'tech') return false;
    const chk = placeInto(this.save.tech, p);
    if (chk.ok) this.persist();
    this.hooks.onState();
    return chk.ok;
  }

  techRemove(index: number): void {
    if (this.save.character !== 'tech') return;
    removeAt(this.save.tech, index);
    this.persist();
    this.hooks.onState();
  }

  techRotate(index: number): boolean {
    if (this.save.character !== 'tech') return false;
    const ok = rotateAt(this.save.tech, index);
    if (ok) this.persist();
    this.hooks.onState();
    return ok;
  }

  techSetTier(index: number, tier: Tier): boolean {
    if (this.save.character !== 'tech') return false;
    const ok = retierAt(this.save.tech, index, tier);
    if (ok) this.persist();
    this.hooks.onState();
    return ok;
  }

  techAutoPack(): void {
    if (this.save.character !== 'tech') return;
    packActive(this.save.tech);
    this.persist();
    this.hooks.onState();
  }

  techRecommend(levelId: number): void {
    if (this.save.character !== 'tech') return;
    applyRecommend(this.save, levelId);
    this.persist();
    this.hooks.onState();
  }

  techUseSet(index: number): void {
    if (this.save.character !== 'tech') return;
    if (index < 0 || index > 2) return;
    this.save.tech.activeSet = index;
    this.persist();
    this.hooks.onState();
  }

  /** v0.7 / v0.8.1 / clear-UX: one-time SP / coin / stars migration notices. */
  consumeRespecNotice(): boolean {
    if (this.save.tech?.coinNotice) {
      this.save.tech.coinNotice = false;
      this.persist();
      this.hooks.onToast?.(t().coinNotice);
      return true;
    }
    if (this.save.progressSplitNotice) {
      this.save.progressSplitNotice = false;
      this.persist();
      this.hooks.onToast?.(t().progressSplitNotice);
      return true;
    }
    if (this.save.starsSpNotice) {
      this.save.starsSpNotice = false;
      this.persist();
      this.hooks.onToast?.(t().starsSpMigrated);
      return true;
    }
    if (!this.save.respecNotice) return false;
    this.save.respecNotice = false;
    this.persist();
    this.hooks.onToast?.(t().respecNotice);
    return true;
  }

  /** Set or clear display name; marks rename sheet as seen. */
  setDisplayName(name: string | null): void {
    const trimmed = (name ?? '').trim().slice(0, 16);
    this.save.displayName = trimmed;
    this.save.renameSeen = true;
    this.persist();
    this.hooks.onState();
  }

  /** Skip rename sheet (keeps empty name → placeholder on boards). */
  skipRename(): void {
    this.save.renameSeen = true;
    this.persist();
    this.hooks.onState();
  }

  /** Drop ice cube shells on agents caught in a frost burst. */
  private paintFreezeShells(x: number, z: number, radius: number): void {
    if (!this.sim) return;
    const fx = this.effects;
    let n = 0;
    for (const a of this.sim.crowd.agents) {
      if (n >= 8) break;
      const d = Math.hypot(a.body.x - x, a.body.z - z);
      if (d > radius) continue;
      fx.freezeShell(a.body.x, a.body.z, a.boss ? 1.6 : a.isKid ? 0.7 : 1, 1.5);
      n++;
    }
  }

  /** Icy body tint so pure ice / mixes read on people (uses chill window). */
  private paintIceTint(x: number, z: number, radius: number): void {
    if (!this.sim) return;
    const until = this.sim.time + 1.35;
    for (const a of this.sim.crowd.agents) {
      const d = Math.hypot(a.body.x - x, a.body.z - z);
      if (d > radius) continue;
      a.chillUntil = Math.max(a.chillUntil, until);
    }
  }

  /** Downward squash kick on agents (gravity / freezing-sink / funnel). */
  private paintSquash(x: number, z: number, radius: number, amount = 0.8): void {
    if (!this.sim) return;
    for (const a of this.sim.crowd.agents) {
      const d = Math.hypot(a.body.x - x, a.body.z - z);
      if (d > radius) continue;
      a.bumpAcc = Math.max(a.bumpAcc, amount);
    }
  }

  /** Wind shove pose: offset + velocity along the cone so the lane reads mid-cast. */
  private paintWindShove(x: number, z: number, dx: number, dz: number, range: number, width: number): void {
    if (!this.sim) return;
    const len = Math.hypot(dx, dz) || 1;
    const ndx = dx / len;
    const ndz = dz / len;
    const yaw = Math.atan2(ndx, ndz);
    for (const a of this.sim.crowd.agents) {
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
    for (const v of this.crowd.passengers) {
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
  private paintSinkPillars(x: number, z: number, radius: number): void {
    if (!this.sim) return;
    let n = 0;
    for (const a of this.sim.crowd.agents) {
      if (n >= 8) break;
      const d = Math.hypot(a.body.x - x, a.body.z - z);
      if (d > radius) continue;
      this.effects.sinkPillar(a.body.x, a.body.z, a.boss ? 1.5 : a.isKid ? 0.75 : 1.1, 0.85);
      n++;
    }
  }

  /** Drain sim.events into VFX immediately (UI casts happen between frames). */
  private flushSimEvents(): void {
    if (!this.sim) return;
    for (const e of this.sim.events) this.handleEvent(e);
    this.sim.events.length = 0;
  }

  tryUltimate(kind: UltKind): void {
    const who = this.trial?.character ?? this.save.character;
    const s = this.runSkills;
    // Gear L's core is the button. It does not look at the hero's ult flags.
    const heroOk = (kind === 'str' && s.ultStr) || (kind === 'spd' && s.ultSpd) || (kind === 'sta' && s.ultSta);
    const ok = who === 'tech' ? techUltReady(this.runMods.techCore, kind) : heroOk;
    if (!ok || this.screen !== 'playing' || !this.sim || this.sim.ambient) return;
    if (this.sim.tryUltimate(kind)) {
      this.flushSimEvents();
      this.audio.ultimate();
      this.hooks.onState();
    }
  }

  tryLeap(): void {
    if (this.screen !== 'playing' || !this.sim || this.sim.ambient) return;
    if (this.sim.tryLeap()) {
      this.audio.dash();
      this.hooks.onState();
    }
  }

  trySecondWind(): void {
    if (this.screen !== 'playing' || !this.sim || this.sim.ambient) return;
    if (this.sim.trySecondWind()) {
      const b = this.sim.player.body;
      // Stamina bloom — green, not the gold Iron Stance ring.
      this.effects.puff(b.x, 0.9, b.z, 16, 0x81c784, 2.0, 1.3, 0.55, 1.4, -1.5);
      this.effects.puff(b.x, 0.5, b.z, 10, 0xc8e6c9, 1.2, 1.0, 0.4, 0.6, -0.8, false);
      this.effects.shockwave(b.x, b.z, 1.6, 0x66bb6a, 0.45);
      this.audio.skillPoint();
      this.hooks.onState();
    }
  }

  /** v0.8 mage spell bar. */
  tryAbility(id: string): void {
    if (this.screen !== 'playing' || !this.sim || this.sim.ambient) return;
    if (this.sim.tryAbility(id)) {
      if (id === 'w1' && this.teachTip === 'cast') {
        this.teachTip = null;
        this.teachTipT = 0;
        this.teachSticky = false;
      }
      this.flushSimEvents();
      this.audio.ultimate();
      this.hooks.onState();
    } else if (this.sim.player.manaDeniedT > 0) {
      this.hooks.onToast?.(t().manaEmpty ?? '魔力唔夠！');
    }
  }

  private onWin(): void {
    if (!this.level) return;
    this.train.setDoorsOpen(true);
    this.train.setWarning(0);
    this.audio.win();
    haptic([20, 40, 20, 40, 80], 0);
    this.train.addTrauma(0.2);
    const id = this.level.id;
    const timeLeft = this.sim?.timeLeft ?? 0;
    const timer = this.level.timer;
    const elapsed = clearElapsed(timer, timeLeft);
    const stars = starsForClear(this.level, elapsed);
    if (this.trial) {
      this.trial = null;
      this.lastClear = { count: 0, awarded: false, elapsed, stars };
      this.audio.stopAmbience();
      this.screen = 'win';
      this.hooks.onState();
      return;
    }
    const techRun = this.save.character === 'tech';
    const coinsBefore = techRun ? coinBalance(this.save) : 0;
    const { count, first } = recordClear(this.save, id);
    const meta = recordClearMeta(this.save, id, elapsed, stars);
    if (techRun) {
      noteTechResult(this.save, id, true, timeLeft, timer, first, this.sim?.player.consumables);
    }
    const coins = techRun ? Math.max(0, coinBalance(this.save) - coinsBefore) : 0;
    // Hero/mage: +1 SP each time best-star total crosses another multiple of 15.
    let gained = 0;
    if (!techRun && meta.spDelta > 0) {
      const sumAfter = sumStarsOfProgress(progressOf(this.save));
      const sumBefore = Math.max(0, sumAfter - meta.spDelta);
      gained = Math.floor(sumAfter / STARS_PER_SKILL_POINT) - Math.floor(sumBefore / STARS_PER_SKILL_POINT);
    }
    const awarded = gained > 0;
    if (awarded) {
      if (this.save.character === 'mage') {
        for (const lo of this.save.mage.loadouts) lo.points += gained;
      } else if (this.save.character === 'hero') {
        this.save.skills.points += gained;
        for (const lo of this.save.loadouts) lo.points += gained;
      }
      this.audio.skillPoint();
    }
    {
      const key = String(id);
      const list = this.save.clearedWith[key] ?? [];
      const ch = this.save.character;
      if (!list.includes(ch)) this.save.clearedWith[key] = [...list, ch];
    }
    const boardName = this.save.displayName.trim() || t().renamePlaceholder;
    submitLocalClear(this.save.character, id, { name: boardName, time: elapsed, stars });
    const rank = localRank(this.save.character, id, boardName);
    // Fire-and-forget Game Center (iOS). Failures stay silent.
    void submitOnlineClear(this.save.character, id, stars, elapsed);
    if (id === 1) this.completeFtue();
    this.lastClear = {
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
    this.audio.stopAmbience();
    this.persist();
    this.screen = 'win';
    this.hooks.onState();
    // First clear of L20/30/40… may show a non-personalized interstitial (store builds only).
    void import('../native/ads')
      .then(({ maybeShowInterstitialAfterClear }) => maybeShowInterstitialAfterClear(id, first))
      .catch(() => undefined);
  }

  private onLose(): void {
    if (this.trial && this.level) {
      this.trial = null;
      this.train.setDoorsOpen(false);
      this.train.setWarning(0);
      this.audio.doorClose();
      this.audio.lose();
      this.audio.stopAmbience();
      haptic([80, 50, 120], 0);
      this.screen = 'lose';
      this.hooks.onState();
      return;
    }
    if (this.save.character === 'tech' && this.level && this.sim) {
      noteTechResult(this.save, this.level.id, false, this.sim.timeLeft, this.level.timer, false);
      this.persist();
    }
    this.train.setDoorsOpen(false);
    this.train.setWarning(0);
    this.audio.doorClose();
    this.audio.lose();
    this.audio.stopAmbience();
    haptic([80, 50, 120], 0);
    this.screen = 'lose';
    this.hooks.onState();
  }

  // ------------------------------------------------------------------- juice

  private handleEvent(e: SimEvent): void {
    const fx = this.effects;
    const cam = this.train;
    const sim = this.sim!;
    switch (e.t) {
      case 'bump': {
        const p = Math.min(1, e.power / 3);
        if (e.player) {
          fx.puff(e.x, 0.75, e.z, 2 + Math.round(p * 4), 0xffffff, 1 + p * 1.6, 0.7 + p * 0.6, 0.35);
          cam.addTrauma(0.04 + p * 0.12);
          this.audio.thud(e.power);
          if (p > 0.45) haptic(8 + Math.round(p * 16));
          // P7: packed vestibule soft-block tips (not doorClosed).
          if (this.level?.packedCorridor && e.x < -0.6 && sim.time - this.crowdToastAt >= 2.5) {
            this.crowdToastAt = sim.time;
            if (!this.crowdTeachShown) {
              this.crowdTeachShown = true;
              this.hooks.onToast?.(t().crowdTeach);
            } else {
              this.hooks.onToast?.(t().crowdBlocked);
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
        this.audio.shove(e.power);
        haptic(hit ? 15 + Math.round(25 * e.power) : 8, 0);
        if (hit && e.power > 0.8) this.hitStop = Math.max(this.hitStop, 0.045);
        break;
      }
      case 'shoveHit':
        fx.puff(e.x, 0.85, e.z, 4, 0xffffff, 2, 1, 0.35);
        break;
      case 'angryWindup': {
        this.audio.angryWindup();
        const a = sim.crowd.agents.find((ag) => ag.id === e.agentId);
        if (a) fx.puff(a.body.x, 1.45, a.body.z, 4, 0xff5252, 0.4, 0.9, 0.45, 1.2, 0);
        break;
      }
      case 'bossBounce':
        this.noteBossWear();
        cam.addTrauma(0.3);
        cam.kickCamera(e.dx, e.dz, 1.6);
        this.hitStop = Math.max(this.hitStop, 0.04);
        fx.puff(e.x, 0.7, e.z, 8, 0xffc928, 2, 1, 0.4);
        this.player.punch(2.5);
        this.audio.thud(0.8);
        haptic(25, 0);
        break;
      case 'bossTouch':
        this.noteBossWear();
        break;
      case 'bossYield':
        fx.puff(e.x, 1.2, e.z, 16, 0x9ccc65, 2.2, 1.2, 0.55);
        this.audio.milestone(0.75);
        this.hooks.onToast?.(t().bossYield);
        haptic([20, 30, 20], 0);
        break;
      case 'angryHit':
        cam.addTrauma(0.55);
        cam.kickCamera(e.dx, e.dz, 2.6);
        this.hitStop = Math.max(this.hitStop, 0.07);
        this.vg.r = Math.max(this.vg.r, 0.8);
        fx.puff(e.x, 0.9, e.z, 12, 0xff5252, 2.6, 1.2, 0.45);
        this.player.punch(4);
        this.audio.angryHit();
        haptic([35, 30, 60], 0);
        break;
      case 'ult':
        if ((this.trial?.character ?? this.save.character) === 'mage') break;
        if (e.kind === 'str') {
          fx.shockwave(e.x, e.z, TUNING.ult.str.radius, 0xffb74d, 0.55);
          fx.shockwave(e.x, e.z, TUNING.ult.str.radius * 0.6, 0xffffff, 0.3);
          fx.puff(e.x, 0.3, e.z, 28, 0xff8a80, 5, 1.4, 0.6, 0.6);
          cam.addTrauma(0.85);
          cam.punchFov(6);
          this.hitStop = Math.max(this.hitStop, 0.09);
          this.vg.f = Math.max(this.vg.f, 0.7);
          this.audio.shockwave();
          haptic([60, 30, 90], 0);
        } else if (e.kind === 'spd') {
          fx.spray(e.x, e.z, -e.dx, -e.dz, 14, 0x80deea, 3);
          cam.punchFov(9);
          cam.kickCamera(e.dx, e.dz, 2.2);
          this.audio.dash();
          haptic(30, 0);
        } else {
          // STA Iron Stance
          fx.shockwave(e.x, e.z, 2.8, 0xffd400, 0.7);
          fx.puff(e.x, 0.4, e.z, 16, 0xffe082, 2.2, 1.0, 0.5);
          this.vg.b = 0.85;
          this.audio.sense();
          haptic([20, 30, 40], 0);
        }
        break;
      case 'milestone': {
        const b = sim.player.body;
        fx.puff(b.x, 0.2, b.z, 8, 0x69f0ae, 1.6, 0.9, 0.5, 1.5);
        this.audio.milestone(e.pct);
        this.milestoneAt = this.clock;
        haptic(12);
        break;
      }
      case 'winded': {
        const b = sim.player.body;
        fx.puff(b.x, 1.4, b.z, 7, 0x81d4fa, 0.8, 0.8, 0.6, 1.8, -3);
        this.audio.winded();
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
          this.paintWindShove(e.x, e.z, dx, dz, e.r ?? 2.6, e.w ?? 0.9);
          cam.addTrauma(0.05);
          cam.kickCamera(dx, dz, 0.45);
          this.audio.dash();
        } else if (line === 'wg') {
          // Wind+grav: funnel pull into a thin hard lane.
          fx.funnelGust(e.x, e.z, dx, dz, e.r ?? 2.6, e.w ?? 0.9);
          this.paintSquash(e.x, e.z, e.r ?? 2.6, 0.55);
          cam.addTrauma(0.07);
          cam.kickCamera(dx, dz, 0.7);
          this.audio.dash();
        } else if (line === 'iw') {
          // Cool Breeze: persistent geometric ice array + people leave the zone.
          fx.coldPool(e.x, e.z, e.r ?? 2.2, true);
          fx.iceArray(e.x, e.z, e.r ?? 2.2, 2.6);
          this.paintIceTint(e.x, e.z, e.r ?? 2.2);
          cam.addTrauma(0.05);
          this.audio.sense();
        } else if (line === 'ig') {
          // Ice+grav: freezing sink — frost + amber pillars on frozen targets.
          fx.freezingSink(e.x, e.z, e.r ?? 2.2);
          this.paintFreezeShells(e.x, e.z, e.r ?? 2.2);
          this.paintSinkPillars(e.x, e.z, e.r ?? 2.2);
          this.paintSquash(e.x, e.z, e.r ?? 2.2, 1.1);
          this.paintIceTint(e.x, e.z, e.r ?? 2.2);
          cam.addTrauma(0.04);
          this.audio.sense();
        } else if (line === 'i') {
          // Pure ice: frost crystals on floor + icy body tint / freeze shell.
          fx.coldPool(e.x, e.z, e.r ?? 2.2, false);
          this.paintFreezeShells(e.x, e.z, e.r ?? 2.2);
          this.paintIceTint(e.x, e.z, e.r ?? 2.2);
          if (e.hold) this.paintFreezeShells(e.x, e.z, e.r ?? 2.2);
          cam.addTrauma(0.03);
          this.audio.sense();
        } else if (line === 'g' || e.el === 'grav') {
          // Gravity: her own weight — downward squash / sink / pull on her.
          fx.weightOn(e.x, e.z);
          this.player.punch(2.2);
          cam.addTrauma(0.04);
          this.audio.sense();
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
        if (this.sim) {
          for (const pt of e.pts) {
            for (const a of this.sim.crowd.agents) {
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

  private updateVignette(dt: number): void {
    const v = this.vg;
    const sim = this.sim;
    let green = 0;
    let warnPulse = 0;
    if (sim && !sim.ambient && (this.screen === 'playing' || this.screen === 'paused')) {
      const b = sim.player.body;
      green = sim.crowd.auraSlowAt(b.x, b.z) * (1 - sim.player.mods.auraResist) * 1.3;
      const W = TUNING.door.warnTime;
      if (sim.timeLeft < W && !sim.result) {
        const u = 1 - sim.timeLeft / W;
        warnPulse = (0.25 + 0.45 * u) * (0.5 + 0.5 * Math.sin(this.clock * (4 + u * 14)));
      }
    }
    v.g += (Math.min(1, green) - v.g) * Math.min(1, dt * 5);
    v.r = Math.max(warnPulse, v.r - dt * 2.2);
    v.b = Math.max(sim?.player.isIronStance(sim.time) && !sim.ambient ? 0.45 : 0, v.b - dt * 1.5);
    v.f = Math.max(0, v.f - dt * 3);
    const st = this.vignette.style;
    const ap = this.vgApplied;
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

  /**
   * Screen stick → sim input. intentX is screen-right, intentZ is screen-up.
   * The sim applies world (x, −z), so pass world X and negated world Z.
   * Basis is the camera from the previous frame (follow runs after this sample).
   */
  private stickInput(d: { intentX: number; intentZ: number; magnitude: number }): PlayerInput {
    const { fx, fz, rx, rz } = this.train.groundAxes();
    const wx = d.intentX * rx + d.intentZ * fx;
    const wz = d.intentX * rz + d.intentZ * fz;
    const who = this.trial?.character ?? this.save.character;
    const gloves = who === 'tech' && this.runMods.techGloves === true;
    return { x: wx, z: -wz, mag: d.magnitude, shoveHeld: (who === 'hero' || gloves) && (this.shoveBtn || this.input.shoveKey) };
  }

  // -------------------------------------------------------------------- loop

  private loop(now: number): void {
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

  private updatePlayFrame(sim: Sim, dt: number): void {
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
        // Clear wipe replaces the old 0.55s door celebration. Keep doors open; no leaf slam.
        if (!this.clearWiping) {
          this.clearWiping = true;
          this.resultDelay = 99;
          this.train.setDoorsOpen(true);
          this.train.setWarning(0);
          void playClearWipe({
            // Mount on #app so the win-screen rerender of #ui-root cannot unmount the wipe.
            parent: document.getElementById('app'),
            onCovered: () => {
              // Swap to the result UI while the panels are closed, then reveal it as they open.
              if (this.sim?.result === 'win' && this.screen === 'playing') this.onWin();
            },
          }).then(() => {
            this.clearWiping = false;
            this.resultDelay = 0;
            if (this.sim?.result === 'win' && this.screen === 'playing') this.onWin();
          });
        }
      } else {
        if (this.resultDelay < 0) {
          this.resultDelay = 0.35;
          this.audio.doorClose();
          this.train.addTrauma(0.5);
        }
        this.resultDelay -= dt;
        if (this.resultDelay <= 0) this.onLose();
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

    // SPD afterimages.
    if (p.isDashing(now)) {
      this.ghostT -= dt;
      if (this.ghostT <= 0) {
        this.ghostT = 0.035;
        this.effects.ghost(b.x, b.z, Math.atan2(p.faceX, p.faceZ));
      }
      this.train.setFovExtra(6);
    } else {
      this.train.setFovExtra(0);
    }
    // STR charge dust trail.
    if (p.isCharging(now) && Math.random() < dt * 25) {
      this.effects.puff(b.x, 0.1, b.z, 1, 0xff8a80, 0.8, 0.9, 0.4, 0.4);
    }
    // WIS path highlight.
    this.effects.setPath([], this.clock);
    // Stench clouds (Low quality stand-in for the wavy lines + flies) and angry steam.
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
