import { IS_STORE_BUILD } from './platform';
import type { CharacterId } from './charactersDef';

export type EntitlementId = 'mage' | 'tech' | 'noAds';

export interface EntitlementCache {
  mage: boolean;
  tech: boolean;
  noAds: boolean;
}

export interface StoreProduct {
  id: string;
  localizedPriceString: string;
  title: string;
}

export type BuyResult = 'ok' | 'cancelled' | 'pending' | 'error' | 'unavailable';

export interface Entitlements {
  owns(e: EntitlementId): boolean;
  /** Character is playable (web unlocks all; iOS needs entitlement or free hero). */
  canPlay(id: CharacterId): boolean;
  /** Interstitials are off after any character purchase or the no-ads product. */
  interstitialsOff(): boolean;
  products(): Promise<StoreProduct[]>;
  buy(productId: string): Promise<BuyResult>;
  /** Restored purchases, or null when the store isn't configured. */
  restore(): Promise<EntitlementCache | null>;
  /** Pull StoreKit / RevenueCat and update the cache. No-op on web. */
  refresh(): Promise<void>;
  /** True when Buy / Restore / Try UI should show. */
  showStoreUi: boolean;
  /**
   * False while the first StoreKit read is still in flight.
   * Locked characters stay on a non-interactive state until this flips,
   * so a buy button cannot sit on a spinner waiting for a plugin that
   * never resolves. Cached owners stay playable the whole time.
   */
  readonly settled: boolean;
}

/** Product ids. The pack is its own non-consumable (Apple has no IAP bundle type). */
export const PRODUCT_IDS = [
  'exitrush.char.mage',
  'exitrush.char.tech',
  'exitrush.pack.chars',
  'exitrush.noads',
] as const;

/**
 * What a set of owned product ids grants.
 * Any character purchase also removes interstitials. The pack grants both characters.
 */
export function grantsForProductIds(productIds: readonly string[]): EntitlementCache {
  const ids = new Set(productIds);
  const mage = ids.has('exitrush.char.mage') || ids.has('exitrush.pack.chars');
  const tech = ids.has('exitrush.char.tech') || ids.has('exitrush.pack.chars');
  const noAds = ids.has('exitrush.noads') || mage || tech;
  return { mage, tech, noAds };
}

/**
 * Union of non-consumable grants. Idempotent:
 * merge(merge(a, b), b) === merge(a, b). Never touches stars or coins.
 * A verified grant stays verified when the next answer is empty
 * (offline / Airplane Mode, or StoreKit not ready yet).
 */
export function mergeEntitlementCache(prev: EntitlementCache, incoming: EntitlementCache): EntitlementCache {
  const mage = prev.mage || incoming.mage;
  const tech = prev.tech || incoming.tech;
  return {
    mage,
    tech,
    noAds: prev.noAds || incoming.noAds || mage || tech,
  };
}

const SETTLED_MS = 8000;

let settled = !IS_STORE_BUILD;
let resolveSettled: () => void = () => {};
const settledPromise: Promise<void> = settled
  ? Promise.resolve()
  : new Promise((resolve) => {
      resolveSettled = resolve;
    });
let settleTimer: number | null = null;
let onSettled: (() => void) | null = null;

/** Game repaints when the first StoreKit read finishes (checking → buy / owned). */
export function setEntitlementsSettledListener(fn: (() => void) | null): void {
  onSettled = fn;
}

/** Ads and locked-character UI wait on this. It always resolves (success, failure, or deadline). */
export function whenEntitlementsSettled(): Promise<void> {
  armEntitlementDeadline();
  return settledPromise;
}

export function entitlementsAreSettled(): boolean {
  return settled;
}

function armEntitlementDeadline(): void {
  if (settled || settleTimer != null) return;
  if (typeof window === 'undefined') {
    markEntitlementsSettled();
    return;
  }
  settleTimer = window.setTimeout(() => markEntitlementsSettled(), SETTLED_MS);
}

export function markEntitlementsSettled(): void {
  if (settled) return;
  settled = true;
  if (settleTimer != null && typeof window !== 'undefined') window.clearTimeout(settleTimer);
  settleTimer = null;
  resolveSettled();
  onSettled?.();
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    p.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

function deviceOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** Web / Pages demo: everything unlocked, no IAP UI, no ads. */
const webDemoEntitlements: Entitlements = {
  showStoreUi: false,
  get settled() {
    return true;
  },
  owns() {
    return true;
  },
  canPlay() {
    return true;
  },
  interstitialsOff() {
    return true;
  },
  async products() {
    return [];
  },
  async buy() {
    return 'unavailable';
  },
  async restore() {
    return null;
  },
  async refresh() {},
};

type Persist = (cache: EntitlementCache) => void;
let persistCache: Persist | null = null;

/** Game registers this so a purchase updates the save. */
export function setEntitlementPersister(fn: Persist | null): void {
  persistCache = fn;
}

/**
 * iOS / native. Starts from the on-device cache (offline). StoreKit is source of truth
 * once RevenueCat is configured. No prices are hard-coded.
 */
function makeStoreEntitlements(cache?: Partial<EntitlementCache>): Entitlements {
  const owned: EntitlementCache = {
    mage: !!cache?.mage,
    tech: !!cache?.tech,
    noAds: !!cache?.noAds || !!cache?.mage || !!cache?.tech,
  };
  const snapshot = (): EntitlementCache => ({ mage: owned.mage, tech: owned.tech, noAds: owned.noAds });
  // Bumped by Restore so an in-flight cold-start read cannot put a grant back
  // after an explicit result, or drop one the restore just merged.
  let storeEpoch = 0;
  /**
   * `allowRevoke` is only for an explicit Restore that actually reached StoreKit
   * while the device was online. Cold-start refresh and offline / Airplane Mode
   * only add grants, so a verified non-consumable stays cached.
   * The persister writes the cache fields alone — stars and coins are not in this object.
   */
  const apply = (next: EntitlementCache, allowRevoke: boolean, gen: number) => {
    if (gen !== storeEpoch) return;
    const prev = snapshot();
    const merged = allowRevoke && !deviceOffline()
      ? { mage: next.mage, tech: next.tech, noAds: next.noAds || next.mage || next.tech }
      : mergeEntitlementCache(prev, next);
    const normalized: EntitlementCache = {
      mage: merged.mage,
      tech: merged.tech,
      noAds: merged.noAds || merged.mage || merged.tech,
    };
    if (prev.mage === normalized.mage && prev.tech === normalized.tech && prev.noAds === normalized.noAds) return;
    owned.mage = normalized.mage;
    owned.tech = normalized.tech;
    owned.noAds = normalized.noAds;
    persistCache?.(snapshot());
  };
  return {
    showStoreUi: true,
    get settled() {
      return entitlementsAreSettled();
    },
    owns(e) {
      return owned[e];
    },
    canPlay(id) {
      if (id === 'hero') return true;
      if (id === 'mage') return owned.mage;
      if (id === 'tech') return owned.tech;
      return false;
    },
    interstitialsOff() {
      return owned.noAds || owned.mage || owned.tech;
    },
    async products() {
      try {
        const { loadListings } = await import('../native/purchases');
        return await loadListings();
      } catch {
        return PRODUCT_IDS.map((id) => ({ id, localizedPriceString: '', title: '' }));
      }
    },
    async buy(productId) {
      try {
        const { buyProduct } = await import('../native/purchases');
        const bought = await buyProduct(productId);
        if (bought.cache) apply(bought.cache, false, storeEpoch);
        return bought.result;
      } catch {
        return 'error';
      }
    },
    async restore() {
      try {
        const { restorePurchases } = await import('../native/purchases');
        const pending = restorePurchases();
        const cache = await withTimeout(pending, 20000, null);
        // Only a real StoreKit answer invalidates the in-flight cold-start read.
        let bumped = false;
        const accept = (next: EntitlementCache | null): boolean => {
          if (!next) return false;
          if (!bumped) {
            bumped = true;
            storeEpoch += 1;
          }
          apply(next, true, storeEpoch);
          return true;
        };
        void pending.then((late) => {
          accept(late);
        }).catch(() => undefined);
        if (!accept(cache)) return null;
        return snapshot();
      } catch {
        return null;
      } finally {
        markEntitlementsSettled();
      }
    },
    async refresh() {
      armEntitlementDeadline();
      try {
        const { loadCustomerCache, watchCustomerInfo } = await import('../native/purchases');
        const gen = storeEpoch;
        const pending = loadCustomerCache();
        const cache = await withTimeout(pending, 7000, null);
        if (cache) apply(cache, false, gen);
        void pending.then((late) => {
          if (late) apply(late, false, gen);
        }).catch(() => undefined);
        void watchCustomerInfo((next) => apply(next, false, storeEpoch)).catch(() => undefined);
      } catch {
        /* keep the offline cache */
      } finally {
        markEntitlementsSettled();
      }
    },
  };
}

let _ents: Entitlements | null = null;

/** Call once after save load so iOS can honour entitlementCache offline. */
export function initEntitlements(cache?: Partial<EntitlementCache>): Entitlements {
  _ents = IS_STORE_BUILD ? makeStoreEntitlements(cache) : webDemoEntitlements;
  return _ents;
}

export function entitlements(): Entitlements {
  if (!_ents) _ents = initEntitlements();
  return _ents;
}
