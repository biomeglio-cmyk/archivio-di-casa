import { Platform } from 'react-native';
import { initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';

// The bottom safe area of a page without a tab bar: the end of its scrolling column, its bars and
// buttons stay above the system navigation. On Android (edge-to-edge) the inset measured for a
// modal or full-screen screen can arrive as 0, and the content then ends under the navigation
// buttons: there the larger of the measured inset and the one of the window at launch (the
// navigation bar, 3 buttons or the gesture line). iOS: the measured inset, as it was.
export function useBottomInset(): number {
  const insets = useSafeAreaInsets();
  if (Platform.OS !== 'android') return insets.bottom;
  return Math.max(insets.bottom, initialWindowMetrics?.insets.bottom ?? 0);
}

// The top safe area of a page that draws its own top (no native header), same reason: on Android
// a modal or full-screen screen can measure 0 and its content then starts under the clock and the
// system icons; there the larger of the measured inset and the status bar at launch. iOS: as it was.
export function useTopInset(): number {
  const insets = useSafeAreaInsets();
  if (Platform.OS !== 'android') return insets.top;
  return Math.max(insets.top, initialWindowMetrics?.insets.top ?? 0);
}
