import Constants from 'expo-constants';
import * as StoreReview from 'expo-store-review';
import { Alert, Linking, Platform, Share } from 'react-native';

import { openWebPage } from '@/actions/open-web-page';
import { APP_STORE_PAGE_URL, APP_STORE_REVIEW_URL, SITE_URL, STORE_URL } from '@/constants/links';
import { enableAppLock } from '@/security/app-lock';
import { t } from '@/i18n';
import { systemScreen } from '@/security/system-screen';

// Actions shared by the side menu and Impostazioni

// "Valuta Sottomano": Android and iOS open the store app (below). Elsewhere the system rating
// prompt when available (the system decides whether to show it, a few times a year); otherwise
// the app's page in the store if its address is set (constants/links.ts); otherwise a neutral
// message, no promise about stores or dates.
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
  // iOS: the system rating prompt often shows nothing (a few times a year, never again after a
  // rating) and can't say so, so the App Store app itself, on "Scrivi una recensione"; then the
  // app's page (App Store app or Safari); when neither opens, the message with "Copia indirizzo"
  if (Platform.OS === 'ios') {
    try {
      await Linking.openURL(APP_STORE_REVIEW_URL);
    } catch {
      await openWebPage(APP_STORE_PAGE_URL);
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

// "Consiglialo a un amico": the system share sheet with a short text and, on its own line, the
// Sottomano site (constants/links.ts), the same on iOS and Android
export function recommendApp(): void {
  systemScreen(() => Share.share({ message: `${t('appActions.shareText')}\n${SITE_URL}` })).catch(() => undefined);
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
