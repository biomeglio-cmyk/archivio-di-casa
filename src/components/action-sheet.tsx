import type { SFSymbol } from 'expo-symbols';
import { ToastSlot } from '@/components/toast';
import { Icon } from '@/components/icon';
import { useEffect, useRef } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';

import { modalAnimation, useReduceMotion } from '@/a11y/accessibility';
import { GlassFill } from '@/components/glass-fill';
import { Text } from '@/components/text';
import { type Palette } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { useI18n } from '@/i18n';
import { useLargeText } from '@/hooks/use-large-text';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { useBottomInset } from '@/hooks/use-bottom-inset';

export type SheetAction = {
  key: string;
  label: string;
  symbol?: SFSymbol; // none for plain choices (chooseAction)
  destructive?: boolean; // red on soft red (e.g. "Cancella categoria")
  selected?: boolean; // the current choice: a checkmark on the right, "selected" for VoiceOver
  onPress: () => void;
};

type Props = {
  visible: boolean;
  title: string; // "Categoria Bollette"
  subtitle?: string; // "12 documenti"
  actions: SheetAction[];
  onClose: () => void;
  onDismissed?: () => void; // after the sheet is gone (and after the chosen action ran)
};

// Bottom sheet of the design (Archivio "…"): dimmed page, white panel with 30pt top corners and a
// grabber, a title, 56-high rounded actions, "Annulla". Tap outside closes it. The chosen action
// runs after the sheet is gone, so its alerts and screens are never hidden behind it.
export function ActionSheet({ visible, title, subtitle, actions, onClose, onDismissed }: Props) {
  const theme = useTheme();
  const large = useLargeText();
  const { t } = useI18n();
  const styles = useThemedStyles(makeStyles);
  const bottomInset = useBottomInset(); // Android: the navigation bar, also when the measured inset is 0
  const pending = useRef<(() => void) | null>(null);
  const reduceMotion = useReduceMotion();
  const window = useWindowDimensions();

  function choose(action: SheetAction) {
    pending.current = action.onPress;
    onClose();
  }

  // The chosen action runs once the sheet is gone: on iOS after the slide-down (onDismiss); on
  // Android, where Modal has no onDismiss, as soon as it closes
  function dismissed() {
    const action = pending.current;
    pending.current = null;
    action?.();
    onDismissed?.();
  }
  const wasVisible = useRef(visible);
  useEffect(() => {
    if (Platform.OS !== 'ios' && wasVisible.current && !visible) dismissed();
    wasVisible.current = visible;
  });

  return (
    <Modal
      visible={visible}
      transparent
      animationType={modalAnimation(reduceMotion)}
      onRequestClose={onClose}
      onDismiss={dismissed}>
      <View style={styles.fill} accessibilityViewIsModal onAccessibilityEscape={onClose}>
        {/* Tap outside closes; VoiceOver has "Annulla" and the escape gesture instead */}
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        />
        <View style={[styles.sheet, { paddingBottom: Math.max(bottomInset, 20) + 14 }]} accessibilityRole="menu">
          <GlassFill />
          <View style={styles.grabber} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
          {subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}
          {/* Long lists (people, types) scroll inside the sheet */}
          <ScrollView style={{ maxHeight: window.height * 0.62 }} contentContainerStyle={styles.actions} bounces={false}>
            {actions.map((action) => {
              // Large text: the icon above the label, the label across the row (check under it, right)
              const color = action.destructive ? theme.error : theme.text;
              return (
                <Pressable
                  key={action.key}
                  onPress={() => choose(action)}
                  accessibilityRole="menuitem"
                  accessibilityLabel={action.label}
                  accessibilityState={action.selected === undefined ? undefined : { selected: action.selected }}
                  style={({ pressed }) => [
                    styles.action,
                    large && styles.actionLarge,
                    { backgroundColor: action.destructive ? theme.errorBackground : theme.paleLilac },
                    pressed && styles.pressed,
                  ]}>
                  {action.symbol && <Icon name={action.symbol} tintColor={color} size={20} />}
                  <Text style={[styles.actionLabel, large && styles.actionLabelLarge, { color }]}>{action.label}</Text>
                  {action.selected && (
                    <View style={large && styles.checkLarge}>
                      <Icon name="checkmark" tintColor={theme.indigo} size={17} weight="semibold" />
                    </View>
                  )}
                </Pressable>
              );
            })}
            <Pressable onPress={onClose} accessibilityRole="button" style={styles.cancel}>
              <Text style={styles.cancelLabel}>{t('common.cancel')}</Text>
            </Pressable>
          </ScrollView>
        </View>
      </View>
      {/* Android: "Copiato" and other toasts above this Modal's window */}
      <ToastSlot />
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  fill: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: c.isDark ? c.scrim : 'rgba(28, 30, 70, 0.35)', // night: black 55 %
  },
  sheet: {
    backgroundColor: c.glass ? 'transparent' : c.surface,
    ...(c.glass && { borderWidth: 1, borderBottomWidth: 0, borderColor: c.glass.border }),
    overflow: 'hidden',
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    borderCurve: 'continuous',
    paddingTop: 10,
    paddingHorizontal: 20,
    boxShadow: '0 -10px 30px rgba(28, 30, 70, 0.12)',
  },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 5,
    borderRadius: 3,
    backgroundColor: c.switchOff,
  },
  title: {
    marginTop: 18,
    marginHorizontal: 4,
    fontSize: 18,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  subtitle: {
    marginTop: 2,
    marginHorizontal: 4,
    fontSize: 14,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  actions: {
    marginTop: 16,
    gap: 8,
  },
  action: {
    minHeight: 56,
    borderRadius: 18,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  actionLabel: {
    flex: 1,
    fontSize: 16,
    fontFamily: FONTS.medium,
  },
  actionLarge: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 6,
  },
  actionLabelLarge: {
    flex: 0,
    alignSelf: 'stretch',
  },
  checkLarge: {
    alignSelf: 'flex-end',
  },
  pressed: {
    opacity: 0.7,
  },
  cancel: {
    marginTop: 4,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelLabel: {
    fontSize: 16,
    fontFamily: FONTS.semiBold,
    color: c.indigo,
  },
});
