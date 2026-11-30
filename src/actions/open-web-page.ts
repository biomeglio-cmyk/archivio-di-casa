import * as Clipboard from 'expo-clipboard';
import { Alert, Linking } from 'react-native';

import { showToast } from '@/components/toast';
import { t } from '@/i18n';

// "getsottomano.com/privacy": the address as people read it, for the message below
function readableAddress(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

// A page of the Sottomano site (constants/links.ts) in the system browser. Nothing else of the app
// needs the network: offline, the browser opens and says so itself. When no browser can open it,
// a short message with the address and "Copia indirizzo".
export async function openWebPage(url: string): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert(t('webPage.failedTitle'), t('webPage.failedMessage', { address: readableAddress(url) }), [
      { text: t('common.close'), style: 'cancel' },
      {
        text: t('contact.copyAddress'),
        onPress: () => {
          void Clipboard.setStringAsync(url).then(() => showToast(t('contact.copied')));
        },
      },
    ]);
  }
}
