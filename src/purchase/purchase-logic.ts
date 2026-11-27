// The one-time purchase that unlocks Sottomano, as pure logic (no store, no React): tested in node
// (scripts/test-purchase.js). The store calls live in purchase-service.ts.

export const UNLOCK_PRODUCT_ID = 'unlock_full';

// ---- Errors of the store, in the few kinds the app tells apart ----

export type PurchaseErrorKind =
  | 'cancelled' // the user closed the store sheet: nothing to say
  | 'pending' // Ask to Buy, a slow payment method: it may still arrive
  | 'alreadyOwned' // bought before (other device, reinstall): restore it
  | 'network' // no connection
  | 'unavailable' // the store can't be used here now
  | 'other';

// Codes of expo-iap's ErrorCode (their string values, so this file needs no native import)
export function classifyStoreError(code: string | undefined | null): PurchaseErrorKind {
  switch (code) {
    case 'user-cancelled':
      return 'cancelled';
    case 'deferred-payment':
    case 'pending':
      return 'pending';
    case 'already-owned':
      return 'alreadyOwned';
    case 'network-error':
    case 'remote-error':
    case 'service-timeout':
      return 'network';
    case 'iap-not-available':
    case 'billing-unavailable':
    case 'not-prepared':
    case 'init-connection':
    case 'service-disconnected':
    case 'connection-closed':
    case 'service-error':
    case 'feature-not-supported':
    case 'activity-unavailable':
      return 'unavailable';
    default:
      return 'other';
  }
}

// ---- State of the purchase, as the screens show it ----

export type PurchaseStatus =
  | 'unavailable' // no store in this build (Expo Go, web) or it can't connect
  | 'connecting'
  | 'ready' // the button can be tapped
  | 'purchasing' // the store sheet is open
  | 'pending' // waiting for approval or payment
  | 'restoring'
  | 'unlocked';

export type PurchaseState = {
  status: PurchaseStatus;
  price: string | null; // localized, from the store ("0,99 €", "$0.99"); null = not loaded
  priceFailed: boolean; // the product could not be loaded: the button shows no price, plus Riprova
  error: PurchaseErrorKind | null; // the last problem to show (never 'cancelled')
  restoreResult: 'restored' | 'none' | null; // the answer of the last "Ripristina acquisto"
};

export const INITIAL_PURCHASE_STATE: PurchaseState = {
  status: 'connecting',
  price: null,
  priceFailed: false,
  error: null,
  restoreResult: null,
};

export type PurchaseEvent =
  | { type: 'unavailable' }
  | { type: 'connected' }
  | { type: 'priceLoaded'; price: string }
  | { type: 'priceFailed' }
  | { type: 'buy' }
  | { type: 'purchased' } // the store says the product is ours (bought, approved, restored)
  | { type: 'pendingPurchase' }
  | { type: 'failed'; kind: PurchaseErrorKind }
  | { type: 'restore' }
  | { type: 'restoreDone'; owned: boolean }
  | { type: 'revoked' } // refunded or revoked: back to the free version
  | { type: 'dismissError' };

export function purchaseReducer(state: PurchaseState, event: PurchaseEvent): PurchaseState {
  switch (event.type) {
    case 'unavailable':
      return state.status === 'unlocked' ? state : { ...state, status: 'unavailable' };
    case 'connected':
      return state.status === 'unlocked' ? state : { ...state, status: 'ready', error: null };
    case 'priceLoaded':
      return { ...state, price: event.price, priceFailed: false };
    case 'priceFailed':
      return { ...state, priceFailed: state.price === null };
    case 'buy':
      if (state.status !== 'ready') return state; // one purchase at a time, never when unlocked
      return { ...state, status: 'purchasing', error: null, restoreResult: null };
    case 'purchased':
      return { ...state, status: 'unlocked', error: null };
    case 'pendingPurchase':
      return state.status === 'unlocked' ? state : { ...state, status: 'pending', error: null };
    case 'failed': {
      if (state.status === 'unlocked') return state;
      if (event.kind === 'pending') return { ...state, status: 'pending', error: null };
      if (event.kind === 'alreadyOwned') return { ...state, status: 'restoring', error: null }; // the caller restores
      // Cancelled: silently back; anything else: back with the message. No store at all stays so.
      const back: PurchaseStatus =
        state.status === 'pending' ? 'pending' : state.status === 'unavailable' ? 'unavailable' : 'ready';
      return { ...state, status: back, error: event.kind === 'cancelled' ? null : event.kind };
    }
    case 'restore':
      if (state.status === 'purchasing' || state.status === 'restoring') return state;
      return { ...state, status: state.status === 'unlocked' ? 'unlocked' : 'restoring', error: null, restoreResult: null };
    case 'restoreDone':
      if (event.owned) return { ...state, status: 'unlocked', error: null, restoreResult: 'restored' };
      return { ...state, status: state.status === 'unlocked' ? 'unlocked' : 'ready', restoreResult: 'none' };
    case 'revoked':
      return state.status === 'unlocked' ? { ...state, status: 'ready' } : state;
    case 'dismissError':
      return { ...state, error: null, restoreResult: null };
  }
}

// ---- The entitlement ----

// What the app believes: the cached entitlement, corrected by the store when it answered.
// `ownedByStore`: true / false when the store answered, null when it couldn't be asked (offline,
// no store): then the cache stands, so the app keeps working offline.
export function decideEntitlement(cached: boolean, ownedByStore: boolean | null): boolean {
  return ownedByStore === null ? cached : ownedByStore;
}

// One of the purchases the store lists is the unlock, and it is paid (a pending one is not yet)
export function ownsUnlock(purchases: { productId: string; purchaseState: string }[]): boolean {
  return purchases.some((p) => p.productId === UNLOCK_PRODUCT_ID && p.purchaseState === 'purchased');
}

// ---- The free limit ----

export type LimitInput = {
  used: number; // documents and cards (the Cestino does not count)
  limit: number;
  unlocked: boolean;
  enforced: boolean; // the store exists in this build (development, preview, store builds)
  preview: boolean; // the test switch "Anteprima limite" (test builds and Expo Go)
};

// Whether ADDING is blocked now. Nothing else ever is: over the limit documents can still be
// viewed, sent, backed up and deleted.
export function isAddBlocked({ used, limit, unlocked, enforced, preview }: LimitInput): boolean {
  if (unlocked) return false;
  if (preview) return true;
  return enforced && used >= limit;
}
