import * as LocalAuthentication from 'expo-local-authentication';
import Storage from 'expo-sqlite/kv-store';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Alert, AppState, Platform } from 'react-native';

import { t } from '@/i18n';
import { appLockPossible } from '@/security/lock-policy';
import { isSilentFailure, revealDecision } from '@/security/reveal-policy';

// "Blocca con Face ID": on/off, kept on the phone in the key-value store (never in a backup)
const KEY = 'security.appLock';

// Out of the app for longer than this, it locks again
export const LOCK_AFTER_MS = 60_000;

let enabled: boolean | null = null;
const listeners = new Set<() => void>();

export function isAppLockEnabled(): boolean {
  if (enabled === null) {
    try {
      enabled = Storage.getItemSync(KEY) === 'on';
    } catch {
      enabled = false;
    }
  }
  return enabled;
}

function setAppLockEnabled(value: boolean): void {
  Storage.setItemSync(KEY, value ? 'on' : 'off');
  enabled = value;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// The switch state, re-rendering when it changes (same pattern as usePreferences)
export function useAppLockEnabled(): boolean {
  return useSyncExternalStore(subscribe, isAppLockEnabled);
}

// Face ID (or Touch ID), with the iPhone passcode as fallback. In Expo Go Face ID is not
// available, so iOS asks the passcode directly: that is expected.
export async function authenticate(promptMessage: string): Promise<boolean> {
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage,
    cancelLabel: t('common.cancel'),
    disableDeviceFallback: false,
  });
  return result.success;
}

// Showing or copying a saved secret (PIN, password, Wi-Fi QR). A phone with no screen lock has
// nothing to ask: allowed at once. Otherwise the system prompt, as for the app lock; cancelling it
// stays silent, any other failure gets a short message. The app lock itself keeps authenticate().
export async function authenticateToReveal(promptMessage: string): Promise<boolean> {
  let level: number | null = null;
  try {
    level = await LocalAuthentication.getEnrolledLevelAsync();
  } catch {
    // not known: ask, as if there were a lock
  }
  if (revealDecision(level) === 'allow') return true;
  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage,
      cancelLabel: t('common.cancel'),
      disableDeviceFallback: false,
    });
    if (result.success) return true;
    if (isSilentFailure(result.error)) return false;
  } catch {
    // the prompt could not start: same message as a failure
  }
  Alert.alert(t('passwordDetail.authFailed'), undefined, [{ text: t('common.ok') }]);
  return false;
}

// Whether this phone has a screen lock (or biometrics): null until known, checked again each time
// the app comes back (the lock can be added or removed in the phone's settings meanwhile). For the
// hints "si vede dopo…", which mean nothing on a phone with no lock.
export function useDeviceHasLock(): boolean | null {
  const [hasLock, setHasLock] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    const check = () => {
      LocalAuthentication.getEnrolledLevelAsync()
        .then((level) => active && setHasLock(revealDecision(level) === 'ask'))
        .catch(() => active && setHasLock(true));
    };
    check();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return hasLock;
}

// The phone's screen lock was removed after the app lock was turned on: the phone can verify nobody,
// so the app lock is turned off (the switch in Impostazioni says so) instead of locking the user
// out. Level not known: kept. Returns whether it was turned off. Turning it on again needs a real
// screen lock (enableAppLock).
export async function dropAppLockIfNoScreenLock(): Promise<boolean> {
  let level: number | null = null;
  try {
    level = await LocalAuthentication.getEnrolledLevelAsync();
  } catch {
    // not known: keep the lock and ask, as before
  }
  if (appLockPossible(level)) return false;
  setAppLockEnabled(false);
  return true;
}

export type UnlockResult = 'unlocked' | 'lock-removed' | 'cancelled' | 'failed';

// The lock screen's "Sblocca": no screen lock any more → the app lock is turned off and the app
// opens ('lock-removed'); otherwise the system prompt. Cancelling is 'cancelled' (nothing to say),
// any other failure, or a prompt that cannot start, is 'failed' (a short message, never a dead button).
export async function unlockApp(promptMessage: string): Promise<UnlockResult> {
  if (await dropAppLockIfNoScreenLock()) return 'lock-removed';
  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage,
      cancelLabel: t('common.cancel'),
      disableDeviceFallback: false,
    });
    if (result.success) return 'unlocked';
    if (isSilentFailure(result.error)) return 'cancelled';
  } catch {
    // the prompt could not start
  }
  return 'failed';
}

export type EnableResult = 'enabled' | 'no-passcode' | 'cancelled';

// Turning the lock on: only if the iPhone has a passcode (or biometrics), and after one
// successful authentication, so nobody locks themselves out by mistake
export async function enableAppLock(): Promise<EnableResult> {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  if (level === LocalAuthentication.SecurityLevel.NONE) return 'no-passcode';
  if (!(await authenticate(t('appLockAuth.enablePrompt')))) return 'cancelled';
  setAppLockEnabled(true);
  return 'enabled';
}

export function disableAppLock(): void {
  setAppLockEnabled(false);
}

export type UnlockMethod = 'faceId' | 'touchId' | 'biometrics' | 'passcode';

// What unlocks this iPhone, for the label of the button on the lock screen.
// Android: "face" is reported from the hardware, not from what is enrolled, so a phone with a
// face sensor but only a fingerprint set up would say "face": one neutral "fingerprint or face".
export async function unlockMethod(): Promise<UnlockMethod> {
  try {
    const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
    const enrolled = await LocalAuthentication.isEnrolledAsync();
    if (Platform.OS === 'android') return enrolled && types.length > 0 ? 'biometrics' : 'passcode';
    if (enrolled && types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) return 'faceId';
    if (enrolled && types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) return 'touchId';
  } catch {
    // fall through to the passcode
  }
  return 'passcode';
}
