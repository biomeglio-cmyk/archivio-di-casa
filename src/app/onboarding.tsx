import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import type { SFSymbol } from 'expo-symbols';
import { Icon } from '@/components/icon';
import { useRef, useState, type ComponentType, type ReactNode } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';

import { announce, useReduceMotion } from '@/a11y/accessibility';
import { useIconRow } from '@/components/icon-row';
import { LogoMark } from '@/components/logo-mark';
import { PrimaryButton } from '@/components/primary-button';
import { NoBreakText } from '@/components/tile-title';
import { Text } from '@/components/text';
import { GRADIENT_END, GRADIENT_START } from '@/constants/brand';
import { type Palette } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { hasSeenOnboarding, markOnboardingSeen } from '@/onboarding/onboarding-flag';
import { useAndroidBack } from '@/hooks/use-android-back';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';
import { capitalize } from '@/utils/dates';
import { monthName } from '@/i18n/format';
import { useBottomInset, useTopInset } from '@/hooks/use-bottom-inset';

const ART_WIDTH = 338; // the illustration box of the design (390 - 2 × 26)
const ART_HEIGHT = 380;
const SIDE = 26;

// id: the texts are onboarding.pages.<id>.title / .text (/ .info)
// art: a component, always rendered as <Art /> (never called as a function: its hooks are its own)
type Page = { id: 'welcome' | 'scan' | 'deadlines' | 'cards'; art: ComponentType; info?: boolean };

const PAGES: Page[] = [
  { id: 'welcome', art: WelcomeArt, info: true },
  { id: 'scan', art: ScanArt },
  { id: 'deadlines', art: DeadlineArt },
  { id: 'cards', art: CardsArt },
];

// "Benvenuto" 1–4 (docs/design/Benvenuto*.dc.html), first launch only (and again from Aiuto):
// "Salta" at the top right (not on the last page), the illustration, the title and the text, the
// page dots, "Avanti" / "Inizia". Swiping works too. Our extra: "Ripristina da un backup" for who
// already has one (it opens Backup and its file picker).
export default function OnboardingScreen() {
  const styles = useThemedStyles(makeStyles);
  const { width } = useWindowDimensions();
  const topInset = useTopInset(); // Android: the status bar, also when the measured inset is 0
  const bottomInset = useBottomInset(); // Android: the navigation bar, also when the measured inset is 0
  const { t } = useI18n();
  const reduceMotion = useReduceMotion();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [page, setPage] = useState(0);
  const last = page === PAGES.length - 1;
  const scale = Math.min(1, (width - SIDE * 2) / ART_WIDTH);

  function close() {
    markOnboardingSeen();
    router.back();
  }

  function restore() {
    markOnboardingSeen();
    router.replace({ pathname: '/backup', params: { action: 'restore' } });
  }

  // Android back (button or gesture) never skips the welcome without a word: it goes to the
  // previous page; on the first page it leaves the app on the first launch (the welcome comes
  // back next time, as it was not seen), and simply closes it when opened again from the menu
  const [firstLaunch] = useState(() => !hasSeenOnboarding());
  useAndroidBack(true, () => {
    if (page > 0) {
      scrollRef.current?.scrollTo({ x: (page - 1) * width, animated: !reduceMotion });
      setPage(page - 1);
      return true;
    }
    if (firstLaunch) {
      BackHandler.exitApp();
      return true;
    }
    return false;
  });

  function next() {
    if (last) {
      close();
      return;
    }
    scrollRef.current?.scrollTo({ x: (page + 1) * width, animated: !reduceMotion });
    setPage(page + 1);
    // VoiceOver stays on "Avanti": it hears which page came in
    announce(
      t('a11y.onboarding.pageChanged', {
        page: page + 2,
        total: PAGES.length,
        title: t(`onboarding.pages.${PAGES[page + 1].id}.title`),
      }),
    );
  }

  return (
    <View style={[styles.screen, { paddingTop: topInset + 12, paddingBottom: bottomInset + 16 }]}>
      <View style={styles.topBar}>
        {!last && (
          <Pressable onPress={close} hitSlop={12} accessibilityRole="button" style={styles.skipButton}>
            <Text style={styles.skip}>{t('onboarding.skip')}</Text>
          </Pressable>
        )}
      </View>

      <ScrollView
        ref={scrollRef}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / width))}
        style={styles.pager}>
        {PAGES.map((p, index) => (
          <OnboardingPage key={p.id} page={p} index={index} active={index === page} width={width} scale={scale} />
        ))}
      </ScrollView>

      <View style={styles.footer}>
        <PrimaryButton label={last ? t('onboarding.start') : t('common.next')} onPress={next} />
        {(page === 0 || last) && (
          <Pressable onPress={restore} accessibilityRole="button" hitSlop={8} style={styles.restore}>
            <Text style={styles.restoreText}>{t('onboarding.restore')}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

// One page of the pager: illustration, title, text, (info), dots. A real component, so the hooks of
// the illustration belong to it and run in the same order on every render.
// Only the page on screen is read by VoiceOver: the others are hidden until they scroll in.
function OnboardingPage({ page: p, index, active, width, scale }: {
  page: Page;
  index: number;
  active: boolean;
  width: number;
  scale: number;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const iconRow = useIconRow(); // large text: the info box's shield above its text
  const Art = p.art;
  return (
    <ScrollView
      style={{ width }}
      contentContainerStyle={styles.page}
      showsVerticalScrollIndicator={false}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}>
      <View style={{ height: ART_HEIGHT * scale, alignItems: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={[styles.art, { transform: [{ scale }], marginTop: (ART_HEIGHT * (scale - 1)) / 2 }]}>
          <Art />
        </View>
      </View>
      <NoBreakText style={[styles.title, index === 0 && styles.titleFirst]} accessibilityRole="header">
        {t(`onboarding.pages.${p.id}.title`)}
      </NoBreakText>
      <Text style={styles.text}>{t(`onboarding.pages.${p.id}.text`)}</Text>
      {p.info && (
        <View style={[styles.info, iconRow.row]}>
          <Icon name="lock.shield" tintColor={theme.indigo} size={22} accessibilityElementsHidden />
          <Text style={[styles.infoText, iconRow.texts]}>{t(`onboarding.pages.${p.id}.info`)}</Text>
        </View>
      )}
      <View style={styles.dots} accessible accessibilityLabel={t('onboarding.pageOf', { page: index + 1, total: PAGES.length })}>
        {PAGES.map((other, dot) => (
          <View key={other.id} style={[styles.dot, dot === index && styles.dotActive]} />
        ))}
      </View>
    </ScrollView>
  );
}

// ——— Illustrations (338 × 380, scaled to the screen) ———

function Circle({ color }: { color: string }) {
  const styles = useThemedStyles(makeStyles);
  return <View style={[styles.circle, { backgroundColor: color }]} />;
}

// A gradient shape: the outer view carries place, size, rotation and shadow; the gradient is drawn
// in a clip with the same corner radius (overflow hidden), so on iOS it is always rounded, also
// next to a shadow
function Gradient({ colors, style, children }: { colors: readonly [string, string]; style: object; children?: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  const flat = StyleSheet.flatten(style) as { borderRadius?: number };
  const clip = { borderRadius: flat.borderRadius ?? 0 };
  return (
    <View style={style}>
      <View style={[StyleSheet.absoluteFill, styles.clip, clip]} pointerEvents="none">
        <LinearGradient colors={colors} start={GRADIENT_START} end={GRADIENT_END} style={StyleSheet.absoluteFill} />
      </View>
      {children}
    </View>
  );
}

function MiniTile({ name, symbol, colors, shadow, left, top, rotate }: {
  name: string;
  symbol: SFSymbol;
  colors: readonly [string, string];
  shadow: string;
  left: number;
  top: number;
  rotate: string;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    // Outer view: place, rotation and colored shadow; inner view: the rounded clip of the gradient
    <View style={[styles.miniTile, { left, top, transform: [{ rotate }], boxShadow: `0 14px 26px rgba(${shadow}, 0.28)` }]}>
      <View style={styles.miniTileClip}>
        <Gradient colors={colors} style={StyleSheet.absoluteFill} />
        <Icon name={symbol} tintColor="#FFFFFF" size={24} />
        <Text style={styles.miniTileName} allowFontScaling={false}>{name}</Text>
      </View>
    </View>
  );
}

function WelcomeArt() {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  return (
    <>
      <Circle color={theme.lilac} />
      <MiniTile name={t('onboarding.art.bills')} symbol="bolt" colors={['#FFA36E', '#F5824A']} shadow="245, 130, 74" left={28} top={46} rotate="-8deg" />
      <MiniTile name={t('onboarding.art.cards')} symbol="creditcard" colors={['#6FD3AE', '#45B68E']} shadow="69, 182, 142" left={182} top={24} rotate="7deg" />
      <MiniTile name={t('onboarding.art.health')} symbol="heart" colors={['#F79BBA', '#EE7499']} shadow="238, 116, 153" left={196} top={214} rotate="-6deg" />
      <MiniTile name={t('onboarding.art.car')} symbol="car" colors={['#86B4F7', '#6494EE']} shadow="100, 148, 238" left={38} top={232} rotate="5deg" />
      <View style={styles.centerLogo}>
        <LogoMark size={88} radius={22} />
      </View>
      <View style={styles.bubble}>
        <Icon name="wifi.slash" tintColor={theme.indigo} size={20} />
      </View>
    </>
  );
}

function Paper({ left, top, rotate, accent, shadow, highlight = false }: {
  left: number;
  top: number;
  rotate: string;
  accent: string;
  shadow: string;
  highlight?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={[styles.paper, { left, top, transform: [{ rotate }], boxShadow: shadow }]}>
      <View style={[styles.bar, { width: 50, height: 9, backgroundColor: accent }]} />
      <View style={[styles.bar, { width: 96, backgroundColor: '#E6E8F0' }]} />
      <View style={[styles.bar, { width: 80, backgroundColor: '#E6E8F0' }]} />
      {highlight && (
        <View style={styles.amountBox}>
          <View style={[styles.bar, { width: 40, height: 5, backgroundColor: '#FFC9A8' }]} />
          <View style={[styles.bar, { width: 64, height: 10, backgroundColor: '#F5824A' }]} />
        </View>
      )}
      <View style={[styles.bar, { width: 104, backgroundColor: '#EEF0F5' }]} />
      {!highlight && <View style={[styles.bar, { width: 70, backgroundColor: '#EEF0F5' }]} />}
    </View>
  );
}

function ScanArt() {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  return (
    <>
      <Circle color={theme.lilac} />
      <Paper left={92} top={70} rotate="-8deg" accent="#6FD3AE" shadow="0 12px 26px rgba(28, 30, 70, 0.12)" />
      <Paper left={124} top={86} rotate="4deg" accent="#FFA36E" shadow="0 14px 30px rgba(28, 30, 70, 0.16)" highlight />
      <View style={styles.scanFrame} />
      <Gradient colors={theme.gradient} style={styles.cameraBadge}>
        <Icon name="camera" tintColor="#FFFFFF" size={26} />
      </Gradient>
      <View style={styles.pdfPill}>
        <Gradient colors={['#F79BBA', '#EE7499']} style={styles.pdfIcon}>
          <Icon name="doc.fill" tintColor="#FFFFFF" size={14} />
        </Gradient>
        <View>
          <Text style={styles.pdfTitle} allowFontScaling={false}>{t('onboarding.art.pdfReady')}</Text>
          <Text style={styles.pdfSize} allowFontScaling={false}>980 KB</Text>{/* i18n-ignore: illustration size */}
        </View>
      </View>
    </>
  );
}

function DeadlineArt() {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const days = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
  return (
    <>
      <Circle color={theme.isDark ? '#2A1E24' : '#FFF0E7'} />
      <View style={styles.miniCalendar}>
        <View style={styles.calendarHead}>
          <Text style={styles.calendarMonth} allowFontScaling={false}>{capitalize(monthName(10))}</Text>
          <Text style={styles.calendarYear} allowFontScaling={false}>2026</Text>
        </View>
        <View style={styles.calendarGrid}>
          {days.map((day) =>
            day === 14 ? (
              <Gradient key={day} colors={theme.gradient} style={styles.calendarDay}>
                <Text style={[styles.calendarNumber, styles.calendarChosen]} allowFontScaling={false}>{day}</Text>
              </Gradient>
            ) : (
              <View key={day} style={styles.calendarDay}>
                <Text style={styles.calendarNumber} allowFontScaling={false}>{day}</Text>
              </View>
            ),
          )}
        </View>
      </View>
      <View style={styles.reminder}>
        <Gradient colors={['#FFA36E', '#F5824A']} style={styles.reminderIcon}>
          <Icon name="bolt" tintColor="#FFFFFF" size={18} />
        </Gradient>
        <View>
          <Text style={styles.reminderTitle} allowFontScaling={false}>{t('onboarding.art.billTitle')}</Text>
          <Text style={styles.reminderText} allowFontScaling={false}>{t('onboarding.art.billExpires')}</Text>
        </View>
      </View>
      <Gradient colors={theme.gradient} style={styles.bellBadge}>
        <Icon name="bell" tintColor="#FFFFFF" size={24} />
        <View style={styles.redDot} />
      </Gradient>
    </>
  );
}

function WalletCard({ name, colors, accent, left, top, rotate }: {
  name: string;
  colors: readonly [string, string];
  accent: string;
  left: number;
  top: number;
  rotate: string;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    // Outer view: place, rotation and shadow; inner view: the rounded clip of gradient and circles
    <View style={[styles.wallet, { left, top, transform: [{ rotate }] }]}>
      <View style={styles.walletClip}>
        <Gradient colors={colors} style={StyleSheet.absoluteFill} />
        <View style={styles.walletCircleTop} />
        <View style={[styles.walletCircleBottom, { backgroundColor: accent }]} />
        <Text style={styles.walletName} allowFontScaling={false}>{name}</Text>
        <View style={styles.walletCode}>
          {Array.from({ length: 34 }, (_, i) => (
            <View key={i} style={[styles.walletBar, { width: i % 3 === 0 ? 3 : 2 }]} />
          ))}
        </View>
      </View>
    </View>
  );
}

function CardsArt() {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  return (
    <>
      <Circle color={theme.isDark ? '#14282A' : '#E6F7F0'} />
      <WalletCard name={t('onboarding.art.gym')} colors={['#FF6F9B', '#E8457A']} accent="#FFD27A" left={40} top={60} rotate="-10deg" />
      <WalletCard name={t('onboarding.art.library')} colors={theme.gradient} accent="#FF9A70" left={70} top={120} rotate="-2deg" />
      <WalletCard name={t('onboarding.art.supermarket')} colors={['#2ECC9A', '#13A37B']} accent="#F5CB6B" left={96} top={186} rotate="7deg" />
      <Gradient colors={theme.gradient} style={styles.scanBadge}>
        <Icon name="barcode.viewfinder" tintColor="#FFFFFF" size={26} />
      </Gradient>
    </>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: c.background,
  },
  topBar: {
    minHeight: 44,
    paddingHorizontal: SIDE,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  skipButton: {
    minHeight: 44,
    justifyContent: 'center',
  },
  skip: {
    fontSize: 15,
    fontFamily: FONTS.medium,
    color: c.textSecondary,
  },
  pager: {
    flex: 1,
  },
  page: {
    paddingHorizontal: SIDE,
    paddingTop: 4,
    paddingBottom: 12,
  },
  art: {
    width: ART_WIDTH,
    height: ART_HEIGHT,
  },
  title: {
    marginTop: 18,
    fontSize: 30,
    lineHeight: 36,
    fontFamily: FONTS.bold,
    color: c.text,
  },
  titleFirst: {
    fontSize: 27,
    lineHeight: 33,
  },
  text: {
    marginTop: 12,
    fontSize: 16,
    lineHeight: 24,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  info: {
    marginTop: 18,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 18,
    backgroundColor: c.paleLilac,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  infoText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: FONTS.medium,
    color: c.text,
  },
  dots: {
    marginTop: 22,
    flexDirection: 'row',
    gap: 6,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: c.switchOff,
  },
  dotActive: {
    width: 22,
    backgroundColor: c.indigo,
  },
  footer: {
    paddingHorizontal: SIDE,
    paddingTop: 12,
  },
  restore: {
    marginTop: 12,
    alignSelf: 'center',
    minHeight: 32,
    justifyContent: 'center',
  },
  restoreText: {
    fontSize: 15,
    fontFamily: FONTS.semiBold,
    color: c.accent,
  },
  // Illustrations
  clip: {
    overflow: 'hidden',
    borderCurve: 'continuous',
  },
  circle: {
    position: 'absolute',
    left: ART_WIDTH / 2 - 150,
    top: ART_HEIGHT / 2 - 150,
    width: 300,
    height: 300,
    borderRadius: 150,
  },
  miniTile: {
    position: 'absolute',
    width: 132,
    height: 112,
    borderRadius: 24,
    borderCurve: 'continuous',
  },
  miniTileClip: {
    flex: 1,
    padding: 14,
    borderRadius: 24,
    borderCurve: 'continuous',
    overflow: 'hidden',
    justifyContent: 'space-between',
  },
  miniTileName: {
    color: '#FFFFFF',
    fontSize: 15,
    fontFamily: FONTS.semiBold,
  },
  centerLogo: {
    position: 'absolute',
    left: ART_WIDTH / 2 - 44,
    top: ART_HEIGHT / 2 - 44,
    borderRadius: 22,
    boxShadow: '0 14px 28px rgba(100, 90, 235, 0.35)',
  },
  bubble: {
    position: 'absolute',
    right: 22,
    top: 168,
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: c.surface, // themed: the indigo icon stays readable in "Tema notte"
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 8px 18px rgba(28, 30, 70, 0.12)',
  },
  paper: {
    position: 'absolute',
    width: 150,
    height: 196,
    paddingVertical: 16,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    gap: 8,
  },
  bar: {
    height: 6,
    borderRadius: 3,
  },
  amountBox: {
    marginTop: 6,
    padding: 8,
    borderRadius: 6,
    backgroundColor: '#FFF0E7', // on the white paper in both themes
    gap: 5,
  },
  scanFrame: {
    position: 'absolute',
    left: 108,
    top: 72,
    width: 182,
    height: 226,
    borderWidth: 3,
    borderColor: '#8B6CF0',
    borderRadius: 16,
    transform: [{ rotate: '4deg' }],
  },
  cameraBadge: {
    position: 'absolute',
    left: 44,
    top: 226,
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 10px 20px rgba(100, 90, 235, 0.35)',
  },
  pdfPill: {
    position: 'absolute',
    right: 30,
    top: 54,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: c.surface, // themed, like its text
    boxShadow: '0 10px 22px rgba(28, 30, 70, 0.14)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pdfIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pdfTitle: {
    fontSize: 12,
    fontFamily: FONTS.bold,
    color: c.text,
  },
  pdfSize: {
    fontSize: 11,
    fontFamily: FONTS.medium,
    color: c.textSecondary,
  },
  miniCalendar: {
    position: 'absolute',
    left: ART_WIDTH / 2 - 120,
    top: 70,
    width: 240,
    padding: 16,
    borderRadius: 24,
    backgroundColor: c.surface, // themed, like its text
    boxShadow: '0 16px 34px rgba(28, 30, 70, 0.14)',
  },
  calendarHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  calendarMonth: {
    fontSize: 15,
    fontFamily: FONTS.bold,
    color: c.text,
  },
  calendarYear: {
    fontSize: 12,
    fontFamily: FONTS.medium,
    color: c.textSecondary,
  },
  calendarGrid: {
    marginTop: 12,
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 6,
  },
  calendarDay: {
    width: 26,
    height: 26,
    marginHorizontal: (208 / 7 - 26) / 2,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calendarNumber: {
    fontSize: 12,
    fontFamily: FONTS.medium,
    color: c.textOnLilac,
  },
  calendarChosen: {
    color: '#FFFFFF',
    fontFamily: FONTS.bold,
  },
  reminder: {
    position: 'absolute',
    left: 34,
    top: 236,
    width: 230,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 20,
    backgroundColor: c.isDark ? c.surface : 'rgba(255, 255, 255, 0.96)', // themed, like its text
    boxShadow: '0 14px 30px rgba(28, 30, 70, 0.16)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  reminderIcon: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reminderTitle: {
    fontSize: 13,
    fontFamily: FONTS.bold,
    color: c.text,
  },
  reminderText: {
    fontSize: 12,
    fontFamily: FONTS.medium,
    color: c.textSecondary,
  },
  bellBadge: {
    position: 'absolute',
    right: 26,
    top: 40,
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 10px 20px rgba(100, 90, 235, 0.35)',
  },
  redDot: {
    position: 'absolute',
    top: 2,
    right: 2,
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    backgroundColor: c.badge,
  },
  wallet: {
    position: 'absolute',
    width: 230,
    height: 144,
    borderRadius: 16,
    borderCurve: 'continuous',
    boxShadow: '0 14px 28px rgba(28, 30, 70, 0.14)',
  },
  walletClip: {
    flex: 1,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  walletCircleTop: {
    position: 'absolute',
    right: -30,
    top: -40,
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  walletCircleBottom: {
    position: 'absolute',
    right: 30,
    bottom: -50,
    width: 90,
    height: 90,
    borderRadius: 45,
    opacity: 0.85,
  },
  walletName: {
    color: '#FFFFFF',
    fontSize: 16,
    fontFamily: FONTS.bold,
  },
  walletCode: {
    marginTop: 'auto',
    height: 30,
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderRadius: 5,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    gap: 2,
    overflow: 'hidden',
  },
  walletBar: {
    height: '100%',
    backgroundColor: '#1C1E2E', // "Inchiostro" bars on the white code strip in both themes
  },
  scanBadge: {
    position: 'absolute',
    left: 30,
    top: 252,
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 10px 20px rgba(100, 90, 235, 0.35)',
  },
});
