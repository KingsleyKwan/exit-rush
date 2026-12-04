export type UltKind = 'str' | 'spd' | 'sta';

export type SpellElement = 'wind' | 'ice' | 'grav' | 'fire' | 'volt';

/** Gameplay events emitted by the sim; the view layer turns them into juice. */
export type SimEvent =
  | { t: 'bump'; x: number; z: number; power: number; player: boolean }
  | { t: 'shove'; x: number; z: number; dx: number; dz: number; power: number; hits: number }
  | { t: 'shoveHit'; x: number; z: number; power: number; agentId: number }
  | { t: 'angryWindup'; agentId: number }
  | { t: 'angryHit'; x: number; z: number; dx: number; dz: number; power: number }
  | { t: 'ult'; kind: UltKind; x: number; z: number; dx: number; dz: number }
  | { t: 'bossBounce'; x: number; z: number; dx: number; dz: number; power: number }
  | { t: 'bossTouch'; x: number; z: number }
  | { t: 'bossYield'; x: number; z: number; agentId: number }
  | { t: 'milestone'; pct: number }
  | { t: 'winded' }
  | { t: 'win' }
  | { t: 'lose' }
  // v0.8 mage
  | { t: 'cast'; ability: string; x: number; z: number; dx: number; dz: number; el: SpellElement; hold?: boolean; r?: number; w?: number }
  | { t: 'status'; agentId: number; kind: string; until: number }
  | { t: 'chain'; pts: { x: number; z: number }[] }
  | { t: 'gadget'; id: string; x: number; z: number }
  | { t: 'coins'; amount: number; kind: string }
  // v0.9 skill juice & HK rusher (黎生)
  | {
      t: 'skillFx';
      kind: 'chargedShove' | 'groundPound' | 'split' | 'hurdle' | 'leap' | 'secondWind' | 'rush';
      x: number;
      z: number;
      dx?: number;
      dz?: number;
      r?: number;
    }
  | { t: 'rusherBump'; x: number; z: number; dx: number; dz: number; power: number };

export type Emit = (e: SimEvent) => void;
