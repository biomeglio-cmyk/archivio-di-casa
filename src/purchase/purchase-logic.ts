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

// A paid unlock is never removed on one "not owned" answer: a store can answer empty for a moment
// (another Google account active in Play, Play Store data cleared, store not signed in). It is
// removed only after two consecutive "not owned" answers at least this far apart.
export const REVOKE_AFTER_MS = 24 * 60 * 60 * 1000;

// The cached entitlement and when the store first answered "not owned" since the last "owned"
export type Entitlement = { entitled: boolean; firstMissAt: number | null };

export const NO_ENTITLEMENT: Entitlement = { entitled: false, firstMissAt: null };

// The entitlement after an answer of the store (launch, foreground, "Ripristina acquisto"):
// - owned: unlocked at once, any earlier "not owned" forgotten
// - not owned: a cached unlock stays until a second "not owned" comes 24 hours or more after the
//   first one; nothing cached stays nothing
// - null (the store could not be asked: offline, no store): nothing changes
export function decideEntitlement(current: Entitlement, ownedByStore: boolean | null, now: number): Entitlement {
  if (ownedByStore === null) return current;
  if (ownedByStore) return { entitled: true, firstMissAt: null };
  if (!current.entitled) return NO_ENTITLEMENT;
  if (current.firstMissAt === null || current.firstMissAt > now) return { entitled: true, firstMissAt: now };
  if (now - current.firstMissAt >= REVOKE_AFTER_MS) return NO_ENTITLEMENT;
  return current;
}

// What the screens show. The simulated store ("Simula acquisto") counts only in test builds
// (debugTools): in a production build a simulated purchase can't unlock anything.
export function effectiveEntitlement(input: {
  debugTools: boolean;
  simulating: boolean;
  simulatedOwned: boolean;
  realEntitled: boolean;
}): boolean {
  return input.debugTools && input.simulating ? input.simulatedOwned : input.realEntitled;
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
  enforced: boolean; // a store in this build (development, preview, store builds) or the simulated one
  preview: boolean; // the test switch "Anteprima limite" (test builds and Expo Go)
};

// Whether ADDING is blocked now. Nothing else ever is: over the limit documents can still be
// viewed, sent, backed up and deleted.
export function isAddBlocked({ used, limit, unlocked, enforced, preview }: LimitInput): boolean {
  if (unlocked) return false;
  if (preview) return true;
  return enforced && used >= limit;
}
