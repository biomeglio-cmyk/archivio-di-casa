import type { SFSymbol } from 'expo-symbols';
import { Icon } from '@/components/icon';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, ZoomIn } from 'react-native-reanimated';

import { useIconRow } from '@/components/icon-row';
import { Text } from '@/components/text';
import { type Palette } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { useAndroidBack } from '@/hooks/use-android-back';
import { useI18n } from '@/i18n';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  title: string; // "Cancellare la categoria Bollette?"
  message: string;
  confirmLabel: string; // red button
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
  symbol?: SFSymbol; // in the soft red circle; trash by default
  children?: ReactNode; // e.g. the choices of "Cancella categoria"
};

// Delete confirmation of the design (CancellaCategoria / CancellaDocumento): dimmed page, a white
// dialog with 30pt corners, the trash in a soft red circle, title 21/700, the explanation, a full
// red button and "Annulla" on lilac. Used by transparent routes, which give the dim background.
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
  busy = false,
  symbol = 'trash',
  children,
}: Props) {
  const theme = useTheme();
  const { t } = useI18n();
  const styles = useThemedStyles(makeStyles);
  // Android back while the delete runs: ignored, so the dialog stays until it is done
  useAndroidBack(busy);
  return (
    // The outermost view is the modal one: VoiceOver never reaches the screen under the dim
    <Animated.View
      entering={FadeIn.duration(160)}
      style={styles.dim}
      accessibilityViewIsModal
      onAccessibilityEscape={onCancel}>
      {/* Tap outside cancels; VoiceOver has "Annulla" and the escape gesture instead */}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onCancel}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
      <Animated.View entering={ZoomIn.duration(180)} style={styles.dialog} accessibilityRole="alert">
        <View style={styles.icon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Icon name={symbol} tintColor={theme.error} size={26} />
        </View>
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        <Text style={styles.message}>{message}</Text>
        {children}
        <Pressable
          onPress={onConfirm}
          disabled={busy}
          accessibilityRole="button"
          accessibilityState={{ disabled: busy, busy }}
          style={({ pressed }) => [styles.confirm, (pressed || busy) && styles.pressed]}>
          <Text style={styles.confirmLabel}>{confirmLabel}</Text>
        </Pressable>
        <Pressable
          onPress={onCancel}
          accessibilityRole="button"
          style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}>
          <Text style={styles.cancelLabel}>{t('common.cancel')}</Text>
        </Pressable>
      </Animated.View>
    </Animated.View>
  );
}

type ChoiceProps = {
  label: string;
  detail: string;
  checked: boolean;
  onPress: () => void;
};

// One radio choice inside the dialog ("Spostali in Altro" / "Cancellali")
export function ConfirmChoice({ label, detail, checked, onPress }: ChoiceProps) {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const accent = '#6D5CE6';
  const iconRow = useIconRow(); // larger text: the radio above the texts
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked }}
      accessibilityLabel={`${label}. ${detail}`}
      style={[
        styles.choice,
        iconRow.row,
        {
          borderColor: checked ? accent : 'transparent',
          backgroundColor: checked ? theme.paleLilac : theme.elevated,
        },
      ]}>
      <View
        style={[styles.ring, { borderColor: checked ? accent : theme.dashed }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants">
        {checked && <View style={[styles.dot, { backgroundColor: accent }]} />}
      </View>
      <View style={[styles.choiceTexts, iconRow.texts]}>
        <Text style={styles.choiceLabel}>{label}</Text>
        <Text style={styles.choiceDetail}>{detail}</Text>
      </View>
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  dim: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    backgroundColor: c.isDark ? c.scrim : 'rgba(28, 30, 70, 0.42)', // night: black 55 %
  },
  dialog: {
    alignItems: 'center',
    paddingTop: 26,
    paddingHorizontal: 22,
    paddingBottom: 20,
    borderRadius: 30,
    borderCurve: 'continuous',
    backgroundColor: c.surface,
    boxShadow: '0 20px 50px rgba(28, 30, 70, 0.25)',
  },
  icon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: c.errorBackground,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    marginTop: 16,
    fontSize: 21,
    lineHeight: 27,
    fontFamily: FONTS.bold,
    textAlign: 'center',
    color: c.text,
  },
  message: {
    marginTop: 8,
    fontSize: 15,
    lineHeight: 22,
    fontFamily: FONTS.regular,
    textAlign: 'center',
    color: c.textOnLilac,
  },
  confirm: {
    marginTop: 18,
    alignSelf: 'stretch',
    minHeight: 54,
    borderRadius: 27,
    backgroundColor: c.destructive,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 8px 18px rgba(217, 45, 32, 0.25)',
  },
  confirmLabel: {
    color: '#FFFFFF',
    fontSize: 16,
    fontFamily: FONTS.semiBold,
  },
  cancel: {
    marginTop: 8,
    alignSelf: 'stretch',
    minHeight: 52,
    borderRadius: 26,
    backgroundColor: c.lilac,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelLabel: {
    color: c.text,
    fontSize: 16,
    fontFamily: FONTS.semiBold,
  },
  pressed: {
    opacity: 0.75,
  },
  choice: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderWidth: 2,
    borderRadius: 18,
    borderCurve: 'continuous',
  },
  ring: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  choiceTexts: {
    flex: 1,
  },
  choiceLabel: {
    fontSize: 15,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  choiceDetail: {
    fontSize: 13,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
});
