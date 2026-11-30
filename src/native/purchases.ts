/**
 * RevenueCat adapter. The public SDK key comes from VITE_REVENUECAT_IOS_KEY.
 * Missing key → purchases stay unavailable (fail closed). Never hard-code a price.
 */
import type { CustomerInfo, PurchasesStoreProduct } from '@revenuecat/purchases-capacitor';
import { grantsForProductIds, PRODUCT_IDS, type EntitlementCache } from '../game/entitlements';

export interface StoreListing {
  id: string;
  localizedPriceString: string;
  title: string;
}

let configured = false;
let configuring: Promise<boolean> | null = null;
let watching = false;
const products = new Map<string, PurchasesStoreProduct>();

function apiKey(): string {
  const key = import.meta.env.VITE_REVENUECAT_IOS_KEY?.trim() ?? '';
  return key;
}

/** Web and non-iOS shells never call the plugin (its web stub rejects). */
function nativeIos(): boolean {
  try {
    const cap = (window as Window & {
      Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
    }).Capacitor;
    return !!cap?.isNativePlatform?.() && cap.getPlatform?.() === 'ios';
  } catch {
    return false;
  }
}

export function purchasesConfigured(): boolean {
  return configured;
}

export function configurePurchases(): Promise<boolean> {
  if (!nativeIos()) return Promise.resolve(false);
  if (configured) return Promise.resolve(true);
  if (!configuring) {
    configuring = (async () => {
      const key = apiKey();
      if (!key) return false;
      try {
        const { Purchases } = await import('@revenuecat/purchases-capacitor');
        await Purchases.configure({ apiKey: key });
        configured = true;
        return true;
      } catch {
        configured = false;
        return false;
      }
    })().then((ok) => {
      if (!ok) configuring = null;
      return ok;
    });
  }
  return configuring;
}

export function cacheFromCustomerInfo(info: CustomerInfo | null | undefined): EntitlementCache | null {
  if (!info?.entitlements?.active) return null;
  const active = info.entitlements.active;
  const ids = new Set<string>(info.allPurchasedProductIdentifiers ?? []);
  for (const tx of info.nonSubscriptionTransactions ?? []) {
    if (tx?.productIdentifier) ids.add(tx.productIdentifier);
  }
  const fromEntitlements: string[] = [];
  if (active.mage) fromEntitlements.push('exitrush.char.mage');
  if (active.tech) fromEntitlements.push('exitrush.char.tech');
  if (active.noAds) fromEntitlements.push('exitrush.noads');
  return grantsForProductIds([...ids, ...fromEntitlements]);
}

/** Later StoreKit updates (receipt arrives after cold start). Failures stay quiet. */
export async function watchCustomerInfo(onCache: (cache: EntitlementCache) => void): Promise<void> {
  if (watching) return;
  if (!(await configurePurchases())) return;
  watching = true;
  try {
    const { Purchases } = await import('@revenuecat/purchases-capacitor');
    await Purchases.addCustomerInfoUpdateListener((info) => {
      try {
        const cache = cacheFromCustomerInfo(info);
        if (cache) onCache(cache);
      } catch {
        /* keep the cached grants */
      }
    });
  } catch {
    watching = false;
  }
}

export async function loadListings(): Promise<StoreListing[]> {
  const empty = PRODUCT_IDS.map((id) => ({ id, localizedPriceString: '', title: '' }));
  try {
    if (!(await configurePurchases())) return empty;
    const { Purchases } = await import('@revenuecat/purchases-capacitor');
    const { products: list } = await Purchases.getProducts({ productIdentifiers: [...PRODUCT_IDS] });
    products.clear();
    for (const p of list) products.set(p.identifier, p);
    return PRODUCT_IDS.map((id) => {
      const p = products.get(id);
      return { id, localizedPriceString: p?.priceString ?? '', title: p?.title ?? '' };
    });
  } catch {
    return empty;
  }
}

export async function loadCustomerCache(): Promise<EntitlementCache | null> {
  try {
    if (!(await configurePurchases())) return null;
    const { Purchases } = await import('@revenuecat/purchases-capacitor');
    const { customerInfo } = await Purchases.getCustomerInfo();
    return cacheFromCustomerInfo(customerInfo);
  } catch {
    return null;
  }
}

export async function buyProduct(productId: string): Promise<{
  result: 'ok' | 'cancelled' | 'pending' | 'error' | 'unavailable';
  cache: EntitlementCache | null;
}> {
  try {
    if (!(await configurePurchases())) return { result: 'unavailable', cache: null };
    let product = products.get(productId);
    if (!product) {
      await loadListings();
      product = products.get(productId);
    }
    if (!product) return { result: 'unavailable', cache: null };
    const { Purchases } = await import('@revenuecat/purchases-capacitor');
    try {
      const result = await Purchases.purchaseStoreProduct({ product });
      return { result: 'ok', cache: cacheFromCustomerInfo(result.customerInfo) };
    } catch (err) {
      const e = err as { userCancelled?: boolean | null; code?: string; readableErrorCode?: string };
      if (e?.userCancelled) return { result: 'cancelled', cache: null };
      // Ask to Buy / deferred StoreKit approval. Code "20" is PAYMENT_PENDING_ERROR.
      if (e?.code === '20' || e?.readableErrorCode === 'PAYMENT_PENDING_ERROR') {
        return { result: 'pending', cache: null };
      }
      return { result: 'error', cache: null };
    }
  } catch {
    return { result: 'error', cache: null };
  }
}

export async function restorePurchases(): Promise<EntitlementCache | null> {
  try {
    if (!(await configurePurchases())) return null;
    const { Purchases } = await import('@revenuecat/purchases-capacitor');
    const { customerInfo } = await Purchases.restorePurchases();
    return cacheFromCustomerInfo(customerInfo);
  } catch {
    return null;
  }
}
