import { Platform, StyleSheet, View } from 'react-native';

import { useBottomInset, useTopInset } from '@/hooks/use-bottom-inset';
import { useTheme } from '@/hooks/use-theme';

// The last child of a scroll view under a native header: on Android (edge-to-edge) the end of the
// content stays above the navigation bar. On iOS contentInsetAdjustmentBehavior="automatic" already
// does it, so nothing is drawn there.
export function AndroidBottomInset() {
  const bottom = useBottomInset();
  if (Platform.OS !== 'android' || bottom === 0) return null;
  return <View style={{ height: bottom }} accessibilityElementsHidden importantForAccessibility="no" />;
}

// Android: the band behind the system navigation (3 buttons or the gesture line), in the page
// color, over the scrolling content. The bar is transparent (edge-to-edge, enforceContrast off), so
// without it the buttons would be drawn straight over the text and the cards scrolling under them;
// Home has its tab bar there. The last child of the screen's root view, next to its ScrollView;
// no touches, hidden from TalkBack. iOS: nothing (the home indicator floats over the content).
export function AndroidNavBarBackdrop({ color }: { color?: string }) {
  const theme = useTheme();
  const bottom = useBottomInset();
  if (Platform.OS !== 'android' || bottom === 0) return null;
  return (
    <View
      style={[styles.backdrop, { height: bottom, backgroundColor: color ?? theme.background }]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}

// Android: the band behind the status bar (clock, system icons), in the page color, over the
// scrolling content of a page that draws its own top: the content scrolls under it, never under the
// clock. The last child of the screen's root view; no touches, hidden from TalkBack. iOS: nothing
// (as it was).
export function AndroidStatusBarBackdrop({ color }: { color?: string }) {
  const theme = useTheme();
  const top = useTopInset();
  if (Platform.OS !== 'android' || top === 0) return null;
  return (
    <View
      style={[styles.statusBackdrop, { height: top, backgroundColor: color ?? theme.background }]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}

const styles = StyleSheet.create({
  statusBackdrop: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
  },
  backdrop: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
});
