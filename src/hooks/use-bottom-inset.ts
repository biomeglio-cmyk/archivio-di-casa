import { Platform } from 'react-native';
import { initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';

// The bottom safe area of a full-screen page (Visualizza, the cameras), whose bars float over the
// content. On Android (edge-to-edge) the inset measured for a full-screen modal screen can arrive
// as 0, and the bars then sit under the navigation buttons: there the larger of the measured inset
// and the one of the window at launch (the navigation bar). iOS: the measured inset, as it was.
export function useBottomInset(): number {
  const insets = useSafeAreaInsets();
  if (Platform.OS !== 'android') return insets.bottom;
  return Math.max(insets.bottom, initialWindowMetrics?.insets.bottom ?? 0);
}
