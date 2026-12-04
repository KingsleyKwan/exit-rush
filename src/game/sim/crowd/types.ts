import type { Body } from '../Physics';
import type { PassengerKind } from '../../PassengerTypes';
import type { BossKind } from '../../bosses';
import type { Emit } from '../events';

export type AgentMode = 'rider' | 'boarder';

export interface Agent {
  id: number;
  kind: PassengerKind;
  body: Body;
  mode: AgentMode;
  /** Standing spot riders spring back to. */
  homeX: number;
  homeZ: number;
  /** Boarders: final spot inside the car. */
  goalX: number;
  goalZ: number;
  /** Boarders: Z they aim for when funnelling through a side doorway. */
  doorX: number;
  displacedT: number;
  stuckT: number;
  age: number;
  partner: Agent | null;
  clusterId: number;
  isKid: boolean;
  /** Holds the original spot (door glass, bench, short-path hazard). Home does not drift. */
  posted: boolean;
  /** Sitting on a bench. Collision is the knees in the aisle in front of the cushion. */
  seated: boolean;
  /** Yaw to keep while sitting or leaning (null = free to turn). */
  seatYaw: number | null;
  caseBody: Body | null;
  phase: number;
  zig: number;
  dartT: number;
  shoveCd: number;
  /** Angry wind-up time remaining (s); < 0 = idle. */
  windup: number;
  /** Visual bump accumulator (view consumes and zeroes it). */
  bumpAcc: number;
  /** Visual scale of the figure. */
  scale: number;
  /** Couples: hand-hold link released until this sim time (STR Split). */
  splitUntil: number;
  /** Brats: no zigzag / darting until this sim time (STA Second Wind). */
  dazedUntil: number;
  // ---- v0.8 mage status (defaults 0 = inactive)
  /** Ice chill: drive ×0, anchor ×1.5. */
  chillUntil: number;
  /** Ice freeze: rigid statue. */
  freezeUntil: number;
  /** Radius before freeze-shrink (0 = unset). */
  baseR: number;
  /** Brief no-collision window after freeze lands. */
  freezeGhostUntil: number;
  /** Fire cleanse: stench aura off. */
  auraOffUntil: number;
  /** Volt dropped call: loudmouth noise off. */
  callOffUntil: number;
  /** Chill Out: angry wind-up suppressed until. */
  chillWindupUntil: number;
  /** Weather: feels cold. Does not freeze, and does not plant a walking squatter. */
  coldUntil: number;
  /** Weather: heavy feet. Slows darting. Not a statue. */
  heavyUntil: number;
  /** Weather: walks slower until this time. Still walks. */
  slowUntil: number;
  /** Drive scale while slowed. 1 means no extra slow. */
  slowMul: number;
  /** Weather: would rather stand somewhere else until this time. Does not rewrite a planted home. */
  fleeUntil: number;
  fleeX: number;
  fleeZ: number;
  /** Gear L decoy: brat steers here until this time. */
  lureUntil: number;
  lureX: number;
  lureZ: number;
  /** Gear L tablet: family stops (no collision) until this time. */
  huddleUntil: number;
  /** v0.7 boss state (shared by both halves of the couple boss); null for ordinary passengers. */
  boss: BossState | null;
  /** Original standing spot (bosses step aside from it while yielding, then return). */
  originX: number;
  originZ: number;
  /** Squatter is down. Walking squatters are false; the king is always true. */
  planted: boolean;
  /** Seconds spent slow or at the stroll target, toward planting. */
  plantArm: number;
  /** Next standing spot a walking squatter heads for. */
  strollX: number;
  strollZ: number;
  /** 黎生 (Mr. Lai): sim time until initial door-rush charge ends (<0 = waiting at door). */
  rusherChargeUntil: number;
  /** Cooldown between rusher head-on player bumps. */
  rusherHitCd: number;
}

/** v0.7: a boss is worn down, not defeated — see TUNING.boss. */
export interface BossState {
  kind: BossKind;
  /** 1 = immovable … 0 = yields. */
  stub: number;
  yieldUntil: number;
  /** Visual / mechanic size multiplier (TUNING.boss.scale, smaller at L100). */
  size: number;
  /** Mechanic cooldown (kids, dashes). */
  cd: number;
  /** Player-hit cooldown (bounce, bump). */
  hitCd: number;
  lastPushT: number;
  /** Last time the player leaned on the royal couple's hand-hold. */
  linkT: number;
  /** Luggage / couple link rest length override. */
  rest: number;
  clusterId: number;
  /** First lean this life already told the view (temper-bar teach). */
  taught: boolean;
}

export interface CrowdCtx {
  time: number;
  /** Left door-wall X (platform side). */
  doorWallX: number;
  /** Open side-door bay Z centres. */
  openBays: readonly number[];
  /** Mid-car Z (compat / ambient). */
  doorZ: number;
  /** 0 closed … 1 open (lets 黎生 sprint in the moment doors crack open). */
  doorOpen?: number;
  pressure: number;
  boardingActive: boolean;
  /** 0–1: how strongly boarders are currently compressing the crowd. */
  pressureField: number;
  /** 0–1: STA Iron Stance makes the crowd hesitate slightly. */
  calm: number;
  player: Body;
  /** Player's current move direction (unit) and how hard they move (0–1). */
  playerDirX: number;
  playerDirZ: number;
  playerMoving: number;
  /** Rider sidestep strength for the player. */
  yieldK: number;
  angryImmune: boolean;
  /** 0–1 reduction of angry knockback (STR resist). */
  angryResist: number;
  /** v0.7: STR ult Iron Bull Charge active — rams through a boss's stubbornness. */
  playerCharging?: boolean;
  /** v0.7: STR 60 Stand Firm owned (boss shoves ignore other resist). */
  standFirm?: boolean;
  /** v0.7: player push-force multiplier (STR) — speeds up wearing a boss down. */
  pushForce?: number;
  /** SPD Thread: the couple hand-hold link does not block the player. */
  threadCouples?: boolean;
  /** When false, hurdle does not skip the giant boss suitcase. Hero default: allow. */
  passBossLuggage?: boolean;
  emit: Emit;
  /** `heavy` = a boss shove (longer stun unless Stand Firm). */
  onPlayerShoved: (dx: number, dz: number, power: number, heavy?: boolean) => void;
}

