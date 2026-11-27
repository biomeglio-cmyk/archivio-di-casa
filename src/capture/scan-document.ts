import { CameraView } from 'expo-camera';
import Storage from 'expo-sqlite/kv-store';
import { Alert } from 'react-native';

import { t } from '@/i18n';
import { systemScreen } from '@/security/system-screen';

// iOS document scanner (VisionKit, the same as Note and WhatsApp): finds the edges of the paper,
// straightens it and lets the user shoot several pages. Pages arrive as JPEGs in the cache;
// they are copied into documents/ only when the document is saved, like the camera photos.

// 'cancelled' = the user tapped Annulla: go back where they were, open nothing else.
// 'unavailable' = no scanner here (simulator, old device, or the call failed): use the app camera
export type ScanResult = { pages: string[] } | 'cancelled' | 'unavailable';

const PAGE_QUALITY = 0.85; // documents: same as the photos chosen from the library

export function isScannerAvailable(): boolean {
  // Read defensively: on a native side without the scanner the property is simply missing
  return CameraView.isDocumentScannerAvailable === true && typeof CameraView.scanDocumentAsync === 'function';
}

// Cards: small on the page, so every detail counts (logo, number)
export const CARD_QUALITY = 1;

const TIPS = {
  // The iOS scanner keeps going page after page, but that isn't obvious
  document: {
    key: 'scanner.tipShown',
    textKey: 'documentTip',
  },
  // The scanner "enhances" a card like paper (yellowish); its filter button has "Foto"
  card: {
    key: 'scanner.cardTipShown',
    textKey: 'cardTip',
  },
} as const;

// Shown once, the first time the scanner opens for that kind
function showTipOnce(kind: keyof typeof TIPS): Promise<void> {
  const tip = TIPS[kind];
  if (Storage.getItemSync(tip.key) === '1') return Promise.resolve();
  Storage.setItemSync(tip.key, '1');
  return new Promise((resolve) => {
    Alert.alert(
      t(`scanDocument.${tip.textKey}.title`),
      t(`scanDocument.${tip.textKey}.text`),
      [{ text: t('scanDocument.gotIt'), onPress: () => resolve() }],
      { cancelable: false },
    );
  });
}

let scanning = false; // a scanner is open (or opening)

// `tip`: 'document' (multi-page), 'card' (true colors) or false (none)
export async function scanDocument({
  tip = 'document',
  quality = PAGE_QUALITY,
}: { tip?: keyof typeof TIPS | false; quality?: number } = {}): Promise<ScanResult> {
  if (!isScannerAvailable()) return 'unavailable';
  // One scan at a time: a second tap (Scansiona, Tessera, Menu) while the scanner is opening did
  // reach iOS, which refuses it ("already in progress"); taken as 'unavailable', it replaced the
  // screen with the app camera, closing the scanner without an answer, and the native side then
  // refused every scan until the app was restarted. The second tap now does nothing.
  if (scanning) return 'cancelled';
  scanning = true;
  try {
    if (tip) await showTipOnce(tip);
    const result = await systemScreen(() => CameraView.scanDocumentAsync({ quality }));
    if (!result || result.pages.length === 0) return 'cancelled';
    return { pages: result.pages };
  } catch (error) {
    if (String(error).includes('already in progress')) return 'cancelled';
    // On iOS a missing scanner throws instead of returning null: the camera takes over
    return 'unavailable';
  } finally {
    scanning = false;
  }
}
