import { router } from 'expo-router';
import { Icon } from '@/components/icon';
import { useEffect } from 'react';
import { AccessibilityInfo, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { openWebPage } from '@/actions/open-web-page';
import { LogoMark } from '@/components/logo-mark';
import { PrimaryButton } from '@/components/primary-button';
import { ProgressBar } from '@/components/progress-bar';
import { NoBreakText } from '@/components/tile-title';
import { Text } from '@/components/text';
import { WhiteCard } from '@/components/white-card';
import { PRIVACY_URL, TERMS_URL } from '@/constants/links';
import { onSoftTint, type Palette, softTint, Spacing } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { useDbQuery } from '@/hooks/use-db-query';
import { t as translate, useI18n } from '@/i18n';
import type { PurchaseState } from '@/purchase/purchase-logic';
import { buyUnlock, dismissPurchaseMessage, restorePurchase, retryPrice, startPurchases, usePurchase } from '@/purchase/purchase-service';
import { getFreeUsage } from '@/settings/free-limit';
import { useLargeText } from '@/hooks/use-large-text';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { useBottomInset, useTopInset } from '@/hooks/use-bottom-inset';
import { AndroidNavBarBackdrop, AndroidStatusBarBackdrop } from '@/components/android-bottom-inset';

const MINT_TINT = (p: Palette) => softTint(p, '#E6F7F0', '#14282A');
const MINT_INK = (p: Palette) => onSoftTint(p, '#1F7A5A', '#7FE0BC');
// Keys of unlock.benefits.<key>.title / .text
const BENEFITS = ['unlimited', 'reminders', 'offline', 'family'] as const;

// The line under the button: what is happening or what went wrong (null: nothing to say)
function purchaseMessage(state: PurchaseState): string | null {
  if (state.restoreResult === 'none') return translate('unlock.restoreNone');
  if (state.error === 'network') return translate('unlock.errorNetwork');
  if (state.error === 'unavailable' || state.status === 'unavailable') return translate('unlock.unavailable');
  if (state.error) return translate('unlock.errorOther');
  return null;
}

// The button's label: the store's localized price when loaded, else "Sblocca" alone
function buyLabel(state: PurchaseState): string {
  if (state.status === 'connecting') return translate('unlock.connecting');
  if (state.status === 'purchasing') return translate('unlock.purchasing');
  if (state.status === 'restoring') return translate('unlock.restoring');
  return state.price ? translate('unlock.buy', { price: state.price }) : translate('freeUsageCard.unlock');
}

function remainingText(remaining: number): string {
  if (remaining === 0) return translate('unlock.remainingNone');
  return translate('unlock.remaining', { count: remaining });
}

// "Sblocca" (docs/design/Sblocca.dc.html): what the free version allows, how much is used, the
// one-time purchase at the store's own price (purchase/purchase-service.ts), "Ripristina acquisto".
// Once unlocked (bought now, restored, or opened later from Impostazioni › "Versione completa"):
// the same screen as a confirmation, "Sbloccato" and what is included, with no counter, price or
// purchase button; "Fine", Termini and Privacy stay.
export default function UnlockScreen() {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const topInset = useTopInset(); // Android: the status bar, also when the measured inset is 0
  const bottomInset = useBottomInset(); // Android: the navigation bar, also when the measured inset is 0
  const large = useWindowDimensions().fontScale > 1.3; // larger text: the price goes under its texts
  const largeText = useLargeText(); // the benefits' check marks above their texts
  const { data: usage } = useDbQuery(getFreeUsage, []);
  const used = usage?.shown ?? 0; // never more than the limit ("7 di 7")
  const limit = usage?.limit ?? 7;
  const { state, unlocked } = usePurchase();
  const message = purchaseMessage(state);
  const pending = state.status === 'pending' && !unlocked;
  const priceText = state.price ?? (state.priceFailed ? t('unlock.priceMissing') : '');

  // VoiceOver / TalkBack hear what changed: unlocked, pending, a problem
  const spoken = unlocked
    ? state.restoreResult === 'restored'
      ? t('unlock.restored')
      : t('unlock.doneTitle')
    : pending
      ? t('unlock.pendingTitle')
      : message;
  useEffect(() => {
    if (spoken) AccessibilityInfo.announceForAccessibility(spoken);
  }, [spoken]);
  // Not connected at launch (offline, store busy): try again here. A message left from an earlier
  // visit is not shown again.
  useEffect(() => {
    void startPurchases();
    return () => dismissPurchaseMessage();
  }, []);

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={[styles.content, { paddingTop: Platform.OS === 'android' ? topInset + 24 : 24, paddingBottom: bottomInset + 36 }]}>
        <View style={styles.top}>
          <Pressable
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
            <Icon name="xmark" tintColor={theme.text} size={18} weight="semibold" />
          </Pressable>
        </View>

        <View style={styles.hero}>
          <View style={styles.logo} accessible accessibilityRole="image" accessibilityLabel="Sottomano" /* i18n-ignore: brand */>
            <LogoMark size={76} radius={17} />
          </View>
          <View style={styles.tag}>
            <Text style={styles.tagText}>{unlocked ? t('unlock.unlockedTag') : t('unlock.tag', { used, limit })}</Text>
          </View>
          <NoBreakText style={styles.title} accessibilityRole="header">
            {t('unlock.title')}
          </NoBreakText>
          <Text style={styles.intro}>{unlocked ? t('unlock.unlockedIntro') : t('unlock.intro', { count: limit })}</Text>
        </View>

        {/* Unlocked: the confirmation first, then what is included */}
        {unlocked && (
          <>
            <View style={[styles.notice, styles.noticeDone]} accessible accessibilityLiveRegion="polite">
              <View style={styles.noticeTitleRow}>
                <Icon name="checkmark.circle.fill" tintColor={theme.success} size={20} />
                <Text style={[styles.noticeTitle, styles.noticeTitleDone]}>{t('unlock.doneTitle')}</Text>
              </View>
              <Text style={styles.noticeText}>
                {state.restoreResult === 'restored' ? t('unlock.restored') : t('unlock.doneText')}
              </Text>
            </View>
            <Text style={styles.sectionTitle} accessibilityRole="header">
              {t('unlock.includedTitle')}
            </Text>
          </>
        )}

        <WhiteCard style={[styles.benefits, unlocked && styles.benefitsUnlocked]}>
          {BENEFITS.map((benefit) => (
            // One element for VoiceOver: "Documenti illimitati, …"
            <View
              key={benefit}
              style={[styles.benefit, largeText && styles.benefitLarge]}
              accessible
              accessibilityLabel={`${t(`unlock.benefits.${benefit}.title`)}, ${t(`unlock.benefits.${benefit}.text`)}`}>
              <View style={styles.check}>
                <Icon name="checkmark" tintColor={MINT_INK(theme)} size={13} weight="bold" />
              </View>
              <View style={[styles.benefitTexts, largeText && styles.benefitTextsLarge]}>
                <Text style={styles.benefitTitle}>{t(`unlock.benefits.${benefit}.title`)}</Text>
                <Text style={styles.benefitText}>{t(`unlock.benefits.${benefit}.text`)}</Text>
              </View>
            </View>
          ))}
        </WhiteCard>

        {/* The free version and the price: only before the unlock */}
        {!unlocked && (
          <>
            <Text style={styles.sectionTitle} accessibilityRole="header">
              {t('unlock.sectionTitle')}
            </Text>
            <WhiteCard style={styles.usage}>
              <View
                style={styles.usageRow}
                accessible
                accessibilityLabel={`${t('unlock.usageLabel')}, ${t('unlock.usageValue', { used, limit })}`}>
                <Text style={styles.usageLabel}>{t('unlock.usageLabel')}</Text>
                <Text style={styles.usageValue}>{t('unlock.usageValue', { used, limit })}</Text>
              </View>
              <View style={styles.usageBar}>
                <ProgressBar
                  share={usage?.share ?? 0}
                  height={10}
                  accessibilityLabel={t('unlock.usageA11y')}
                  max={limit}
                  now={Math.min(used, limit)}
                />
              </View>
              <Text style={styles.usageNote}>
                {remainingText(usage?.remaining ?? limit)} {t('unlock.keptNote')}
              </Text>
            </WhiteCard>

            <View
              style={[styles.price, large && styles.priceLarge]}
              accessible
              accessibilityLabel={[t('unlock.priceTitle'), priceText, t('unlock.priceText')].filter(Boolean).join(', ')}>
              <View style={styles.priceTexts}>
                <Text style={styles.priceTitle}>{t('unlock.priceTitle')}</Text>
                <Text style={styles.priceText}>{t('unlock.priceText')}</Text>
              </View>
              {state.price ? (
                <Text style={styles.priceValue}>{state.price}</Text>
              ) : state.priceFailed ? (
                <Text style={styles.priceMissing}>{priceText}</Text>
              ) : null}
            </View>
            {!state.price && state.priceFailed && (
              <View style={styles.retry}>
                <Link label={t('common.retry')} onPress={retryPrice} role="button" />
              </View>
            )}
          </>
        )}

        {unlocked ? (
          <View style={styles.buy}>
            <PrimaryButton label={t('common.done')} onPress={() => router.back()} />
          </View>
        ) : (
          <>
            {pending ? (
              <View style={styles.notice} accessible accessibilityLiveRegion="polite">
                <View style={styles.noticeTitleRow}>
                  <Icon name="clock" tintColor={theme.indigo} size={20} />
                  <Text style={styles.noticeTitle}>{t('unlock.pendingTitle')}</Text>
                </View>
                <Text style={styles.noticeText}>{t('unlock.pendingText')}</Text>
              </View>
            ) : (
              <View style={styles.buy}>
                <PrimaryButton
                  label={buyLabel(state)}
                  disabled={state.status !== 'ready'}
                  onPress={() => void buyUnlock()}
                />
              </View>
            )}
            {message && (
              <Text style={styles.message} accessibilityLiveRegion="polite" accessibilityRole="alert">
                {message}
              </Text>
            )}
            <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.free}>
              <Text style={styles.freeText}>{t('unlock.continueFree')}</Text>
            </Pressable>
          </>
        )}
        <View style={styles.links}>
          {!unlocked && (
            <Link
              label={state.status === 'restoring' ? t('unlock.restoring') : t('unlock.restore')}
              onPress={() => void restorePurchase()}
              role="button"
            />
          )}
          {/* The full terms and privacy policy on the site, in the browser */}
          <Link label={t('unlock.terms')} onPress={() => void openWebPage(TERMS_URL)} hint={t('webPage.hint')} />
          <Link label={t('unlock.privacy')} onPress={() => void openWebPage(PRIVACY_URL)} hint={t('webPage.hint')} />
        </View>
      </ScrollView>
      <AndroidNavBarBackdrop />
      <AndroidStatusBarBackdrop />
    </View>
  );
}

// role: "link" for the pages it opens, "button" for an action ("Ripristina acquisto")
function Link({
  label,
  onPress,
  role = 'link',
  hint,
}: {
  label: string;
  onPress: () => void;
  role?: 'link' | 'button';
  hint?: string;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={role}
      accessibilityHint={hint}
      hitSlop={{ top: 14, bottom: 14, left: 6, right: 6 }}>
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: c.background,
  },
  content: {
    paddingHorizontal: Spacing.side,
  },
  top: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  close: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: c.lilac,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.6,
  },
  hero: {
    alignItems: 'center',
  },
  logo: {
    borderRadius: 17,
    boxShadow: '0 6px 10px rgba(100, 90, 235, 0.28)',
  },
  tag: {
    marginTop: 16,
    minHeight: 30,
    paddingHorizontal: 12,
    borderRadius: 15,
    backgroundColor: c.lilac,
    justifyContent: 'center',
  },
  tagText: {
    color: c.indigo,
    fontSize: 12,
    fontFamily: FONTS.semiBold,
    textTransform: 'uppercase',
    letterSpacing: 0.96, // 0.08em of the design
  },
  title: {
    marginTop: 14,
    fontSize: 28,
    lineHeight: 34,
    fontFamily: FONTS.bold,
    textAlign: 'center',
    color: c.text,
  },
  intro: {
    marginTop: 10,
    fontSize: 15,
    lineHeight: 22,
    fontFamily: FONTS.regular,
    textAlign: 'center',
    color: c.textSecondary,
  },
  benefits: {
    marginTop: 22,
    padding: 18,
    gap: 14,
  },
  // Unlocked: under the "Cosa è incluso" header
  benefitsUnlocked: {
    marginTop: 12,
  },
  benefit: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  // Large text: the check mark on its own line, the texts on the whole width under it
  benefitLarge: {
    flexDirection: 'column',
    gap: 8,
  },
  benefitTextsLarge: {
    flex: 0,
    alignSelf: 'stretch',
  },
  check: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: MINT_TINT(c),
    alignItems: 'center',
    justifyContent: 'center',
  },
  benefitTexts: {
    flex: 1,
  },
  benefitTitle: {
    fontSize: 15,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  benefitText: {
    fontSize: 13,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  sectionTitle: {
    marginTop: 24,
    fontSize: 13,
    fontFamily: FONTS.regular,
    textTransform: 'uppercase',
    color: c.textSecondary,
  },
  usage: {
    marginTop: 12,
    padding: 18,
  },
  usageRow: {
    flexDirection: 'row',
    flexWrap: 'wrap', // larger text: the value goes under the label
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
  },
  usageLabel: {
    flexShrink: 1,
    fontSize: 15,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  usageValue: {
    fontSize: 15,
    fontFamily: FONTS.bold,
    color: c.indigo,
  },
  usageBar: {
    marginTop: 10,
  },
  usageNote: {
    marginTop: 10,
    fontSize: 13,
    lineHeight: 19,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  price: {
    marginTop: 14,
    padding: 20,
    borderRadius: 24,
    borderCurve: 'continuous',
    borderWidth: 2,
    borderColor: '#6D5CE6',
    backgroundColor: c.paleLilac,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  priceLarge: {
    flexDirection: 'column',
    alignItems: 'flex-start',
  },
  priceTexts: {
    flexShrink: 1,
  },
  priceTitle: {
    fontSize: 16,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  priceText: {
    fontSize: 13,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  priceValue: {
    fontSize: 30,
    fontFamily: FONTS.bold,
    color: c.indigo,
  },
  priceMissing: {
    fontSize: 15,
    fontFamily: FONTS.medium,
    color: c.textSecondary,
  },
  retry: {
    marginTop: 12,
    alignItems: 'center',
  },
  buy: {
    marginTop: 18,
  },
  notice: {
    marginTop: 18,
    padding: 16,
    borderRadius: 20,
    borderCurve: 'continuous',
    backgroundColor: c.paleLilac,
    gap: 6,
  },
  noticeDone: {
    backgroundColor: c.successBackground,
  },
  noticeTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  noticeTitle: {
    flexShrink: 1,
    fontSize: 16,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  noticeTitleDone: {
    color: c.success,
  },
  noticeText: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: FONTS.regular,
    color: c.text,
  },
  message: {
    marginTop: 12,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
    textAlign: 'center',
  },
  free: {
    marginTop: 10,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  freeText: {
    fontSize: 15,
    fontFamily: FONTS.medium,
    color: c.accent,
  },
  links: {
    marginTop: 6,
    flexDirection: 'row',
    flexWrap: 'wrap', // larger text: the links go on more lines
    justifyContent: 'center',
    columnGap: 18,
    rowGap: 14,
  },
  link: {
    fontSize: 13,
    fontFamily: FONTS.regular,
    color: c.accent,
  },
});
