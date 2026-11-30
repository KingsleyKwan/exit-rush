import { Game } from './game/Game';
import { primeAudioFromGesture } from './game/Audio';
import { renderUI } from './ui/renderUI';
import { loadGameFonts } from './game/fonts';
import { patchEntitlementCache, setSaveMirror } from './game/storage';
import { entitlements, setEntitlementPersister, setEntitlementsSettledListener } from './game/entitlements';
import { hydrateNativeSave, mirrorSaveToNative } from './native/saveBridge';
import { startNativeShell, syncKeepAwake } from './native/shell';
import { ensureGameCenter } from './native/gameCenter';

void loadGameFonts();

/** Browser zoom (double-tap, trackpad pinch, Ctrl/Cmd +/-) clips the fixed UI. */
function lockPageZoom(): void {
  const block = (e: Event) => e.preventDefault();
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(type, block, { passive: false });
  }
  window.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey) e.preventDefault();
    },
    { passive: false },
  );
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === '+' || e.key === '-' || e.key === '=' || e.key === '_' || e.key === '0') e.preventDefault();
  });
  let lastTap = 0;
  document.addEventListener(
    'touchend',
    (e) => {
      const now = Date.now();
      if (now - lastTap < 300) e.preventDefault();
      lastTap = now;
    },
    { passive: false },
  );
  document.addEventListener('dblclick', block);
  document.addEventListener('selectstart', (e) => e.preventDefault());
}

lockPageZoom();

// Arm audio before hydration. A tap during the native save read still counts
// as the user gesture iOS needs to resume AudioContext.
let unlockAudio: (() => void) | null = null;
let sawGesture = false;
const onFirstGesture = () => {
  sawGesture = true;
  primeAudioFromGesture();
  unlockAudio?.();
};
for (const type of ['pointerdown', 'touchstart', 'keydown'] as const) {
  window.addEventListener(type, onFirstGesture, { capture: true, passive: true });
}

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui-root') as HTMLElement;

let uiScheduled = false;

function showToast(msg: string): void {
  const app = document.getElementById('app') ?? document.body;
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = msg;
  app.appendChild(el);
  const ms = msg.length > 24 ? 5200 : 3200; // longer notices (e.g. respec) stay up a bit longer
  window.setTimeout(() => el.classList.add('gone'), ms);
  window.setTimeout(() => el.remove(), ms + 600);
}

async function boot(): Promise<void> {
  await hydrateNativeSave();
  setSaveMirror(mirrorSaveToNative);

  const game = new Game(canvas, {
    onState: () => {
      syncKeepAwake(game.screen);
      // Throttle HUD updates while playing to avoid thrashing DOM every frame
      if (game.screen === 'playing') {
        if (uiScheduled) return;
        uiScheduled = true;
        requestAnimationFrame(() => {
          uiScheduled = false;
          renderUI(uiRoot, game);
        });
        return;
      }
      renderUI(uiRoot, game);
    },
    onToast: showToast,
  });

  setEntitlementPersister((cache) => {
    // Cache fields only. Stars, coins, clears, and loadouts stay on `game.save`.
    patchEntitlementCache(game.save, cache);
    if (!entitlements().canPlay(game.save.character)) game.save.character = 'hero';
    game.persist();
    game.noteEntitlements();
  });
  setEntitlementsSettledListener(() => game.noteEntitlements());

  unlockAudio = () => game.audio.unlock();
  if (sawGesture) game.audio.unlock();

  renderUI(uiRoot, game);
  void startNativeShell(game);
  void entitlements().refresh().catch(() => undefined);
  void ensureGameCenter();

  // First launch stays on the start screen so a new player can see the other characters
  // before Play. The L1 ghost-hand still teaches the drag once they start.
  queueMicrotask(() => {
    window.setTimeout(() => game.consumeRespecNotice(), 600);
  });

  // Later gestures re-resume audio if the OS suspended it (calls, backgrounding).
  // The capture listener above already covers the first tap.
}

void boot();
