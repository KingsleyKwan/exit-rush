import { SAVE_KEY, holdDurableSaves, releaseDurableSaves, seedMemorySave } from '../game/storage';

function nativeRuntime(): boolean {
  try {
    const cap = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    return !!cap?.isNativePlatform?.();
  } catch {
    return false;
  }
}

/**
 * True only after Preferences answered (value or confirmed empty).
 * A failed read must not mirror a default blob over the on-device save.
 */
let prefsReadable = false;
let hydratePromise: Promise<void> | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * `undefined` = could not read (leave Preferences alone).
 * `null` = confirmed empty. A string is the stored JSON.
 */
async function readPrefs(): Promise<string | null | undefined> {
  const { Preferences } = await import('@capacitor/preferences');
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const got = await Preferences.get({ key: SAVE_KEY });
      return got?.value ?? null;
    } catch {
      await sleep(40 * (attempt + 1));
    }
  }
  return undefined;
}

function installNativeBlob(value: string): void {
  try {
    localStorage.setItem(SAVE_KEY, value);
    seedMemorySave(value, false);
  } catch {
    try {
      localStorage.removeItem(SAVE_KEY);
    } catch {
      /* storage blocked — memory copy is the one loadSave will read */
    }
    seedMemorySave(value, true);
  }
}

async function hydrate(): Promise<void> {
  if (!nativeRuntime()) return;
  // Closed before the first await so a default write during the plugin
  // round-trip cannot reach localStorage or Preferences.
  holdDurableSaves();
  try {
    const value = await readPrefs();
    if (value === undefined) return;
    prefsReadable = true;
    if (value) {
      installNativeBlob(value);
      return;
    }
    let local: string | null = null;
    try {
      local = localStorage.getItem(SAVE_KEY);
    } catch {
      local = null;
    }
    if (!local) return;
    try {
      const { Preferences } = await import('@capacitor/preferences');
      await Preferences.set({ key: SAVE_KEY, value: local });
    } catch {
      /* local copy remains; next launch retries the migration */
    }
  } catch {
    /* leave both stores alone */
  } finally {
    releaseDurableSaves();
  }
}

/**
 * Preferences is the source of truth on iOS. Web resolves immediately.
 * The blob is still the `exit-rush-v1` JSON. Wisdom / old spell ids are
 * migrated when `loadSave` runs `migrateLegacySkillSlot` — same function the
 * Web build uses. This copy does not merge two blobs, so stats cannot add.
 */
export function hydrateNativeSave(): Promise<void> {
  if (!hydratePromise) hydratePromise = hydrate();
  return hydratePromise;
}

/** Fire-and-forget mirror. localStorage remains the synchronous copy the game reads. */
export function mirrorSaveToNative(json: string): void {
  if (!nativeRuntime() || !prefsReadable) return;
  void import('@capacitor/preferences')
    .then(({ Preferences }) => Preferences.set({ key: SAVE_KEY, value: json }))
    .catch(() => undefined);
}
