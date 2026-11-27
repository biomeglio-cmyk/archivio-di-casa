import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import Storage from 'expo-sqlite/kv-store';
import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import {
  classifyStoreError,
  decideEntitlement,
  effectiveEntitlement,
  INITIAL_PURCHASE_STATE,
  NO_ENTITLEMENT,
  ownsUnlock,
  purchaseReducer,
  UNLOCK_PRODUCT_ID,
  type Entitlement,
  type PurchaseEvent,
  type PurchaseState,
} from '@/purchase/purchase-logic';
import { DEBUG_TOOLS } from '@/settings/debug-tools';
import { formatEuro } from '@/utils/money';

// The one-time purchase that unlocks Sottomano (product "unlock_full"), with expo-iap: StoreKit 2 on
// iOS, Google Play Billing on Android, straight from the phone (no server: nothing leaves the
// phone but the store's own purchase).
//
// - The store is used only where its native module exists (development, preview and store
//   builds). In Expo Go and on the web it is "unavailable" and every call does nothing.
// - Test builds (DEBUG_TOOLS): while "Simula acquisto" (Impostazioni, hidden panel) is on, a
//   simulated store replaces the real one, also where the real one exists (a sideloaded APK can't
//   load or buy the product): price, purchase, restore and the unlock are simulated, the real
//   cached entitlement is left alone. Turned off, the real store is back and asked again.
//   In a production build the switch doesn't exist and nothing simulated is ever read.
// - The paid entitlement is cached in the Keychain / Keystore (SecureStore, this device only,
//   never in the app's backup), so the app stays unlocked offline; it is checked against the store
//   at launch and when the app comes back (at most once an hour). A refunded or revoked purchase
//   is removed only after two "not owned" answers 24 hours apart (purchase-logic.ts
//   decideEntitlement): one empty answer never locks a paying user. After a restore of the app's
//   backup or on a new phone it comes back from the store ("Ripristina acquisto", or at launch).
// - Android: a purchase is acknowledged (finishTransaction, non-consumable), else Google refunds
//   it after 3 days; one not yet acknowledged (app killed) is acknowledged at the next check.
//   iOS: transactions are finished; unfinished ones are delivered again at launch.

type Iap = typeof import('expo-iap');
type StorePurchase = import('expo-iap').Purchase;

// Loaded only when the native module is there: in Expo Go nothing of expo-iap is touched (a static
// import would load it everywhere)
const iap: Iap | null =
  Platform.OS !== 'web' && requireOptionalNativeModule('ExpoIap') !== null
    ? // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require('expo-iap') as Iap)
    : null;

// The store exists in this build (the free limit is enforced then, or while simulating)
export const STORE_AVAILABLE = iap !== null;

const ENTITLEMENT_KEY = 'purchase.unlock_full';
const FIRST_MISS_KEY = 'purchase.unlock_full.firstMissAt'; // first "not owned" since the last "owned"
const SECURE: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const RECHECK_MS = 60 * 60 * 1000;

// ---- Simulated store (test builds only) ----

const SIMULATE_KEY = 'debug.simulatePurchase';
const SIMULATED_OWNED_KEY = 'debug.simulatedOwned';

function readFlag(key: string): boolean {
  try {
    return Storage.getItemSync(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean): void {
  try {
    Storage.setItemSync(key, on ? '1' : '0');
  } catch {
    // lasts until the app closes
  }
}

// Read only when DEBUG_TOOLS: a production build never sees what a test build left behind
let simulating = DEBUG_TOOLS && readFlag(SIMULATE_KEY);
let simulatedOwned = DEBUG_TOOLS && readFlag(SIMULATED_OWNED_KEY);

export function isSimulating(): boolean {
  return simulating;
}

// ---- The paid entitlement (SecureStore, this device only) ----

function readRealEntitlement(): Entitlement {
  try {
    const entitled = SecureStore.getItem(ENTITLEMENT_KEY, SECURE) === '1';
    const miss = Number(SecureStore.getItem(FIRST_MISS_KEY, SECURE));
    return { entitled, firstMissAt: entitled && Number.isFinite(miss) && miss > 0 ? miss : null };
  } catch {
    return NO_ENTITLEMENT;
  }
}

let real: Entitlement = readRealEntitlement();

function writeRealEntitlement(next: Entitlement): void {
  if (next.entitled === real.entitled && next.firstMissAt === real.firstMissAt) return;
  real = next;
  try {
    if (next.entitled) SecureStore.setItem(ENTITLEMENT_KEY, '1', SECURE);
    else void SecureStore.deleteItemAsync(ENTITLEMENT_KEY, SECURE);
    if (next.firstMissAt !== null) SecureStore.setItem(FIRST_MISS_KEY, String(next.firstMissAt), SECURE);
    else void SecureStore.deleteItemAsync(FIRST_MISS_KEY, SECURE);
  } catch {
    // stays in memory for this session; checked again with the store at the next launch
  }
  publish();
}

function unlockedNow(): boolean {
  return effectiveEntitlement({ debugTools: DEBUG_TOOLS, simulating, simulatedOwned, realEntitled: real.entitled });
}

// ---- State, for the screens ----

let state: PurchaseState = INITIAL_PURCHASE_STATE;
const listeners = new Set<() => void>();
let snapshot = { state, unlocked: false };
resetState();

function resetState(): void {
  state = unlockedNow() ? purchaseReducer(INITIAL_PURCHASE_STATE, { type: 'purchased' }) : INITIAL_PURCHASE_STATE;
  publish();
}

function dispatch(event: PurchaseEvent): void {
  state = purchaseReducer(state, event);
  publish();
}

function publish(): void {
  snapshot = { state, unlocked: unlockedNow() };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// { state, unlocked } for the screens; re-renders on every change
export function usePurchase(): { state: PurchaseState; unlocked: boolean } {
  return useSyncExternalStore(subscribe, () => snapshot);
}

export function getPurchaseState(): PurchaseState {
  return state;
}

// ---- Switching the simulated store ----

// "Simula acquisto" on: the simulated store replaces the real one (the free limit applies, the
// button buys after a moment, restore finds what was "bought"). Off: the simulated purchase is
// gone, the real store is back and asked again what is owned.
export function setSimulatePurchase(on: boolean): void {
  if (!DEBUG_TOOLS) return;
  writeFlag(SIMULATE_KEY, on);
  simulating = on;
  if (!on) {
    simulatedOwned = false;
    writeFlag(SIMULATED_OWNED_KEY, false);
  }
  resetState();
  if (on) {
    startSimulated();
  } else if (started) {
    if (!iap) {
      dispatch({ type: 'unavailable' });
      return;
    }
    dispatch({ type: 'connected' });
    void loadPrice();
    void checkOwnership();
  } else {
    void startPurchases();
  }
}

function startSimulated(): void {
  if (state.status === 'connecting' || state.status === 'unavailable') dispatch({ type: 'connected' });
  if (!state.price) dispatch({ type: 'priceLoaded', price: formatEuro(99) }); // the simulation's own price
}

// ---- Connection, price, checks (real store) ----

let started = false; // connected to the real store (or there is none in this build)
let connecting: Promise<void> | null = null;
let lastCheck = 0;

// At launch (root layout) and again from the Sblocca screen and "Ripristina acquisto" until it
// succeeds: connect, listen, load the price, check what is owned
export function startPurchases(): Promise<void> {
  if (simulating) {
    startSimulated();
    return Promise.resolve();
  }
  if (started) return Promise.resolve();
  connecting ??= connect().finally(() => {
    connecting = null;
  });
  return connecting;
}

async function connect(): Promise<void> {
  if (!iap) {
    started = true; // nothing to retry: there is no store in this build
    dispatch({ type: 'unavailable' });
    return;
  }

  try {
    const connected = await iap.initConnection();
    if (!connected) {
      if (!simulating) dispatch({ type: 'unavailable' });
      return;
    }
  } catch (error) {
    console.warn(`[purchase] store not connected: ${String(error)}`);
    if (!simulating) dispatch({ type: 'unavailable' });
    return;
  }

  started = true; // connected: the listeners below are added once
  iap.purchaseUpdatedListener((purchase) => void onPurchase(purchase));
  iap.purchaseErrorListener((error) => {
    if (simulating) return; // the simulated store is answering now
    if (error.productId && error.productId !== UNLOCK_PRODUCT_ID) return;
    const kind = classifyStoreError(error.code);
    dispatch({ type: 'failed', kind });
    if (kind === 'alreadyOwned') void restorePurchase();
  });
  if (!simulating) {
    dispatch({ type: 'connected' });
    void loadPrice();
  }
  void checkOwnership();

  // Back in the app: the store again, at most once an hour (refunds, approved Ask to Buy)
  AppState.addEventListener('change', (next) => {
    if (next === 'active' && Date.now() - lastCheck > RECHECK_MS) void checkOwnership();
  });
}

// The localized price from the store ("0,99 €", "$0.99"); never written in the app
export async function loadPrice(): Promise<void> {
  if (!iap || simulating) return;
  try {
    const products = (await iap.fetchProducts({ skus: [UNLOCK_PRODUCT_ID], type: 'in-app' })) ?? [];
    if (simulating) return;
    const product = (products as { id: string; displayPrice?: string | null }[]).find((p) => p.id === UNLOCK_PRODUCT_ID);
    if (product?.displayPrice) dispatch({ type: 'priceLoaded', price: product.displayPrice });
    else dispatch({ type: 'priceFailed' });
  } catch (error) {
    console.warn(`[purchase] price not loaded: ${String(error)}`);
    if (!simulating) dispatch({ type: 'priceFailed' });
  }
}

// A real purchase from the store: bought, approved later (Ask to Buy, slow payment), or delivered
// again at launch (iOS unfinished, Android not acknowledged). Kept also while simulating: it is real.
async function onPurchase(purchase: StorePurchase): Promise<void> {
  if (purchase.productId !== UNLOCK_PRODUCT_ID) return;
  if (purchase.purchaseState === 'pending') {
    if (!simulating) dispatch({ type: 'pendingPurchase' });
    return;
  }
  if (purchase.purchaseState !== 'purchased') return;
  // Unlock first (the user paid); then finish / acknowledge, retried at the next check if it fails
  writeRealEntitlement(decideEntitlement(real, true, Date.now()));
  if (!simulating) dispatch({ type: 'purchased' });
  await finish(purchase);
}

async function finish(purchase: StorePurchase): Promise<void> {
  if (!iap) return;
  try {
    await iap.finishTransaction({ purchase, isConsumable: false });
  } catch (error) {
    console.warn(`[purchase] not finished yet: ${String(error)}`);
  }
}

// What the store says is owned now; corrects the cache by the rule. Offline or failing: nothing changes.
async function checkOwnership(): Promise<void> {
  if (!iap) return;
  lastCheck = Date.now();
  let purchases: StorePurchase[];
  try {
    purchases = await iap.getAvailablePurchases();
  } catch (error) {
    console.warn(`[purchase] ownership not checked: ${String(error)}`);
    return;
  }
  await settle(purchases);
}

// The store's answer (owned or not), applied to the paid entitlement; returns that answer
async function settle(purchases: StorePurchase[]): Promise<boolean> {
  const mine = purchases.filter((p) => p.productId === UNLOCK_PRODUCT_ID);
  // Android: one bought but never acknowledged (app killed in between) is acknowledged now
  for (const purchase of mine) {
    const acknowledged = (purchase as { isAcknowledgedAndroid?: boolean | null }).isAcknowledgedAndroid;
    if (purchase.purchaseState === 'purchased' && Platform.OS === 'android' && acknowledged === false) await finish(purchase);
  }
  const owned = ownsUnlock(mine);
  const wasEntitled = real.entitled;
  writeRealEntitlement(decideEntitlement(real, owned, Date.now()));
  if (!simulating) {
    if (mine.some((p) => p.purchaseState === 'pending')) dispatch({ type: 'pendingPurchase' });
    if (owned) dispatch({ type: 'purchased' });
    else if (wasEntitled && !real.entitled) dispatch({ type: 'revoked' }); // refunded or revoked, confirmed
  }
  return owned;
}

// ---- What the screens call ----

export async function buyUnlock(): Promise<void> {
  if (state.status !== 'ready') return;
  dispatch({ type: 'buy' });
  if (simulating) {
    setTimeout(() => {
      if (!simulating) return; // switched off meanwhile
      simulatedOwned = true;
      writeFlag(SIMULATED_OWNED_KEY, true);
      dispatch({ type: 'purchased' });
    }, 1200);
    return;
  }
  if (!iap) {
    dispatch({ type: 'failed', kind: 'unavailable' });
    return;
  }
  try {
    // The outcome arrives through the listeners (purchased, pending, error)
    await iap.requestPurchase({
      request: { apple: { sku: UNLOCK_PRODUCT_ID }, google: { skus: [UNLOCK_PRODUCT_ID] } },
      type: 'in-app',
    });
  } catch (error) {
    const kind = classifyStoreError((error as { code?: string } | null)?.code);
    dispatch({ type: 'failed', kind });
    if (kind === 'alreadyOwned') void restorePurchase();
  }
}

// "Ripristina acquisto": asks the store again (new phone, reinstall, after restoring a backup).
// A "not owned" answer says so, but removes a cached unlock only by the 24-hour rule.
let restoring = false;
export async function restorePurchase(): Promise<void> {
  if (restoring) return; // a second tap while the store answers
  restoring = true;
  try {
    await restoreFromStore();
  } finally {
    restoring = false;
  }
}

async function restoreFromStore(): Promise<void> {
  if (simulating) {
    dispatch({ type: 'restore' });
    await new Promise((resolve) => setTimeout(resolve, 800));
    if (!simulating) return; // switched off meanwhile
    dispatch({ type: 'restoreDone', owned: simulatedOwned });
    return;
  }
  if (!iap) {
    dispatch({ type: 'failed', kind: 'unavailable' }); // stays "unavailable", with the message
    return;
  }
  await startPurchases(); // not connected at launch (offline, store busy): try again now
  if (!started) {
    dispatch({ type: 'failed', kind: 'unavailable' });
    return;
  }
  dispatch({ type: 'restore' });
  try {
    await iap.restorePurchases();
    const owned = await settle(await iap.getAvailablePurchases());
    if (!simulating) dispatch({ type: 'restoreDone', owned });
  } catch (error) {
    if (!simulating) dispatch({ type: 'failed', kind: classifyStoreError((error as { code?: string } | null)?.code) });
  }
}

export function retryPrice(): void {
  void loadPrice();
}

export function dismissPurchaseMessage(): void {
  dispatch({ type: 'dismissError' });
}
