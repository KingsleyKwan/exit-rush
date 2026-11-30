/**
 * Apple Game Center online ranking (iOS). Web / missing plugin = no-op.
 * Leaderboard IDs must exist in App Store Connect (see docs/GAME_CENTER.md).
 */
import { Capacitor } from '@capacitor/core';
import type { CharacterIdSave } from '../game/storage';

export type GcCharacter = CharacterIdSave;

/** ASC leaderboard id: com.kingsleykwan.exitrush.lb.{hero|mage|tech}.l{N} */
export function leaderboardId(character: GcCharacter, levelId: number): string {
  const id = Math.max(1, Math.floor(levelId));
  return `com.kingsleykwan.exitrush.lb.${character}.l${id}`;
}

/**
 * Encode stars + clear time for a "low score wins" Game Center board.
 * 3★ always ranks above 2★/1★; within the same star tier, lower time wins.
 * Example: 3★ 12.480s → 12480; 2★ 10.000s → 10010000.
 */
export function encodeGcScore(stars: number, timeSec: number): number {
  const s = Math.min(3, Math.max(1, Math.floor(stars)));
  const ms = Math.max(0, Math.round(timeSec * 1000));
  return (3 - s) * 10_000_000 + ms;
}

export function decodeGcScore(score: number): { stars: number; timeSec: number } {
  const n = Math.max(0, Math.floor(score));
  const tier = Math.floor(n / 10_000_000);
  const ms = n % 10_000_000;
  return { stars: Math.min(3, Math.max(1, 3 - tier)), timeSec: ms / 1000 };
}

type PlayGamesApi = {
  initialize: () => Promise<void>;
  signIn: (opts?: { silent?: boolean }) => Promise<{ signedIn: boolean }>;
  isSignedIn: () => Promise<{ signedIn: boolean }>;
  submitScore: (opts: { leaderboardId: string; score: number }) => Promise<void>;
  showLeaderboard: (opts: { leaderboardId: string }) => Promise<void>;
  showAllLeaderboards: () => Promise<void>;
};

let ready: Promise<boolean> | null = null;

function iosNative(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
  } catch {
    return false;
  }
}

async function api(): Promise<PlayGamesApi | null> {
  if (!iosNative()) return null;
  try {
    const mod = await import('@idleflowgames/capacitor-play-games');
    return (mod as { PlayGames: PlayGamesApi }).PlayGames;
  } catch {
    return null;
  }
}

/** Silent init + sign-in. Safe to call often. Never rejects (Web has no Game Center). */
export async function ensureGameCenter(): Promise<boolean> {
  try {
    if (!ready) {
      ready = (async () => {
        const pg = await api();
        if (!pg) return false;
        try {
          await pg.initialize();
          const { signedIn } = await pg.signIn({ silent: true });
          return signedIn;
        } catch {
          return false;
        }
      })();
    }
    return await ready;
  } catch {
    ready = Promise.resolve(false);
    return false;
  }
}

/** Interactive sign-in (call from a button tap). */
export async function signInGameCenter(): Promise<boolean> {
  const pg = await api();
  if (!pg) return false;
  try {
    await pg.initialize();
    const { signedIn } = await pg.signIn({ silent: false });
    ready = Promise.resolve(signedIn);
    return signedIn;
  } catch {
    ready = Promise.resolve(false);
    return false;
  }
}

/** Submit a clear to the stage×character online board. No-op off iOS. */
export async function submitOnlineClear(
  character: GcCharacter,
  levelId: number,
  stars: number,
  timeSec: number,
): Promise<boolean> {
  const pg = await api();
  if (!pg) return false;
  try {
    const ok = await ensureGameCenter();
    if (!ok) {
      const interactive = await signInGameCenter();
      if (!interactive) return false;
    }
    await pg.submitScore({
      leaderboardId: leaderboardId(character, levelId),
      score: encodeGcScore(stars, timeSec),
    });
    return true;
  } catch {
    return false;
  }
}

/** Open native Game Center UI for one stage×character board. */
export async function showOnlineLeaderboard(character: GcCharacter, levelId: number): Promise<boolean> {
  const pg = await api();
  if (!pg) return false;
  try {
    let ok = await ensureGameCenter();
    if (!ok) ok = await signInGameCenter();
    if (!ok) return false;
    await pg.showLeaderboard({ leaderboardId: leaderboardId(character, levelId) });
    return true;
  } catch {
    return false;
  }
}

export async function showAllOnlineLeaderboards(): Promise<boolean> {
  const pg = await api();
  if (!pg) return false;
  try {
    let ok = await ensureGameCenter();
    if (!ok) ok = await signInGameCenter();
    if (!ok) return false;
    await pg.showAllLeaderboards();
    return true;
  } catch {
    return false;
  }
}

export function gameCenterAvailable(): boolean {
  return iosNative();
}
