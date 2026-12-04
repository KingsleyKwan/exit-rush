import { publicUrl } from '../game/publicUrl';

export type DoorTransitionOpts = {
  /** Mount under this node (defaults to #app, so a #ui-root rerender cannot unmount it). */
  parent?: HTMLElement | null;
  /** Still slides, just faster. Never snaps to a static full-black frame. */
  reducedMotion?: boolean;
  /** Fired once the two black train screen doors have sealed shut (swap UI/scene behind them). */
  onCovered?: () => void;
  /** Minimum hold duration (ms) while doors are shut. Defaults to 1000ms (1s). */
  holdMs?: number;
  /** Optional loading promise; doors stay shut until both holdMs and waitFor settle. */
  waitFor?: Promise<unknown>;
  /** Optional audio hooks fired when doors start closing / opening. */
  onCloseSound?: () => void;
  onOpenSound?: () => void;
  /** Optional headline + subtitle displayed in the center while closed. */
  title?: string;
  subtitle?: string;
  /** Show the green exit-clear emblem in the center (win transition). */
  showExitIcon?: boolean;
  /** Visual accent variant. */
  variant?: 'default' | 'win' | 'lose' | 'fast';
};

export type ClearWipeOpts = DoorTransitionOpts;

const NORMAL = { close: 380, open: 420 };
const FAST = { close: 260, open: 280 };
const REDUCED = { close: 180, open: 200 };

let busy = false;

export function isDoorTransitioning(): boolean {
  return busy;
}

function prefersReduced(): boolean {
  try {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function wait(ms: number, timers: number[]): Promise<void> {
  return new Promise((resolve) => {
    timers.push(window.setTimeout(resolve, Math.max(0, ms)));
  });
}

function doubleRaf(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Full-screen black train platform screen door (黑色車廂幕門) transition:
 * 1. Left & right matte-black train doors slide shut and seal in the center.
 * 2. `onCovered()` runs behind the closed doors to swap UI / load the next screen.
 * 3. Holds ~1s (or until `waitFor` resolves), then slides back open to reveal the UI behind the doors.
 *
 * Driven by CSS keyframes (reliable in WKWebView on iOS).
 */
export function playDoorTransition(opts: DoorTransitionOpts = {}): Promise<void> {
  if (busy) {
    try {
      opts.onCovered?.();
    } catch {
      /* ignore */
    }
    return Promise.resolve();
  }
  busy = true;

  const parent = opts.parent ?? document.getElementById('app') ?? document.body;
  const reduced = opts.reducedMotion ?? prefersReduced();
  const variant = opts.variant ?? (opts.showExitIcon ? 'win' : 'default');
  const T = reduced ? REDUCED : variant === 'fast' ? FAST : NORMAL;
  const holdMs = reduced
    ? Math.min(opts.holdMs ?? 350, 350)
    : opts.holdMs ?? (variant === 'fast' ? 320 : 1000);

  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = `clear-wipe door-psd v-${variant}${reduced ? ' reduced' : ''}`;
    root.setAttribute('role', 'presentation');
    root.setAttribute('aria-hidden', 'true');
    root.style.setProperty('--wipe-close-ms', `${T.close}ms`);
    root.style.setProperty('--wipe-open-ms', `${T.open}ms`);
    root.style.setProperty('--wipe-hold-ms', `${holdMs}ms`);

    const showIcon = opts.showExitIcon ?? (!opts.title && variant === 'win');
    const centerHtml = showIcon
      ? `<div class="door-wipe-center">
           <img class="clear-wipe-icon" src="${publicUrl('icons/exit-clear.png')}" alt="" width="112" height="112" draggable="false" />
           ${opts.title ? `<b class="door-wipe-title">${escapeHtml(opts.title)}</b>` : ''}
           ${opts.subtitle ? `<span class="door-wipe-sub">${escapeHtml(opts.subtitle)}</span>` : ''}
           <span class="door-wipe-loader" aria-hidden="true"><i></i></span>
         </div>`
      : `<div class="door-wipe-center">
           ${opts.title ? `<b class="door-wipe-title">${escapeHtml(opts.title)}</b>` : '<span class="door-wipe-emblem">HCR</span>'}
           ${opts.subtitle ? `<span class="door-wipe-sub">${escapeHtml(opts.subtitle)}</span>` : ''}
           <span class="door-wipe-loader" aria-hidden="true"><i></i></span>
         </div>`;

    root.innerHTML = `
      <div class="door-wipe-header">
        <span class="door-led left"></span>
        <span class="door-header-line">香城鐵路 · HCR</span>
        <span class="door-led right"></span>
      </div>
      <div class="clear-wipe-panel left">
        <div class="door-glass"><span class="door-warn-tag">請勿靠近車門</span></div>
        <div class="door-rubber"></div>
        <div class="door-kick"></div>
      </div>
      <div class="clear-wipe-panel right">
        <div class="door-glass"><span class="door-warn-tag">STAND BACK</span></div>
        <div class="door-rubber"></div>
        <div class="door-kick"></div>
      </div>
      <div class="door-seam-flash"></div>
      ${centerHtml}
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
        busy = false;
        resolve();
      }, 30);
    };

    const openDoors = async () => {
      if (done) return;
      root.classList.remove('holding', 'impact');
      root.classList.add('opening');
      try {
        opts.onOpenSound?.();
      } catch {
        /* ignore */
      }
      requestAnimationFrame(() => root.classList.remove('covered'));
      await wait(T.open + 30, timers);
      finish();
    };

    const onSkip = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      // Only allow tap-skip once covered so UI underneath has already swapped cleanly.
      if (!covered || skip || done) return;
      skip = true;
      void openDoors();
    };

    root.addEventListener('pointerdown', onSkip, { passive: false });

    void (async () => {
      await doubleRaf();
      if (done) return;
      try {
        opts.onCloseSound?.();
      } catch {
        /* ignore */
      }
      root.classList.add('closing');
      await wait(T.close, timers);
      if (done) return;
      // Pin panels shut before removing close animation so there is zero frame flash.
      root.classList.add('covered', 'impact', 'holding');
      root.classList.remove('closing');
      notifyCovered();

      const minHold = wait(holdMs, timers);
      if (opts.waitFor) {
        await Promise.all([minHold, opts.waitFor.catch(() => undefined)]);
      } else {
        await minHold;
      }
      if (skip || done) return;
      await openDoors();
    })();
  });
}

/** Backward-compatible alias for clear-level door transition. */
export function playClearWipe(opts: ClearWipeOpts = {}): Promise<void> {
  return playDoorTransition({
    showExitIcon: true,
    variant: 'win',
    holdMs: 1000,
    ...opts,
  });
}
