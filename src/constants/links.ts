import { Platform } from 'react-native';

// The one place for the addresses of the Sottomano site: the full privacy policy, the full terms
// of use and the support page. They open in the system browser (actions/open-web-page.ts).
export const SITE_URL = 'https://getsottomano.com/';
export const PRIVACY_URL = `${SITE_URL}privacy/`;
export const TERMS_URL = `${SITE_URL}termini/`;
export const SUPPORT_URL = `${SITE_URL}supporto/`;

// The app's page in the store, which will exist later. While it is null the app makes no promise
// about it (no link): set it here when the page is online.
const STORE_URLS: { ios: string | null; android: string | null } = { ios: null, android: null };
export const STORE_URL: string | null = Platform.OS === 'android' ? STORE_URLS.android : STORE_URLS.ios;
