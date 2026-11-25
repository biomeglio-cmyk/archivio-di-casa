import * as Clipboard from 'expo-clipboard';
import { AppState, Platform } from 'react-native';

// Copy of a Password value: on this device only, and gone from the clipboard after 60 s.
// - iOS: the system does it (localOnly: no Universal Clipboard; expiresAt).
// - Android: marked sensitive (Android 13+ shows dots instead of the password in its clipboard
//   preview), then cleared by us after 60 s, if the clipboard still holds our copy. JS timers
//   don't run in the background, so the check runs again when the app comes back. If Android
//   ends the app meanwhile, Android 13+ still clears the clipboard by itself after a while.
export const CLIPBOARD_SECONDS = 60;

let pending: { value: string; until: number } | null = null; // in memory only, never stored
let timer: ReturnType<typeof setTimeout> | null = null;

async function clearIfDue(): Promise<void> {
  if (!pending || Date.now() < pending.until) return;
  const { value } = pending;
  pending = null;
  if (timer) clearTimeout(timer);
  timer = null;
  try {
    // Only our own copy: something the user copied afterwards stays
    if ((await Clipboard.getStringAsync()) === value) await Clipboard.setStringAsync('');
  } catch {
    // clipboard not available right now: nothing else to do
  }
}

if (Platform.OS === 'android') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') void clearIfDue();
  });
}

export async function copyPassword(value: string): Promise<void> {
  if (Platform.OS !== 'android') {
    await Clipboard.setStringAsync(value, {
      ios: { localOnly: true, expiresAt: new Date(Date.now() + CLIPBOARD_SECONDS * 1000) },
    });
    return;
  }
  await Clipboard.setStringAsync(value, { android: { isSensitive: true } });
  pending = { value, until: Date.now() + CLIPBOARD_SECONDS * 1000 };
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void clearIfDue(), CLIPBOARD_SECONDS * 1000 + 100);
}
