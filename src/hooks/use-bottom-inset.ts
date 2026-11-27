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

// Android: the highest detent of a form sheet that stops under the status bar instead of sliding
// its content under the clock (a share of the window height, as sheetAllowedDetents wants it).
// iOS: the full height, as it was (the system keeps a sheet below the status bar).
export function topSheetDetent(): number {
  if (Platform.OS !== 'android' || !initialWindowMetrics) return 1;
  const { frame, insets } = initialWindowMetrics;
  if (frame.height <= 0 || insets.top <= 0) return 1;
  return Math.floor(((frame.height - insets.top) / frame.height) * 1000) / 1000;
}
