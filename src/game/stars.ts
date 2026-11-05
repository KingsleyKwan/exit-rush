import type { LevelDef } from './levels';

/** Best stars needed for one skill point (hero/mage). */
export const STARS_PER_SKILL_POINT = 15;

/** @deprecated Prefer STARS_PER_SKILL_POINT. */
export const SP_PER_STAR = 1;

/** Format elapsed seconds as ss.SSS (always show 3 fractional digits). */
export function formatClearTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const whole = Math.floor(s);
  const ms = Math.round((s - whole) * 1000);
  if (ms >= 1000) return `${whole + 1}.000`;
  return `${whole}.${String(ms).padStart(3, '0')}`;
}

/** Elapsed clear time from level timer and remaining timeLeft. */
export function clearElapsed(timer: number, timeLeft: number): number {
  return Math.max(0, timer - Math.max(0, timeLeft));
}

/**
 * Resolve 2★ / 3★ ceilings for a level.
 * Explicit LevelDef.star2/star3 win; otherwise provisional fractions of timer.
 */
export function starCeilings(level: LevelDef): { star2: number; star3: number } {
  const t = Math.max(0.1, level.timer);
  const star3 = typeof level.star3 === 'number' && Number.isFinite(level.star3)
    ? level.star3
    : +(t * 0.5).toFixed(3);
  const star2 = typeof level.star2 === 'number' && Number.isFinite(level.star2)
    ? level.star2
    : +(t * 0.7).toFixed(3);
  if (star3 >= star2) return { star3: +(star2 * 0.8).toFixed(3), star2 };
  return { star2, star3 };
}

/**
 * Stars for a successful clear within the level timer.
 * 1★ = cleared in time; 2★/3★ = elapsed ≤ ceiling.
 */
export function starsForClear(level: LevelDef, elapsed: number): 1 | 2 | 3 {
  const { star2, star3 } = starCeilings(level);
  if (elapsed <= star3) return 3;
  if (elapsed <= star2) return 2;
  return 1;
}

/** Sum of clamped best stars across levels. */
export function sumBestStars(bestStars: Record<string, number> | null | undefined): number {
  if (!bestStars) return 0;
  let sum = 0;
  for (const v of Object.values(bestStars)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) sum += Math.min(3, Math.floor(v));
  }
  return sum;
}

/** Skill points from best-star total: floor(sum / STARS_PER_SKILL_POINT). */
export function earnedFromStars(bestStars: Record<string, number> | null | undefined): number {
  return Math.floor(sumBestStars(bestStars) / STARS_PER_SKILL_POINT);
}

/**
 * Meter toward the next skill point.
 * `into` = stars in the current 0..14 bucket; `remaining` = stars still needed (1..15).
 */
export function starSpMeter(starSum: number): { into: number; step: number; remaining: number } {
  const step = STARS_PER_SKILL_POINT;
  const cur = Math.max(0, Math.floor(starSum));
  const into = cur % step;
  return { into, step, remaining: into === 0 ? step : step - into };
}
