import type { PassengerKind } from '../../PassengerTypes';
import type { LevelDef } from '../../levels';
import type { Rng } from '../rng';

export function pickKind(mix: LevelDef['mix'], rng: Rng): PassengerKind {
  const entries = Object.entries(mix) as [PassengerKind, number][];
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [k, w] of entries) {
    r -= w;
    if (r <= 0) return k;
  }
  return 'normal';
}

export function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}
