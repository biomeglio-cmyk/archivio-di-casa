import { useEffect, useState, useSyncExternalStore } from 'react';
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
// above everything (sheets and modals too), read by VoiceOver/TalkBack. Unlike a second Alert it
// can't be presented over an Alert that is still closing.
// - iOS: <ToastHost /> draws it in its own window (FullWindowOverlay), above sheets and modals.
// - Android: there is no such window, and every RN Modal (choice sheet, quick menu, barcode,
//   camera…) is a window of its own above the app. So each Modal holds a <ToastSlot />, and the
//   toast is drawn in the topmost open one; with no Modal open, <ToastHost /> draws it over the app.
const SHOW_MS = 1600;

type ToastState = { message: string | null; shownAt: number };
let state: ToastState = { message: null, shownAt: 0 };
let timer: ReturnType<typeof setTimeout> | null = null;
let slots: number[] = []; // Android: open Modals holding a slot, the last one on top
let nextSlot = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function showToast(message: string): void {
  state = { message, shownAt: Date.now() };
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    state = { message: null, shownAt: state.shownAt };
    emit();
  }, SHOW_MS);
  emit();
  announce(message);
}

function useToastState(): ToastState {
  return useSyncExternalStore(subscribe, () => state);
}

function useTopSlot(): number | null {
  return useSyncExternalStore(subscribe, () => (slots.length > 0 ? slots[slots.length - 1] : null));
}

// Over the app (iOS: above everything)
export function ToastHost() {
  const toast = useToastState();
  const top = useTopSlot();
  if (!toast.message) return null;
  if (Platform.OS === 'android' && top !== null) return null; // drawn in the topmost Modal instead
  return (
    <Overlay>
      <ToastPill message={toast.message} shownAt={toast.shownAt} />
    </Overlay>
  );
}

// Android: put one inside every RN Modal; iOS: draws nothing (the host is above every window)
export function ToastSlot() {
  const [id] = useState(() => ++nextSlot);
  const toast = useToastState();
  const top = useTopSlot();
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    slots = [...slots, id];
    emit();
    return () => {
      slots = slots.filter((slot) => slot !== id);
      emit();
    };
  }, [id]);
  if (Platform.OS !== 'android' || top !== id || !toast.message) return null;
  return (
    <View style={[StyleSheet.absoluteFill, overlayStyles.android]} pointerEvents="none">
      <ToastPill message={toast.message} shownAt={toast.shownAt} />
    </View>
  );
}

function ToastPill({ message, shownAt }: { message: string; shownAt: number }) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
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
  );
}

// What lifts the toast above the app: its own window on iOS (FullWindowOverlay, above sheets and
// modals). On Android an absolute overlay drawn last over the app (Modals have their own slot).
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
