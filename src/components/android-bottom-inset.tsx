import { Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

// The last child of a scroll view under a native header: on Android (edge-to-edge) the end of the
// content stays above the navigation bar. On iOS contentInsetAdjustmentBehavior="automatic" already
// does it, so nothing is drawn there.
export function AndroidBottomInset() {
  const insets = useSafeAreaInsets();
  if (Platform.OS !== 'android' || insets.bottom === 0) return null;
  return <View style={{ height: insets.bottom }} accessibilityElementsHidden importantForAccessibility="no" />;
}
