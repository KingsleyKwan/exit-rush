import type { LevelDef } from './levels';

/** Legacy constant kept for compatibility; live curve uses SP_THRESHOLDS + SP_LATE_STEP. */
export const STARS_PER_SKILL_POINT = 15;

/**
 * Front-loaded early skill point thresholds (total best stars needed for SP #1..#6),
 * followed by +1 SP every SP_LATE_STEP stars thereafter.
 * Players earn their 1st skill point right after L1 (3★) or L1+L2, instead of waiting 15★!
 */
export const SP_THRESHOLDS = [3, 6, 10, 15, 22, 30] as const;
export const SP_LATE_STEP = 12;

/** @deprecated Prefer earnedSpForStarSum / SP_THRESHOLDS. */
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

/** Total best stars required to reach the Nth skill point (1-based). */
export function starsNeededForSp(spCount: number): number {
  const n = Math.max(0, Math.floor(spCount));
  if (n <= 0) return 0;
  if (n <= SP_THRESHOLDS.length) return SP_THRESHOLDS[n - 1]!;
  const last = SP_THRESHOLDS[SP_THRESHOLDS.length - 1]!;
  return last + (n - SP_THRESHOLDS.length) * SP_LATE_STEP;
}

/** Skill points earned from a best-star total (front-loaded early ramp). */
export function earnedSpForStarSum(starSum: number): number {
  const cur = Math.max(0, Math.floor(starSum));
  let sp = 0;
  for (const need of SP_THRESHOLDS) {
    if (cur >= need) sp++;
    else return sp;
  }
  const last = SP_THRESHOLDS[SP_THRESHOLDS.length - 1]!;
  return sp + Math.floor((cur - last) / SP_LATE_STEP);
}

/** Skill points from best-star map. */
export function earnedFromStars(bestStars: Record<string, number> | null | undefined): number {
  return earnedSpForStarSum(sumBestStars(bestStars));
}

/**
 * Meter toward the next skill point.
 * `into` = stars earned inside the current bracket; `step` = bracket width; `remaining` = stars still needed.
 */
export function starSpMeter(starSum: number): { into: number; step: number; remaining: number; nextAt: number } {
  const cur = Math.max(0, Math.floor(starSum));
  const sp = earnedSpForStarSum(cur);
  const prevAt = starsNeededForSp(sp);
  const nextAt = starsNeededForSp(sp + 1);
  const step = Math.max(1, nextAt - prevAt);
  const into = Math.max(0, cur - prevAt);
  return { into, step, remaining: Math.max(1, nextAt - cur), nextAt };
}
