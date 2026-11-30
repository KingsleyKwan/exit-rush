/** Screens drawn over the full-bleed key art (the 3D view is hidden, so skip rendering it). */
export type GameScreen = 'menu' | 'levels' | 'legend' | 'characters' | 'boss' | 'intro' | 'arrival' | 'playing' | 'paused' | 'skills' | 'win' | 'lose';

/** v0.7 boss entrance cutscene lengths (s): first time / repeat visits. */
export const BOSS_CUT_FULL = 2.6;
export const BOSS_CUT_SHORT = 1.1;

export const BACKDROP_SCREENS: GameScreen[] = ['menu', 'levels', 'legend', 'characters'];
