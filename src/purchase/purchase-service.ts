import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import Storage from 'expo-sqlite/kv-store';
import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import {
  classifyStoreError,
  decideEntitlement,
  INITIAL_PURCHASE_STATE,
  ownsUnlock,
  purchaseReducer,
  UNLOCK_PRODUCT_ID,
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
//   builds). In Expo Go and on the web it is "unavailable" and every call does nothing, unless
//   the test switch "Simula acquisto" (Impostazioni, hidden panel) plays the store's part.
// - The entitlement is cached in the Keychain / Keystore (SecureStore, this device only, never in
//   the app's backup), so the app stays unlocked offline; it is checked against the store at
//   launch and when the app comes back (at most once an hour): a refunded or revoked purchase is
//   removed then. After a restore of the app's backup or on a new phone it comes back from the
//   store ("Ripristina acquisto", or by itself at launch).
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

// The store exists in this build (the free limit is enforced only then, or while simulating)
export const STORE_AVAILABLE = iap !== null;

const ENTITLEMENT_KEY = 'purchase.unlock_full';
const SECURE: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const RECHECK_MS = 60 * 60 * 1000;

// ---- State, for the screens ----

let state: PurchaseState = INITIAL_PURCHASE_STATE;
let entitled = readCachedEntitlement();
if (entitled) state = purchaseReducer(state, { type: 'purchased' });
const listeners = new Set<() => void>();
let snapshot = { state, unlocked: entitled };

function dispatch(event: PurchaseEvent): void {
  state = purchaseReducer(state, event);
  publish();
}

function publish(): void {
  snapshot = { state, unlocked: entitled };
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

export function isUnlockedNow(): boolean {
  return entitled;
}

// ---- The entitlement cache (SecureStore, this device only) ----

function readCachedEntitlement(): boolean {
  try {
    return SecureStore.getItem(ENTITLEMENT_KEY, SECURE) === '1';
  } catch {
    return false;
  }
}

function setEntitled(value: boolean): void {
  if (value === entitled) return;
  entitled = value;
  try {
    if (value) SecureStore.setItem(ENTITLEMENT_KEY, '1', SECURE);
    else void SecureStore.deleteItemAsync(ENTITLEMENT_KEY, SECURE);
  } catch {
    // stays in memory for this session; checked again with the store at the next launch
  }
  publish();
}

// ---- Simulated store (test builds without a store: Expo Go) ----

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

export function isSimulating(): boolean {
  return !STORE_AVAILABLE && DEBUG_TOOLS && readFlag(SIMULATE_KEY);
}

// "Simula acquisto": on, the app behaves as if a store were there (the free limit applies, the
// button buys after a moment, restore finds what was "bought"); off, back to no store and no unlock
export function setSimulatePurchase(on: boolean): void {
  writeFlag(SIMULATE_KEY, on);
  if (!on) {
    writeFlag(SIMULATED_OWNED_KEY, false);
    setEntitled(false);
    state = INITIAL_PURCHASE_STATE;
  }
  started = false;
  if (on) state = INITIAL_PURCHASE_STATE;
  void startPurchases();
}

// ---- Connection, price, checks ----

let started = false;
let connecting: Promise<void> | null = null;
let lastCheck = 0;

// At launch (root layout) and again from the Sblocca screen and "Ripristina acquisto" until it
// succeeds: connect, listen, load the price, check what is owned
export function startPurchases(): Promise<void> {
  if (started) return Promise.resolve();
  connecting ??= connect().finally(() => {
    connecting = null;
  });
  return connecting;
}

async function connect(): Promise<void> {

  if (!iap) {
    started = true; // nothing to retry: there is no store in this build
    if (isSimulating()) {
      dispatch({ type: 'connected' });
      dispatch({ type: 'priceLoaded', price: formatEuro(99) }); // the simulation's own price
    } else {
      dispatch({ type: 'unavailable' });
    }
    return;
  }

  try {
    const connected = await iap.initConnection();
    if (!connected) {
      dispatch({ type: 'unavailable' });
      return;
    }
  } catch (error) {
    console.warn(`[purchase] store not connected: ${String(error)}`);
    dispatch({ type: 'unavailable' });
    return;
  }

  started = true; // connected: the listeners below are added once
  iap.purchaseUpdatedListener((purchase) => void onPurchase(purchase));
  iap.purchaseErrorListener((error) => {
    if (error.productId && error.productId !== UNLOCK_PRODUCT_ID) return;
    const kind = classifyStoreError(error.code);
    dispatch({ type: 'failed', kind });
    if (kind === 'alreadyOwned') void restorePurchase();
  });
  dispatch({ type: 'connected' });
  void loadPrice();
  void checkOwnership();

  // Back in the app: the store again, at most once an hour (refunds, approved Ask to Buy)
  AppState.addEventListener('change', (next) => {
    if (next === 'active' && Date.now() - lastCheck > RECHECK_MS) void checkOwnership();
  });
}

// The localized price from the store ("0,99 €", "$0.99"); never written in the app
export async function loadPrice(): Promise<void> {
  if (!iap) return;
  try {
    const products = (await iap.fetchProducts({ skus: [UNLOCK_PRODUCT_ID], type: 'in-app' })) ?? [];
    const product = (products as { id: string; displayPrice?: string | null }[]).find((p) => p.id === UNLOCK_PRODUCT_ID);
    if (product?.displayPrice) dispatch({ type: 'priceLoaded', price: product.displayPrice });
    else dispatch({ type: 'priceFailed' });
  } catch (error) {
    console.warn(`[purchase] price not loaded: ${String(error)}`);
    dispatch({ type: 'priceFailed' });
  }
}

// A purchase from the store: bought, approved later (Ask to Buy, slow payment), or delivered
// again at launch (iOS unfinished, Android not acknowledged)
async function onPurchase(purchase: StorePurchase): Promise<void> {
  if (purchase.productId !== UNLOCK_PRODUCT_ID) return;
  if (purchase.purchaseState === 'pending') {
    dispatch({ type: 'pendingPurchase' });
    return;
  }
  if (purchase.purchaseState !== 'purchased') return;
  // Unlock first (the user paid); then finish / acknowledge, retried at the next check if it fails
  setEntitled(true);
  dispatch({ type: 'purchased' });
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

// What the store says is owned now; corrects the cache. Offline or failing: the cache stands.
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

async function settle(purchases: StorePurchase[]): Promise<boolean> {
  const mine = purchases.filter((p) => p.productId === UNLOCK_PRODUCT_ID);
  // Android: one bought but never acknowledged (app killed in between) is acknowledged now
  for (const purchase of mine) {
    const acknowledged = (purchase as { isAcknowledgedAndroid?: boolean | null }).isAcknowledgedAndroid;
    if (purchase.purchaseState === 'purchased' && Platform.OS === 'android' && acknowledged === false) await finish(purchase);
  }
  if (mine.some((p) => p.purchaseState === 'pending')) dispatch({ type: 'pendingPurchase' });
  const owned = ownsUnlock(mine);
  const wasEntitled = entitled;
  setEntitled(decideEntitlement(entitled, owned));
  if (owned) dispatch({ type: 'purchased' });
  else if (wasEntitled) dispatch({ type: 'revoked' }); // refunded or revoked
  return owned;
}

// ---- What the screens call ----

export async function buyUnlock(): Promise<void> {
  if (state.status !== 'ready') return;
  dispatch({ type: 'buy' });
  if (!iap) {
    if (!isSimulating()) {
      dispatch({ type: 'failed', kind: 'unavailable' });
      return;
    }
    setTimeout(() => {
      writeFlag(SIMULATED_OWNED_KEY, true);
      setEntitled(true);
      dispatch({ type: 'purchased' });
    }, 1200);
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

// "Ripristina acquisto": asks the store again (new phone, reinstall, after restoring a backup)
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
  if (!iap && !isSimulating()) {
    dispatch({ type: 'failed', kind: 'unavailable' }); // stays "unavailable", with the message
    return;
  }
  await startPurchases(); // not connected at launch (offline, store busy): try again now
  dispatch({ type: 'restore' });
  if (!iap) {
    const owned = readFlag(SIMULATED_OWNED_KEY);
    await new Promise((resolve) => setTimeout(resolve, 800));
    if (owned) setEntitled(true);
    dispatch({ type: 'restoreDone', owned });
    return;
  }
  if (!started) {
    dispatch({ type: 'failed', kind: 'unavailable' });
    return;
  }
  try {
    await iap.restorePurchases();
    const owned = await settle(await iap.getAvailablePurchases());
    dispatch({ type: 'restoreDone', owned });
  } catch (error) {
    dispatch({ type: 'failed', kind: classifyStoreError((error as { code?: string } | null)?.code) });
  }
}

export function retryPrice(): void {
  void loadPrice();
}

export function dismissPurchaseMessage(): void {
  dispatch({ type: 'dismissError' });
}
