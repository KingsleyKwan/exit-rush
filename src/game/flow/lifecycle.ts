
import type { Game } from '../Game';
import { BACKDROP_SCREENS, BOSS_CUT_FULL, BOSS_CUT_SHORT } from './constants';

/** Page and OS lifecycle. Background pauses the run and stops the frame loop. Foreground kicks the loop again and resumes audio. The run stays paused until Resume. The two foreground paths are not the same: OS resume passes `true` into audio.resume and does not look at document.hidden. */
/** Tab hidden / app backgrounded / page unloading: pause the run and silence audio. */
export function onBackground(g: Game): void {
  g.pause(true);
  g.input.reset();
  g.shoveBtn = false;
  g.audio.suspend();
  g.stopLoop();
}

/**
 * Capacitor resume / appStateChange active.
 * Audio may come back; the run stays paused until Resume.
 * Do not wait on `document.hidden` — WKWebView often stays "visible"
 * across the native transition, or flips a beat later.
 */
export function noteOsForeground(g: Game): void {
  g.lastT = performance.now();
  g.acc = 0;
  g.probe.restart();
  g.kickLoop();
  g.audio.resume(true);
}

/** Back in view: resume audio, but the run stays paused until the player taps Resume. */
export function onForeground(g: Game): void {
  if (document.hidden) return;
  g.lastT = performance.now();
  g.acc = 0;
  g.probe.restart();
  g.kickLoop();
  g.audio.resume();
}

export function stopLoop(g: Game): void {
  if (g.raf) cancelAnimationFrame(g.raf);
  g.raf = 0;
}

export function kickLoop(g: Game): void {
  if (!g.alive || g.raf) return;
  g.lastT = performance.now();
  g.raf = requestAnimationFrame(g.loop);
}
