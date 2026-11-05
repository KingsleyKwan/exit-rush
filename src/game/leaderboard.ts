import type { CharacterIdSave } from './storage';

export interface LbEntry {
  name: string;
  time: number;
  stars: number;
  at: number;
}

const KEY = 'exit-rush-lb-v1';

type BoardMap = Record<string, LbEntry[]>;

function boardKey(character: CharacterIdSave, levelId: number): string {
  return `${character}:${levelId}`;
}

function readAll(): BoardMap {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as BoardMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(map: BoardMap): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    /* quota / private mode */
  }
}

function sortEntries(list: LbEntry[]): LbEntry[] {
  // Match Game Center encode: stars first, then faster time.
  return [...list].sort((a, b) => {
    if (a.stars !== b.stars) return b.stars - a.stars;
    if (a.time !== b.time) return a.time - b.time;
    return a.at - b.at;
  });
}

/** Local device Top10 for one character × level. */
export function getLocalTop10(character: CharacterIdSave, levelId: number): LbEntry[] {
  const all = readAll();
  return sortEntries(all[boardKey(character, levelId)] ?? []).slice(0, 10);
}

/**
 * Submit a clear to the local board. Returns the new board (top 10).
 * Same player name keeps best time (replaces slower entry).
 */
export function submitLocalClear(
  character: CharacterIdSave,
  levelId: number,
  entry: Omit<LbEntry, 'at'> & { at?: number },
): LbEntry[] {
  const all = readAll();
  const k = boardKey(character, levelId);
  const list = [...(all[k] ?? [])];
  const name = entry.name.trim() || '香城乘客';
  const next: LbEntry = {
    name: name.slice(0, 16),
    time: Math.max(0, entry.time),
    stars: Math.min(3, Math.max(1, Math.floor(entry.stars))),
    at: entry.at ?? Date.now(),
  };
  // Replace existing same-name entry if this time is better (or equal with more stars).
  const idx = list.findIndex((e) => e.name === next.name);
  if (idx >= 0) {
    const prev = list[idx]!;
    const better =
      next.stars > prev.stars
      || (next.stars === prev.stars && next.time < prev.time);
    if (better) list[idx] = next;
  } else {
    list.push(next);
  }
  const top = sortEntries(list).slice(0, 10);
  all[k] = top;
  writeAll(all);
  return top;
}

/** Rank of a name on the board (1-based), or 0 if not in top 10. */
export function localRank(character: CharacterIdSave, levelId: number, name: string): number {
  const n = name.trim();
  const top = getLocalTop10(character, levelId);
  const i = top.findIndex((e) => e.name === n);
  return i >= 0 ? i + 1 : 0;
}
