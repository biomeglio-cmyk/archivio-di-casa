import { Platform } from 'react-native';

// Addresses that will exist later: the full terms of use and the app's page in the store. While
// they are null the app makes no promise about them (no row, no link): set them here when the
// pages are online.
export const TERMS_URL: string | null = null;

const STORE_URLS: { ios: string | null; android: string | null } = { ios: null, android: null };
export const STORE_URL: string | null = Platform.OS === 'android' ? STORE_URLS.android : STORE_URLS.ios;
