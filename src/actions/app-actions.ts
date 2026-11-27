import * as StoreReview from 'expo-store-review';
import { Alert, Linking, Share } from 'react-native';

import { STORE_URL } from '@/constants/links';
import { enableAppLock } from '@/security/app-lock';
import { t } from '@/i18n';
import { systemScreen } from '@/security/system-screen';

// Actions shared by the side menu and Impostazioni

// "Valuta Sottomano": the system rating prompt when available (the system decides whether to
// show it, a few times a year); otherwise the app's page in the store once its address is set
// (constants/links.ts); otherwise a neutral message, no promise about stores or dates.
export async function rateApp(): Promise<void> {
  try {
    if (await StoreReview.hasAction()) {
      await StoreReview.requestReview();
      return;
    }
  } catch {
    // falls through
  }
  if (STORE_URL) {
    try {
      await Linking.openURL(STORE_URL);
      return;
    } catch {
      // falls through to the message
    }
  }
  Alert.alert(t('appActions.rateTitle'), t('appActions.rateMessage'));
}

// "Consiglialo a un amico": the iOS share sheet with a short text (the store link comes later)
export function recommendApp(): void {
  systemScreen(() => Share.share({ message: t('appActions.shareText') })).catch(() => undefined);
}

// "Blocca con Face ID" turned on: it needs a passcode on the iPhone
export async function turnOnAppLock(): Promise<void> {
  const result = await enableAppLock();
  if (result === 'no-passcode') {
    Alert.alert(
      t('appActions.lockUnavailableTitle'),
      t('appActions.lockUnavailableMessage'),
    );
  }
}
