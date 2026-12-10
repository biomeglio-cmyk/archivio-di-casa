import { Platform } from 'react-native';

// The one place for the addresses of the Sottomano site: the full privacy policy, the full terms
// of use and the support page. They open in the system browser (actions/open-web-page.ts).
export const SITE_URL = 'https://getsottomano.com/';
export const PRIVACY_URL = `${SITE_URL}privacy/`;
export const TERMS_URL = `${SITE_URL}termini/`;
export const SUPPORT_URL = `${SITE_URL}supporto/`;

// The App Store (iOS, "Valuta Sottomano"): the App Store app on "Scrivi una recensione", and the
// app's page as the fallback. The page keeps /it/: the app is on the Italian storefront only, and
// an address without the country opens the US store.
export const APP_STORE_ID = '6843998494';
export const APP_STORE_REVIEW_URL = `itms-apps://apps.apple.com/app/id${APP_STORE_ID}?action=write-review`;
export const APP_STORE_PAGE_URL = `https://apps.apple.com/it/app/sottomano/id${APP_STORE_ID}`;

// The app's page in the store, where a platform has no path of its own in rateApp (Android opens
// Google Play by its package there). While it is null the app makes no promise about it (no link).
const STORE_URLS: { ios: string | null; android: string | null } = { ios: APP_STORE_PAGE_URL, android: null };
export const STORE_URL: string | null = Platform.OS === 'android' ? STORE_URLS.android : STORE_URLS.ios;
