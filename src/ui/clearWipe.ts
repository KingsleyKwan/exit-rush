import { publicUrl } from '../game/publicUrl';

export type ClearWipeOpts = {
  /** Mount under this node (defaults to #ui-root or body). */
  parent?: HTMLElement | null;
  /** Skip long panel motion when true. */
  reducedMotion?: boolean;
};

const CLOSE_MS = 310;
const ICON_MS = 250;
const HOLD_MS = 150;
const OPEN_MS = 310;

function prefersReduced(): boolean {
  try {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Full-screen clear wipe: L/R black panels close → exit icon pop → open → resolve.
 * Tap/click skips to open+ready. No text. Total ≤ ~1.1s (or short path for reduced motion).
 */
export function playClearWipe(opts: ClearWipeOpts = {}): Promise<void> {
  const parent = opts.parent ?? document.getElementById('ui-root') ?? document.body;
  const reduced = opts.reducedMotion ?? prefersReduced();

  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = 'clear-wipe';
    root.setAttribute('role', 'presentation');
    root.setAttribute('aria-hidden', 'true');
    root.innerHTML = `
      <div class="clear-wipe-panel left"></div>
      <div class="clear-wipe-panel right"></div>
      <img class="clear-wipe-icon" src="${publicUrl('icons/exit-clear.png')}" alt="" width="128" height="128" draggable="false" />
    `;
    parent.appendChild(root);

    const left = root.querySelector('.clear-wipe-panel.left') as HTMLElement;
    const right = root.querySelector('.clear-wipe-panel.right') as HTMLElement;
    const icon = root.querySelector('.clear-wipe-icon') as HTMLElement;

    let done = false;
    let skip = false;
    const timers: number[] = [];

    const finish = () => {
      if (done) return;
      done = true;
      for (const id of timers) window.clearTimeout(id);
      root.removeEventListener('pointerdown', onSkip);
      root.classList.add('done');
      // Allow one frame for open settle, then remove.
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
      // Snap to open + ready.
      root.classList.remove('closing', 'impact', 'holding');
      root.classList.add('opening', 'skipped');
      left.style.transition = 'transform 120ms ease-out';
      right.style.transition = 'transform 120ms ease-out';
      icon.style.transition = 'opacity 100ms ease-out, transform 100ms ease-out';
      left.style.transform = 'translateX(-100%)';
      right.style.transform = 'translateX(100%)';
      icon.style.opacity = '0';
      icon.style.transform = 'translate(-50%, -50%) scale(0.85)';
      timers.push(window.setTimeout(finish, 130));
    };

    root.addEventListener('pointerdown', onSkip, { passive: false });

    // Initial closed-offscreen state
    left.style.transform = 'translateX(-100%)';
    right.style.transform = 'translateX(100%)';
    icon.style.opacity = '0';
    icon.style.transform = 'translate(-50%, -50%) scale(0.6)';

    // Force layout before animating.
    void root.offsetWidth;

    if (reduced) {
      root.classList.add('reduced');
      left.style.transform = 'translateX(0)';
      right.style.transform = 'translateX(0)';
      icon.style.transition = 'opacity 180ms ease-out, transform 220ms cubic-bezier(0.2, 1.4, 0.3, 1)';
      icon.style.opacity = '1';
      icon.style.transform = 'translate(-50%, -50%) scale(1)';
      timers.push(
        window.setTimeout(() => {
          icon.style.opacity = '0';
          left.style.transition = 'transform 160ms ease-out';
          right.style.transition = 'transform 160ms ease-out';
          left.style.transform = 'translateX(-100%)';
          right.style.transform = 'translateX(100%)';
          timers.push(window.setTimeout(finish, 170));
        }, 280),
      );
      return;
    }

    // Close
    root.classList.add('closing');
    left.style.transition = `transform ${CLOSE_MS}ms cubic-bezier(0.55, 0.05, 0.9, 0.45)`;
    right.style.transition = `transform ${CLOSE_MS}ms cubic-bezier(0.55, 0.05, 0.9, 0.45)`;
    left.style.transform = 'translateX(0)';
    right.style.transform = 'translateX(0)';

    timers.push(
      window.setTimeout(() => {
        if (skip || done) return;
        // Impact + icon
        root.classList.remove('closing');
        root.classList.add('impact');
        icon.style.transition = `opacity ${ICON_MS * 0.45}ms ease-out, transform ${ICON_MS}ms cubic-bezier(0.2, 1.55, 0.3, 1)`;
        icon.style.opacity = '1';
        icon.style.transform = 'translate(-50%, -50%) scale(1.08)';
        timers.push(
          window.setTimeout(() => {
            if (skip || done) return;
            icon.style.transition = 'transform 90ms ease-out';
            icon.style.transform = 'translate(-50%, -50%) scale(1)';
            root.classList.remove('impact');
            root.classList.add('holding');
            timers.push(
              window.setTimeout(() => {
                if (skip || done) return;
                // Open
                root.classList.remove('holding');
                root.classList.add('opening');
                left.style.transition = `transform ${OPEN_MS}ms cubic-bezier(0.15, 0.85, 0.35, 1)`;
                right.style.transition = `transform ${OPEN_MS}ms cubic-bezier(0.15, 0.85, 0.35, 1)`;
                icon.style.transition = `opacity ${OPEN_MS * 0.7}ms ease-out, transform ${OPEN_MS}ms ease-out`;
                left.style.transform = 'translateX(-100%)';
                right.style.transform = 'translateX(100%)';
                icon.style.opacity = '0';
                icon.style.transform = 'translate(-50%, -50%) scale(0.9)';
                timers.push(window.setTimeout(finish, OPEN_MS + 20));
              }, HOLD_MS),
            );
          }, ICON_MS * 0.55),
        );
      }, CLOSE_MS),
    );
  });
}
