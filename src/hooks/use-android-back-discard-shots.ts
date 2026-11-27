import { Alert } from 'react-native';

import { useAndroidBack } from '@/hooks/use-android-back';
import { t } from '@/i18n';

// Android: back in a camera with shots not saved yet asks first ("Scartare le foto scattate?");
// "Scarta" runs `leave`. With no shots, back leaves as usual. iOS: nothing (no system back).
export function useAndroidBackDiscardShots(hasShots: boolean, leave: () => void): void {
  useAndroidBack(hasShots, () => {
    Alert.alert(t('cameraCapture.discardShots.title'), t('cameraCapture.discardShots.message'), [
      { text: t('cameraCapture.discardShots.keep'), style: 'cancel' },
      { text: t('cameraCapture.discardShots.discard'), style: 'destructive', onPress: leave },
    ]);
    return true;
  });
}
