import { useEffect, useState } from 'react';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FullWindowOverlay } from 'react-native-screens';
import { Icon } from '@/components/icon';

import { announce } from '@/a11y/accessibility';
import { Text } from '@/components/text';
import { type Palette, Radius } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';

// A short confirmation that blocks nothing ("Indirizzo copiato"): a pill near the bottom, for 1.6 s,
// above everything (sheets and modals too: FullWindowOverlay), read by VoiceOver. Unlike a second
// Alert it can't be presented over an Alert that is still closing.
const SHOW_MS = 1600;

let show: ((message: string) => void) | null = null;

export function showToast(message: string): void {
  if (show) show(message);
  announce(message);
}

export function ToastHost() {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [message, setMessage] = useState<string | null>(null);
  const [shownAt, setShownAt] = useState(0);

  useEffect(() => {
    show = (next) => {
      setMessage(next);
      setShownAt(Date.now());
    };
    return () => {
      show = null;
    };
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [message, shownAt]);

  if (!message) return null;
  return (
    <Overlay>
      <View style={[styles.place, { bottom: insets.bottom + 96 }]} pointerEvents="none">
        <Animated.View
          key={shownAt}
          entering={FadeIn.duration(150)}
          exiting={FadeOut.duration(200)}
          style={styles.pill}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants">
          <Icon name="checkmark.circle.fill" tintColor={theme.success} size={18} />
          <Text style={styles.text}>{message}</Text>
        </Animated.View>
      </View>
    </Overlay>
  );
}

// What lifts the toast above everything: its own window on iOS (FullWindowOverlay, above sheets
// and modals). On Android FullWindowOverlay is a plain View laid out after the Stack, so the toast
// covers the whole app instead (absolute, never touchable, drawn last). It can't rise above an RN
// Modal there: a Modal is a separate window (dialog) on top of the app's.
function Overlay({ children }: Pick<ViewProps, 'children'>) {
  if (Platform.OS === 'ios') return <FullWindowOverlay>{children}</FullWindowOverlay>;
  return (
    <View style={[StyleSheet.absoluteFill, overlayStyles.android]} pointerEvents="none">
      {children}
    </View>
  );
}

const overlayStyles = StyleSheet.create({
  android: {
    zIndex: 1000,
    elevation: 1000,
  },
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    place: {
      position: 'absolute',
      left: 22,
      right: 22,
      alignItems: 'center',
    },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      maxWidth: '100%',
      paddingVertical: 10,
      paddingHorizontal: 16,
      borderRadius: Radius.pill,
      backgroundColor: c.isDark ? '#2A2C48' : '#1C1E2E',
      boxShadow: '0 8px 20px rgba(0, 0, 0, 0.25)',
    },
    text: {
      flexShrink: 1,
      fontSize: 15,
      fontFamily: FONTS.semiBold,
      color: '#FFFFFF',
    },
  });
