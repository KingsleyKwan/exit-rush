import { publicUrl } from '../game/publicUrl';

export type ClearWipeOpts = {
  /** Mount under this node (defaults to #app, so a ui-root rerender cannot unmount it). */
  parent?: HTMLElement | null;
  /** Still slides, just faster. Never snaps to a static full-black + logo frame. */
  reducedMotion?: boolean;
  /** Fired once the two panels have met in the middle (safe to swap UI underneath). */
  onCovered?: () => void;
};

const NORMAL = { close: 480, iconIn: 280, hold: 200, iconOut: 180, open: 450 };
const REDUCED = { close: 220, iconIn: 160, hold: 80, iconOut: 100, open: 220 };

function prefersReduced(): boolean {
  try {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function wait(ms: number, timers: number[]): Promise<void> {
  return new Promise((resolve) => {
    timers.push(window.setTimeout(resolve, ms));
  });
}

function doubleRaf(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

/**
 * Loading wipe after a clear: full-height black panels slide in from the far
 * left and far right, the exit logo pops when they meet, the logo pops off,
 * then the panels slide back to their sides.
 *
 * Driven by CSS keyframes (WKWebView often skips JS-set CSS transitions).
 */
export function playClearWipe(opts: ClearWipeOpts = {}): Promise<void> {
  const parent = opts.parent ?? document.getElementById('app') ?? document.body;
  const reduced = opts.reducedMotion ?? prefersReduced();
  const T = reduced ? REDUCED : NORMAL;

  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = 'clear-wipe' + (reduced ? ' reduced' : '');
    root.setAttribute('role', 'presentation');
    root.setAttribute('aria-hidden', 'true');
    root.style.setProperty('--wipe-close-ms', `${T.close}ms`);
    root.style.setProperty('--wipe-open-ms', `${T.open}ms`);
    root.style.setProperty('--wipe-icon-in-ms', `${T.iconIn}ms`);
    root.style.setProperty('--wipe-icon-out-ms', `${T.iconOut}ms`);
    root.innerHTML = `
      <div class="clear-wipe-panel left"></div>
      <div class="clear-wipe-panel right"></div>
      <img class="clear-wipe-icon" src="${publicUrl('icons/exit-clear.png')}" alt="" width="128" height="128" draggable="false" />
    `;
    parent.appendChild(root);

    let done = false;
    let skip = false;
    let covered = false;
    const timers: number[] = [];

    const notifyCovered = () => {
      if (covered) return;
      covered = true;
      try {
        opts.onCovered?.();
      } catch {
        /* ignore overlay callback errors */
      }
    };

    const finish = () => {
      if (done) return;
      done = true;
      notifyCovered();
      for (const id of timers) window.clearTimeout(id);
      root.removeEventListener('pointerdown', onSkip);
      window.setTimeout(() => {
        root.remove();
        resolve();
      }, 40);
    };

    const onSkip = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (skip || done) return;
      skip = true;
      notifyCovered();
      root.classList.add('covered', 'opening', 'skipped');
      root.classList.remove('closing', 'impact', 'holding', 'icon-out');
      // Opening keyframes start from closed; drop the pin on the next frame.
      requestAnimationFrame(() => root.classList.remove('covered'));
      timers.push(window.setTimeout(finish, T.open + 20));
    };

    root.addEventListener('pointerdown', onSkip, { passive: false });

    void (async () => {
      await doubleRaf();
      if (skip || done) return;
      root.classList.add('closing');
      await wait(T.close, timers);
      if (skip || done) return;
      // Pin panels closed before removing the close animation, so they cannot flash open.
      root.classList.add('covered', 'impact');
      root.classList.remove('closing');
      notifyCovered();
      await wait(T.iconIn, timers);
      if (skip || done) return;
      root.classList.remove('impact');
      root.classList.add('holding');
      await wait(T.hold, timers);
      if (skip || done) return;
      root.classList.remove('holding');
      root.classList.add('icon-out');
      await wait(T.iconOut, timers);
      if (skip || done) return;
      root.classList.add('opening');
      root.classList.remove('icon-out', 'covered');
      await wait(T.open + 20, timers);
      if (skip || done) return;
      finish();
    })();
  });
}
