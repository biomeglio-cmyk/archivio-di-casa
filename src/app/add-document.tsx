import { NavigationBar } from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import { router } from 'expo-router';
import type { SFSymbol } from 'expo-symbols';
import { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { announce } from '@/a11y/accessibility';
import { pickPdf, pickPhotos } from '@/capture/pick-files';
import { isScannerAvailable, scanDocument } from '@/capture/scan-document';
import { startAddCard } from '@/capture/start-add-card';
import { Icon } from '@/components/icon';
import { useIconRow } from '@/components/icon-row';
import { Text } from '@/components/text';
import { NoBreakText } from '@/components/tile-title';
import { type Palette, Radius } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { useBottomInset, useTopInset } from '@/hooks/use-bottom-inset';
import { useLayoutColumns } from '@/hooks/use-large-text';
import { usePressed } from '@/hooks/use-pressed';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';
import { encodePendingFiles, pagesToFiles, type PendingFile } from '@/storage/pending-files';
import { AndroidNavBarBackdrop } from '@/components/android-bottom-inset';

const FRAME_COLOR = '#8B6CF0';

type Choice = { key: string; label: string; symbol: SFSymbol; onPress: () => void };

// "+" → "Nuovo documento". A deliberate change from docs/design/Aggiungi (docs/design-guide.md,
// "Adattamento"): the header, the document illustration, "Come vuoi aggiungerlo?" and five real
// buttons, none selected. Nothing starts by itself: no scanner, camera or picker opens until a
// button is tapped. "Scansiona" (primary, full width) is the system scanner (VisionKit on iOS,
// Google's on Android), or our camera where there is none; under it Dalle foto, Da file PDF,
// Tessera and A mano (2 columns, 1 with large text). After a scan the pages wait here: their
// count, "Scansiona un'altra pagina" and "Avanti con N pagine" (to the form) take the place of the
// other choices.
export default function AddDocumentScreen() {
  const { t } = useI18n();
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const topInset = useTopInset(); // Android: the status bar, also when the measured inset is 0
  const bottomInset = useBottomInset();
  const columns = useLayoutColumns(2); // 2 up to XL, 1 from XXL
  const [pages, setPages] = useState<string[]>([]);

  function openNewDocument(files: PendingFile[]) {
    router.replace({ pathname: '/new-document', params: { files: encodePendingFiles(files) } });
  }

  // "Scansiona": the system scanner; "Annulla" there leaves this screen as it is. No scanner on
  // this phone: our camera with the page frame (its own shutter and pages)
  async function scan() {
    const result = await scanDocument();
    if (result === 'cancelled') return;
    if (result === 'unavailable') {
      if (pages.length > 0) openNewDocument(pagesToFiles(pages));
      else router.replace('/capture');
      return;
    }
    const next = [...pages, ...result.pages];
    setPages(next);
    announce(t('addDocument.scannedCount', { count: next.length }));
  }

  // Photos or a PDF: the pages scanned here (if any) come first
  async function attach(pick: () => Promise<PendingFile[] | null>) {
    try {
      const files = await pick();
      if (files) openNewDocument([...pagesToFiles(pages), ...files]);
    } catch (error) {
      Alert.alert(t('addActions.openFileFailed'), String(error));
    }
  }

  const choices: Choice[] = [
    { key: 'photos', label: t('addDocument.modes.photos'), symbol: 'photo.on.rectangle', onPress: () => attach(pickPhotos) },
    { key: 'pdf', label: t('addDocument.modes.pdf'), symbol: 'doc.richtext', onPress: () => attach(pickPdf) },
    { key: 'card', label: t('addDocument.modes.card'), symbol: 'creditcard', onPress: () => startAddCard('replace') },
    { key: 'manual', label: t('addDocument.modes.manual'), symbol: 'square.and.pencil', onPress: () => router.replace('/new-document') },
  ];
  const rows: Choice[][] = [];
  for (let index = 0; index < choices.length; index += columns) rows.push(choices.slice(index, index + columns));

  return (
    <View style={styles.screen} accessibilityViewIsModal onAccessibilityEscape={() => router.back()}>
      <StatusBar style={theme.isDark ? 'light' : 'dark'} />
      <NavigationBar style={theme.isDark ? 'light' : 'dark'} />
      <View style={[styles.bar, { paddingTop: topInset + 12 }]}>
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
          <Icon name="xmark" tintColor={theme.text} size={18} weight="semibold" />
        </Pressable>
        <Text style={styles.title} accessibilityRole="header">
          {t('addDocument.title')}
        </Text>
        <View style={styles.barSpace} />
      </View>

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: bottomInset + 24 }]}
        showsVerticalScrollIndicator={false}>
        <Illustration />

        <Text style={styles.prompt} accessibilityLiveRegion="polite">
          {pages.length > 0 ? t('addDocument.scannedCount', { count: pages.length }) : t('addDocument.howPrompt')}
        </Text>

        {pages.length > 0 ? (
          <>
            <MainButton
              label={t('addDocument.goOnWith', { count: pages.length })}
              symbol="arrow.right"
              onPress={() => openNewDocument(pagesToFiles(pages))}
            />
            <ChoiceButton
              wide
              label={t('addDocument.scanAnother')}
              symbol="doc.viewfinder"
              onPress={scan}
            />
          </>
        ) : (
          <>
            <MainButton
              label={t('addDocument.modes.scan')}
              // VoiceOver/TalkBack: which scanner opens (none on this phone: our camera)
              accessibilityLabel={isScannerAvailable() ? t('addDocument.scanWithIos') : undefined}
              symbol="doc.viewfinder"
              onPress={scan}
            />
            <View style={styles.grid}>
              {rows.map((row) => (
                <View key={row[0].key} style={styles.row}>
                  {row.map((choice) => (
                    <ChoiceButton key={choice.key} label={choice.label} symbol={choice.symbol} onPress={choice.onPress} />
                  ))}
                </View>
              ))}
            </View>
          </>
        )}
      </ScrollView>
      {/* Android: the navigation buttons over a clean band, like Home over its tab bar */}
      <AndroidNavBarBackdrop />
    </View>
  );
}

// The document under the scanner frame (no camera, decorative): a sheet of paper with its lines
function Illustration() {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.illustration} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={styles.sheet}>
        <View style={[styles.sheetLine, { width: 48, height: 9, backgroundColor: '#CFC8C3' }]} />
        <View style={[styles.sheetLine, { width: 84, marginTop: 6 }]} />
        <View style={[styles.sheetLine, { width: 62 }]} />
        <View style={[styles.sheetLine, styles.sheetLineLight, { width: 110, marginTop: 10 }]} />
        <View style={[styles.sheetLine, styles.sheetLineLight, { width: 104 }]} />
        <View style={[styles.sheetLine, styles.sheetLineLight, { width: 76 }]} />
      </View>
      <View style={styles.sheetFrame} />
    </View>
  );
}

type ButtonProps = { label: string; symbol: SFSymbol; onPress: () => void; accessibilityLabel?: string };

// "Scansiona" (and "Avanti con N pagine"): full width, indigo, white icon and label side by side
// (with large text the icon above the label)
function MainButton({ label, symbol, onPress, accessibilityLabel }: ButtonProps) {
  const styles = useThemedStyles(makeStyles);
  const iconRow = useIconRow();
  const { pressed, handlers } = usePressed();
  return (
    <Pressable
      {...handlers}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      style={[styles.main, iconRow.rowCentered, pressed && styles.pressed]}>
      <Icon name={symbol} tintColor="#FFFFFF" size={20} weight="semibold" />
      <NoBreakText style={styles.mainLabel} containerStyle={[styles.labelBox, iconRow.texts]}>
        {label}
      </NoBreakText>
    </Pressable>
  );
}

// The other choices: a card with a 1 px border, the icon above the label. `wide`: a whole row,
// icon beside the label ("Scansiona un'altra pagina")
function ChoiceButton({ label, symbol, onPress, wide = false }: ButtonProps & { wide?: boolean }) {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const iconRow = useIconRow();
  const { pressed, handlers } = usePressed();
  return (
    <Pressable
      {...handlers}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[styles.choice, wide ? [styles.choiceWide, iconRow.rowCentered] : styles.choiceTile, pressed && styles.pressedCard]}>
      <Icon name={symbol} tintColor={theme.indigo} size={wide ? 20 : 26} />
      <NoBreakText style={styles.choiceLabel} containerStyle={[styles.labelBox, wide && iconRow.texts]}>
        {label}
      </NoBreakText>
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: c.background,
    },
    bar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 20,
      paddingBottom: 8,
    },
    close: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: c.lilac,
      alignItems: 'center',
      justifyContent: 'center',
    },
    barSpace: {
      width: 44,
    },
    title: {
      flexShrink: 1,
      textAlign: 'center',
      color: c.text,
      fontSize: 17,
      fontFamily: FONTS.semiBold,
    },
    content: {
      flexGrow: 1,
      paddingHorizontal: 20,
      paddingTop: 8,
      gap: 12,
    },
    illustration: {
      height: 230,
      borderRadius: 28,
      borderCurve: 'continuous',
      overflow: 'hidden',
      backgroundColor: c.isDark ? c.surface : c.lilac,
      borderWidth: c.isDark ? 1 : 0,
      borderColor: c.cardBorder,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sheet: {
      width: 140,
      height: 190,
      paddingVertical: 14,
      paddingHorizontal: 12,
      borderRadius: 4,
      backgroundColor: '#F4F1EE',
      transform: [{ rotate: '4deg' }],
      boxShadow: c.isDark ? '0 12px 30px rgba(0, 0, 0, 0.5)' : '0 10px 24px rgba(28, 30, 70, 0.18)',
      gap: 7,
    },
    sheetLine: {
      height: 5,
      borderRadius: 3,
      backgroundColor: '#DDD7D2',
    },
    sheetLineLight: {
      backgroundColor: '#E6E1DD',
    },
    sheetFrame: {
      position: 'absolute',
      width: 160,
      height: 210,
      borderWidth: 3,
      borderColor: FRAME_COLOR,
      borderRadius: 10,
      backgroundColor: 'rgba(139, 108, 240, 0.12)',
      transform: [{ rotate: '4deg' }],
    },
    prompt: {
      marginTop: 8,
      marginBottom: 4,
      textAlign: 'center',
      color: c.textSecondary,
      fontSize: 15,
      fontFamily: FONTS.medium,
    },
    main: {
      minHeight: 56,
      paddingHorizontal: 20,
      paddingVertical: 12,
      borderRadius: Radius.pill,
      borderCurve: 'continuous',
      backgroundColor: c.gradient[0], // indigo; white text 4.9:1 (check:contrast)
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      boxShadow: c.brandShadow,
    },
    mainLabel: {
      flexShrink: 1,
      color: '#FFFFFF',
      fontSize: 17,
      fontFamily: FONTS.semiBold,
      textAlign: 'center',
    },
    labelBox: {
      flexShrink: 1,
    },
    grid: {
      gap: 12,
    },
    row: {
      flexDirection: 'row',
      gap: 12,
    },
    choice: {
      minHeight: 48,
      borderRadius: 20,
      borderCurve: 'continuous',
      borderWidth: 1,
      borderColor: c.dashed, // 3:1 against the page (check:contrast): it reads as a button
      backgroundColor: c.surface,
    },
    choiceTile: {
      flex: 1,
      minHeight: 96,
      paddingVertical: 16,
      paddingHorizontal: 10,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
    },
    choiceWide: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      minHeight: 52,
      paddingHorizontal: 20,
      paddingVertical: 12,
    },
    choiceLabel: {
      flexShrink: 1,
      color: c.text,
      fontSize: 16,
      fontFamily: FONTS.semiBold,
      textAlign: 'center',
    },
    pressed: {
      opacity: 0.8,
    },
    pressedCard: {
      backgroundColor: c.backgroundSelected,
    },
  });
