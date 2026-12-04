import Constants from 'expo-constants';
import * as StoreReview from 'expo-store-review';
import { Alert, Linking, Platform, Share } from 'react-native';

import { openWebPage } from '@/actions/open-web-page';
import { STORE_URL } from '@/constants/links';
import { enableAppLock } from '@/security/app-lock';
import { t } from '@/i18n';
import { systemScreen } from '@/security/system-screen';

// Actions shared by the side menu and Impostazioni

// "Valuta Sottomano": the system rating prompt when available (the system decides whether to
// show it, a few times a year); otherwise the app's page in the store once its address is set
// (constants/links.ts); otherwise a neutral message, no promise about stores or dates.
export async function rateApp(): Promise<void> {
  // Android: the system rating prompt often shows nothing (quota, test installs), so the app's page
  // in the store app; without the store app, the same page in the browser (a failure is said there)
  const androidPackage = Constants.expoConfig?.android?.package;
  if (Platform.OS === 'android' && androidPackage) {
    try {
      await Linking.openURL(`market://details?id=${androidPackage}`);
    } catch {
      await openWebPage(`https://play.google.com/store/apps/details?id=${androidPackage}`);
    }
    return;
  }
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
