import { router } from 'expo-router';
import { Icon } from '@/components/icon';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, SlideInDown } from 'react-native-reanimated';

import { useIconRow } from '@/components/icon-row';
import { LogoMark } from '@/components/logo-mark';
import { PrimaryButton } from '@/components/primary-button';
import { Text } from '@/components/text';
import { onSoftTint, type Palette, softTint } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { usePurchase } from '@/purchase/purchase-service';
import { FREE_LIMIT } from '@/settings/free-limit';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';
import { useBottomInset, useTopInset } from '@/hooks/use-bottom-inset';

const MINT_TINT = (p: Palette) => softTint(p, '#E6F7F0', '#14282A');
const MINT_INK = (p: Palette) => onSoftTint(p, '#1F7A5A', '#7FE0BC');
// What keeps working at the limit: keys of limit.stillWorks
const STILL_WORKS = ['view', 'send', 'cards', 'reminders'] as const;

// The limit panel (docs/design/ProvaFinita.dc.html), a sheet over the screen that tried to add:
// the logo, "Hai usato i 7 spazi gratuiti", what keeps working (ticks) and what doesn't (lock),
// "Sblocca senza limiti a 0,99 €" and "Più tardi". Tap outside to close.
export default function LimitPanel() {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const topInset = useTopInset(); // Android: the status bar, also when the measured inset is 0
  const bottomInset = useBottomInset(); // Android: the navigation bar, also when the measured inset is 0
  const { height } = useWindowDimensions();
  const { t } = useI18n();
  const price = usePurchase().state.price; // the store's localized price; none until loaded
  const iconRow = useIconRow(); // large text: each tick / lock above its text

  return (
    // The whole screen is the modal for VoiceOver (the screen below is not reachable); the
    // two-finger scrub closes it like "Più tardi"
    <Animated.View
      entering={FadeIn.duration(160)}
      style={styles.dim}
      accessibilityViewIsModal
      onAccessibilityEscape={() => router.back()}>
      {/* Tap outside closes; VoiceOver uses "Più tardi" */}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={() => router.back()}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
      {/* The bottom inset is on the panel, not in the scrolling text: the panel's own color stays
          behind the navigation buttons and the text scrolls above them */}
      <Animated.View
        entering={SlideInDown.duration(240)}
        style={[styles.sheet, { maxHeight: height - topInset - 12, paddingBottom: Math.max(bottomInset, 20) }]}>
        <View style={styles.grabber} />
        {/* Scrolls when the text is large and the panel taller than the screen */}
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={{ paddingBottom: 14 }}
          alwaysBounceVertical={false}
          showsVerticalScrollIndicator={false}>
          <View style={styles.logo}>
            <LogoMark size={60} radius={14} />
          </View>
          <Text style={styles.title} accessibilityRole="header">
            {t('limit.title', { count: FREE_LIMIT })}
          </Text>
          <Text style={styles.text}>{t('limit.text')}</Text>
          <View style={styles.list}>
            {STILL_WORKS.map((item) => (
              <View key={item} style={[styles.item, iconRow.row]}>
                <View style={[styles.mark, styles.markOn]} accessibilityElementsHidden>
                  <Icon name="checkmark" tintColor={MINT_INK(theme)} size={13} weight="bold" />
                </View>
                <Text style={[styles.itemText, iconRow.texts]}>{t(`limit.stillWorks.${item}`)}</Text>
              </View>
            ))}
            <View style={[styles.item, iconRow.row]}>
              <View style={[styles.mark, styles.markOff]} accessibilityElementsHidden>
                <Icon name="lock.fill" tintColor={theme.textSecondary} size={12} />
              </View>
              <Text style={[styles.itemText, iconRow.texts, styles.itemOff]}>{t('limit.blocked')}</Text>
            </View>
          </View>
          <PrimaryButton
            label={price ? t('limit.unlock', { price }) : t('limit.unlockNoPrice')}
            onPress={() => router.replace('/unlock')}
            style={styles.unlock}
          />
          <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.later}>
            <Text style={styles.laterText}>{t('limit.later')}</Text>
          </Pressable>
        </ScrollView>
      </Animated.View>
    </Animated.View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  dim: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: c.isDark ? c.scrim : 'rgba(28, 30, 70, 0.42)', // night: black 55 %
  },
  sheet: {
    paddingTop: 12,
    paddingHorizontal: 24,
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    backgroundColor: c.surface,
    boxShadow: '0 -10px 30px rgba(28, 30, 70, 0.15)',
  },
  scroll: {
    flexGrow: 0,
  },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 5,
    borderRadius: 3,
    backgroundColor: c.switchOff,
  },
  logo: {
    marginTop: 18,
    alignSelf: 'center',
    borderRadius: 14,
    boxShadow: '0 6px 10px rgba(100, 90, 235, 0.28)',
  },
  title: {
    marginTop: 14,
    fontSize: 24,
    fontFamily: FONTS.bold,
    color: c.text,
    textAlign: 'center',
  },
  text: {
    marginTop: 8,
    fontSize: 15,
    lineHeight: 22,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
    textAlign: 'center',
  },
  list: {
    marginTop: 20,
    padding: 16,
    borderRadius: 20,
    backgroundColor: c.paleLilac,
    gap: 12,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  mark: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  markOn: {
    backgroundColor: MINT_TINT(c),
  },
  markOff: {
    backgroundColor: c.elevated,
  },
  itemText: {
    flex: 1,
    fontSize: 15,
    fontFamily: FONTS.medium,
    color: c.text,
  },
  itemOff: {
    color: c.textSecondary,
  },
  unlock: {
    marginTop: 20,
  },
  later: {
    marginTop: 8,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  laterText: {
    fontSize: 15,
    fontFamily: FONTS.medium,
    color: c.accent,
  },
});
