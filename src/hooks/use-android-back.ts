import { useEffect, useEffectEvent } from 'react';
import { BackHandler, Platform } from 'react-native';

/**
 * Android only: the system back (button or gesture) runs `onBack` first while `enabled`.
 * `onBack` returns true when it handled back (nothing else happens), false to let it go on
 * (the screen is popped as usual). Listeners run last-registered first, so a screen's own handler
 * comes before the navigator's. Does nothing on iOS, which has no system back.
 */
export function useAndroidBack(enabled: boolean, onBack: () => boolean = () => true) {
  const handle = useEffectEvent(onBack);
  useEffect(() => {
    if (Platform.OS !== 'android' || !enabled) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => handle());
    return () => subscription.remove();
  }, [enabled]);
}
