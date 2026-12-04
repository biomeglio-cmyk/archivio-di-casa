import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { NavigationBar } from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import type { SFSymbol } from 'expo-symbols';
import { Icon } from '@/components/icon';
import * as Sharing from 'expo-sharing';
import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useBottomInset } from '@/hooks/use-bottom-inset';
import { WebView } from 'react-native-webview';

import { announce, useReduceMotion } from '@/a11y/accessibility';
import { Text } from '@/components/text';
import { FONTS } from '@/constants/typography';
import { getDocumentDetail, listDocumentFiles, listVersionFiles } from '@/db/documents';
import type { DocumentFile } from '@/db/types';
import { useDbQuery } from '@/hooks/use-db-query';
import { pdfNote } from '@/pdf/pdf-labels';
import { usePdfPages } from '@/pdf/use-pdf-pages';
import { getDocumentsDirectory, resolveDocumentFile } from '@/storage/document-files';
import { type Palette } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';
import { systemScreen } from '@/security/system-screen';
import { AndroidZoomPages } from '@/view/android-zoom-pages';
import { isMounted, mountedWindow, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from '@/view/zoom-math';

const BACKGROUND = '#1A1C30';
const SIDE_MARGIN = 30; // equal margins left and right of a page at 100% (design: 330 of 390)
const PAGE_GAP = 18;
const A4_RATIO = 210 / 297;
const PAPER_TEXT = '#6A6D80'; // grey text on a white page (5:1), as in the document preview

// "Visualizza" (docs/design/Visualizza.dc.html): the pages one under the other on a dark
// background; on top ✕, the name with "N pagine · scorri in basso" and Invia; at the bottom the
// zoom (100–200%) and "Pag. X di N". At 100% every page fits between the bars, centered; the pages
// are stacked and centered. Pinch or the buttons zoom around the center (the iOS scroll view zoom).
// Android: its scroll view has no zoom; the buttons draw the pages larger (AndroidZoomPages).
// An imported PDF: its pages are drawn as images with pdf.js (offline), only when they come near
// the screen, and behave like photos (zoom, "Pag. X di N"); "Apri con…" hands the file to another
// app. A protected or damaged PDF is drawn by iOS (WKWebView) in the same centered frame instead.
export default function ViewDocumentScreen() {
  const { t } = useI18n();
  const styles = useThemedStyles(makeStyles);
  // `version`: the pages of a "Versione precedente" instead of the current ones
  const { id, version } = useLocalSearchParams<{ id: string; version?: string }>();
  const documentId = Number(id);
  const versionId = version ? Number(version) : null;
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const lightBars = Platform.OS !== 'android' || focused;
  const bottomInset = useBottomInset(); // Android: never under the navigation buttons
  const { width: screenWidth, height: screenHeight, fontScale } = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const { data: document } = useDbQuery((db) => getDocumentDetail(db, documentId), [documentId]);
  const { data: files } = useDbQuery(
    (db) => (versionId !== null ? listVersionFiles(db, versionId) : listDocumentFiles(db, documentId)),
    [documentId, versionId],
  );
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [zoom, setZoom] = useState(1);
  const [ratios, setRatios] = useState<Record<number, number>>({}); // width / height of each photo
  const [page, setPage] = useState(1);
  // Where the visible area is, in content points at zoom 1 (for the zoom buttons and "Pag. X")
  const view = useRef({ x: 0, y: 0, zoom: 1 });

  const pdf = files?.find((f) => f.kind === 'pdf') ?? null;
  const images = (files ?? []).filter((f) => f.kind === 'image');
  const topBar = insets.top + 76;
  const bottomBar = bottomInset + 30 + 56 + 16; // the zoom bar and a little room above it

  // At 100% a page fits the free area: the screen width minus equal margins, and never taller
  // than the space between the top bar and the zoom bar; always centered
  const maxWidth = screenWidth - SIDE_MARGIN * 2;
  const maxHeight = screenHeight - topBar - bottomBar;
  const fit = (ratio: number) => {
    const width = Math.min(maxWidth, maxHeight * ratio);
    return { width, height: width / ratio };
  };

  // PDF pages: drawn sharp enough for the 200% zoom, at most 2000 px wide
  const renderWidth = Math.min(2000, Math.round(maxWidth * PixelRatio.get() * 1.5));
  const drawable = pdf !== null && pdf.previewState !== 'password' && pdf.previewState !== 'invalid';
  const pdfPages = usePdfPages(drawable ? pdf : null, renderWidth);
  const nativePdf = pdf !== null && (!drawable || pdfPages.status === 'failed'); // iOS draws it
  const pdfCount = pdf && !nativePdf ? pdfPages.pageCount || pdf.pageCount || 0 : 0;
  const pdfRatio = (page: number) => pdfPages.images[page]?.ratio ?? pdfPages.images[1]?.ratio ?? A4_RATIO;
  const pageCount = pdf ? (nativePdf ? null : pdfCount) : images.length;

  const sizes = pdf
    ? Array.from({ length: pdfCount }, (_, index) => fit(pdfRatio(index + 1)))
    : images.map((file) => fit(ratios[file.id] ?? A4_RATIO));

  const note = pdf ? pdfNote(pdf, t) : null;
  const subtitle = pdf
    ? nativePdf || !pdfCount
      ? (note ?? t('viewDocument.pdfSubtitle'))
      : t('viewDocument.pagesSubtitle', { count: pdfCount })
    : t('viewDocument.pagesSubtitle', { count: pageCount ?? 0 });

  // Scroll or pinch: remember the visible area; the page is the one under the middle of the screen
  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, zoomScale } = event.nativeEvent;
    const scale = zoomScale || 1;
    view.current = { x: contentOffset.x, y: contentOffset.y, zoom: scale };
    if (Math.abs(scale - zoom) > 0.01) setZoom(scale);
    if (!pageCount) return;
    const middle = (contentOffset.y + screenHeight / 2) / scale;
    let top = topBar;
    let current = sizes.length;
    for (let index = 0; index < sizes.length; index++) {
      top += sizes[index].height + PAGE_GAP;
      if (middle < top) {
        current = index + 1;
        break;
      }
    }
    setPage(current);
    // PDF: draw this page and its neighbours (the closest first)
    if (pdf && !nativePdf) pdfPages.want([current, current + 1, current - 1, current + 2]);
  }

  // Android: "Pag. X" from AndroidZoomPages, the same as onScroll above at 100%
  function onAndroidPage(current: number) {
    setPage(current);
    if (pdf && !nativePdf) pdfPages.want([current, current + 1, current - 1, current + 2]);
  }

  // Android, zoomed in: only the page in the middle and its neighbours are drawn (memory)
  const drawnPages = Platform.OS === 'android' && zoom > 1 ? mountedWindow(page, sizes.length) : null;
  // Android without pages to zoom (a PDF shown by the fallback, no pages): no zoom
  const canZoom = Platform.OS === 'ios' || sizes.length > 0;

  // The zoom buttons: zoom around the center of what is on screen
  function zoomTo(target: number) {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, target));
    // Android: scrollResponderZoomTo exists only on iOS (it throws there): the pages are drawn at
    // the new size instead, and AndroidZoomPages keeps the middle of the screen in place
    if (Platform.OS !== 'ios') {
      setZoom(next);
      announce(t('a11y.viewDocument.zoomValue', { percent: Math.round(next * 100) }));
      return;
    }
    const { x, y, zoom: current } = view.current;
    const centerX = (x + screenWidth / 2) / current;
    const centerY = (y + screenHeight / 2) / current;
    const width = screenWidth / next;
    const height = screenHeight / next;
    scrollRef.current?.scrollResponderZoomTo({
      x: centerX - width / 2,
      y: centerY - height / 2,
      width,
      height,
      animated: !reduceMotion,
    });
    setZoom(next);
    announce(t('a11y.viewDocument.zoomValue', { percent: Math.round(next * 100) }));
  }

  const send = () => router.push({ pathname: '/send', params: { ids: String(documentId) } });

  // "Apri con…": the PDF itself to another app (Libri, File, a PDF reader…) or Quick Look
  async function openWith() {
    if (!pdf) return;
    try {
      await systemScreen(() => Sharing.shareAsync(resolveDocumentFile(pdf.path).uri, {
        mimeType: 'application/pdf',
        UTI: 'com.adobe.pdf',
        dialogTitle: document?.title,
      }));
    } catch {
      // Closing the sheet resolves normally: this is a real failure (sharing not available)
      Alert.alert(t('documentFilesView.openFailed'));
    }
  }

  // Android: one page at the current zoom, as the iOS scroll view draws it; outside the drawn
  // window a blank page of the same size keeps its place
  function renderAndroidPage(index: number, size: { width: number; height: number }) {
    const number = index + 1;
    const label = t('viewDocument.pageOf', { number, total: pdf ? pdfCount : images.length });
    if (!isMounted(number, drawnPages)) {
      return <View key={number} style={[styles.page, size]} accessible accessibilityLabel={label} />;
    }
    if (!pdf) {
      const file = images[index];
      return (
        <Image
          key={number}
          source={{ uri: resolveDocumentFile(file.path).uri }}
          onLoad={(event) => {
            const { width, height } = event.source;
            if (width > 0 && height > 0) setRatios((current) => ({ ...current, [file.id]: width / height }));
          }}
          style={[styles.page, size]}
          contentFit="contain"
          accessibilityIgnoresInvertColors
          accessible
          accessibilityRole="image"
          accessibilityLabel={label}
        />
      );
    }
    const drawn = pdfPages.images[number];
    // Page 1 already exists as an image (the cover): shown until the sharper one is ready
    const uri = drawn?.uri ?? (number === 1 && pdf.thumbPath ? resolveDocumentFile(pdf.thumbPath).uri : null);
    if (!uri && pdfPages.failedPages[number]) {
      return <PageFailed key={number} size={size} label={label} onOpenWith={openWith} />;
    }
    return uri ? (
      <Image
        key={number}
        source={{ uri }}
        style={[styles.page, size]}
        contentFit="contain"
        transition={reduceMotion ? 0 : 150}
        accessibilityIgnoresInvertColors
        accessible
        accessibilityRole="image"
        accessibilityLabel={label}
      />
    ) : (
      <View key={number} style={[styles.page, styles.pagePending, size]} accessible accessibilityLabel={label}>
        <ActivityIndicator color="#8A8DA6" />
      </View>
    );
  }

  return (
    <View style={styles.screen} accessibilityViewIsModal onAccessibilityEscape={() => router.back()}>
      {/* Dark screen: light clock and battery in both themes. On Android only while this screen
          is in front: "Invia" opened from here covers it with a white sheet, where light system
          icons (navigation buttons) would be invisible; the last bar component mounted wins */}
      {lightBars && <StatusBar style="light" />}
      {lightBars && <NavigationBar style="light" />}
      {Platform.OS === 'ios' ? (
        <ScrollView
          ref={scrollRef}
          style={StyleSheet.absoluteFill}
          minimumZoomScale={ZOOM_MIN}
          maximumZoomScale={ZOOM_MAX}
          pinchGestureEnabled
          bouncesZoom
          centerContent
          contentInsetAdjustmentBehavior="never"
          showsHorizontalScrollIndicator={false}
          onScroll={onScroll}
          scrollEventThrottle={32}>
          <View style={[styles.pages, { width: screenWidth, paddingTop: topBar, paddingBottom: bottomBar }]}>
            {pdf && nativePdf ? (
              <PdfPage file={pdf} width={maxWidth} height={maxHeight} onOpenWith={openWith} renderFailed={drawable} />
            ) : pdf ? (
              sizes.map((size, index) => {
                const number = index + 1;
                const drawn = pdfPages.images[number];
                // Page 1 already exists as an image (the cover): shown until the sharper one is ready
                const uri = drawn?.uri ?? (number === 1 && pdf.thumbPath ? resolveDocumentFile(pdf.thumbPath).uri : null);
                const label = t('viewDocument.pageOf', { number, total: pdfCount });
                // Not drawn (tried twice): a message and another app instead of a spinner forever
                if (!uri && pdfPages.failedPages[number]) {
                  return <PageFailed key={number} size={size} label={label} onOpenWith={openWith} />;
                }
                return uri ? (
                  <Image
                    key={number}
                    source={{ uri }}
                    style={[styles.page, size]}
                    contentFit="contain"
                    transition={reduceMotion ? 0 : 150}
                    accessibilityIgnoresInvertColors
                    accessible
                    accessibilityRole="image"
                    accessibilityLabel={label}
                  />
                ) : (
                  <View
                    key={number}
                    style={[styles.page, styles.pagePending, size]}
                    accessible
                    accessibilityLabel={label}>
                    <ActivityIndicator color="#8A8DA6" />
                  </View>
                );
              })
            ) : (
              images.map((file, index) => (
                <Image
                  key={file.id}
                  source={{ uri: resolveDocumentFile(file.path).uri }}
                  onLoad={(event) => {
                    const { width, height } = event.source;
                    if (width > 0 && height > 0) setRatios((current) => ({ ...current, [file.id]: width / height }));
                  }}
                  style={[styles.page, sizes[index]]}
                  contentFit="contain"
                  accessibilityIgnoresInvertColors
                  accessible
                  accessibilityRole="image"
                  accessibilityLabel={t('viewDocument.pageOf', { number: index + 1, total: images.length })}
                />
              ))
            )}
            {files && !pdf && images.length === 0 && <Text style={styles.empty}>{t('viewDocument.noPages')}</Text>}
            {pdf && !nativePdf && pdfCount === 0 && <ActivityIndicator color="#C9CCDA" style={styles.loading} />}
          </View>
        </ScrollView>
      ) : (
        <AndroidZoomPages
          zoom={zoom}
          screenWidth={screenWidth}
          screenHeight={screenHeight}
          topBar={topBar}
          bottomBar={bottomBar}
          gap={PAGE_GAP}
          heights={sizes.map((size) => size.height)}
          onPage={onAndroidPage}>
          {pdf && nativePdf ? (
            <PdfPage file={pdf} width={maxWidth} height={maxHeight} onOpenWith={openWith} renderFailed={drawable} />
          ) : (
            sizes.map((size, index) => renderAndroidPage(index, { width: size.width * zoom, height: size.height * zoom }))
          )}
          {files && !pdf && images.length === 0 && <Text style={styles.empty}>{t('viewDocument.noPages')}</Text>}
          {pdf && !nativePdf && pdfCount === 0 && <ActivityIndicator color="#C9CCDA" style={styles.loading} />}
        </AndroidZoomPages>
      )}

      <LinearGradient
        colors={[BACKGROUND, 'rgba(26, 28, 48, 0)']}
        style={[styles.top, { paddingTop: insets.top + 8 }]}
        pointerEvents="box-none">
        <RoundButton symbol="xmark" label={t('common.close')} onPress={() => router.back()} />
        <View style={styles.titleBox}>
          <Text style={styles.title} numberOfLines={fontScale > 1.3 ? 2 : 1} accessibilityRole="header">
            {document?.title ?? ''}
          </Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
        </View>
        {pdf && <RoundButton symbol="arrow.up.forward.app" label={t('viewDocument.openWith')} onPress={openWith} />}
        {/* Invia sends the current pages: not shown for an older version */}
        {versionId === null && <RoundButton symbol="square.and.arrow.up" label={t('common.send')} onPress={send} />}
      </LinearGradient>

      <View
        style={[styles.zoomBar, { bottom: bottomInset + 30 }]}
        accessibilityRole="toolbar"
        accessibilityLabel={t('viewDocument.zoom')}>
        <RoundButton
          symbol="minus"
          label={t('viewDocument.zoomOut')}
          transparent
          disabled={!canZoom || zoom <= ZOOM_MIN + 0.01}
          onPress={() => zoomTo(zoom - ZOOM_STEP)}
        />
        <Text
          style={styles.percent}
          accessibilityLiveRegion="polite"
          accessibilityLabel={t('a11y.viewDocument.zoomValue', { percent: Math.round(zoom * 100) })}>
          {Math.round(zoom * 100)}%
        </Text>
        <RoundButton
          symbol="plus"
          label={t('viewDocument.zoomIn')}
          transparent
          disabled={!canZoom || zoom >= ZOOM_MAX - 0.01}
          onPress={() => zoomTo(zoom + ZOOM_STEP)}
        />
        <View style={styles.divider} />
        <Text style={styles.pageLabel}>{pageCount ? t('viewDocument.pageShort', { number: page, total: pageCount }) : 'PDF'}</Text>
      </View>
    </View>
  );
}

type PageFailedProps = { size: { width: number; height: number }; label: string; onOpenWith: () => void };

// A PDF page pdf.js could not draw: the white page with the message and "Apri con un'altra app"
function PageFailed({ size, label, onOpenWith }: PageFailedProps) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  return (
    <View style={[styles.page, styles.pageFailed, size]} accessibilityLabel={label}>
      <Icon name="exclamationmark.triangle" tintColor={PAPER_TEXT} size={32} />
      <Text style={styles.pdfFallbackNote}>{t('viewDocument.pageNotShown')}</Text>
      <OpenWithButton onPress={onOpenWith} />
    </View>
  );
}

function OpenWithButton({ onPress }: { onPress: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.openWith, pressed && styles.dimmed]}>
      <Icon name="arrow.up.forward.app" tintColor="#FFFFFF" size={18} accessibilityElementsHidden />
      <Text style={styles.openWithLabel}>{t('viewDocument.openWithOtherApp')}</Text>
    </Pressable>
  );
}

// renderFailed: pdf.js could not show it (not protected nor damaged): the message says so
type PdfPageProps = { file: DocumentFile; width: number; height: number; onOpenWith: () => void; renderFailed: boolean };

// WKWebView draws the PDF; it may only read files inside our documents folder.
// Android's WebView can't show PDFs: there a white page with the generic PDF icon, the note
// ("Protetto da password", "Non leggibile", or "Non riesco a mostrare questo PDF qui") and
// "Apri con un'altra app" hands the file to a PDF app.
function PdfPage({ file, width, height, onOpenWith, renderFailed }: PdfPageProps) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  if (Platform.OS === 'android') {
    const note = pdfNote(file, t) ?? (renderFailed ? t('viewDocument.pdfNotShown') : null);
    const pageWidth = Math.min(width, 240);
    return (
      <View style={[styles.pdfFallback, { width, height }]}>
        <View style={[styles.page, styles.pdfFallbackPage, { width: pageWidth, height: Math.min(height * 0.7, pageWidth / A4_RATIO) }]}>
          <Icon name="doc.richtext" tintColor={PAPER_TEXT} size={48} />
          {/* i18n-ignore */}
          <Text style={styles.pdfFallbackLabel}>PDF</Text>
          {note && <Text style={styles.pdfFallbackNote}>{note}</Text>}
        </View>
        <OpenWithButton onPress={onOpenWith} />
      </View>
    );
  }
  return (
    <WebView
      source={{ uri: resolveDocumentFile(file.path).uri }}
      originWhitelist={['*']}
      allowingReadAccessToURL={getDocumentsDirectory().uri}
      style={styles.pdf}
      containerStyle={[styles.pdfContainer, { width, height }]}
    />
  );
}

type RoundButtonProps = {
  symbol: SFSymbol;
  label: string;
  onPress: () => void;
  transparent?: boolean;
  disabled?: boolean;
};

function RoundButton({ symbol, label, onPress, transparent = false, disabled = false }: RoundButtonProps) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.round,
        !transparent && styles.roundFilled,
        (pressed || disabled) && styles.dimmed,
      ]}>
      <Icon name={symbol} tintColor="#FFFFFF" size={18} weight="semibold" accessibilityElementsHidden />
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: BACKGROUND,
  },
  pages: {
    alignItems: 'center',
    gap: PAGE_GAP,
  },
  page: {
    borderRadius: 6,
    backgroundColor: '#FFFFFF',
    boxShadow: '0 10px 30px rgba(0, 0, 0, 0.35)',
  },
  pagePending: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  pageFailed: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 20,
  },
  loading: {
    marginTop: 80,
  },
  empty: {
    marginTop: 80,
    color: '#C9CCDA',
    fontSize: 15,
    fontFamily: FONTS.regular,
  },
  pdf: {
    flex: 1,
    backgroundColor: BACKGROUND,
  },
  pdfContainer: {
    backgroundColor: BACKGROUND,
  },
  pdfFallback: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 22,
  },
  pdfFallbackPage: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
  },
  pdfFallbackLabel: {
    fontSize: 15,
    fontFamily: FONTS.semiBold,
    color: PAPER_TEXT,
  },
  pdfFallbackNote: {
    fontSize: 13,
    textAlign: 'center',
    fontFamily: FONTS.medium,
    color: PAPER_TEXT,
  },
  openWith: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 24,
    backgroundColor: '#3F4051',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  openWithLabel: {
    color: '#FFFFFF',
    fontSize: 15,
    fontFamily: FONTS.semiBold,
  },
  top: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    paddingHorizontal: 22,
    paddingBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  titleBox: {
    flex: 1,
    alignItems: 'center',
  },
  title: {
    color: '#FFFFFF',
    fontSize: 16,
    fontFamily: FONTS.semiBold,
  },
  subtitle: {
    color: '#C9CCDA',
    fontSize: 12,
    fontFamily: FONTS.regular,
  },
  round: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roundFilled: {
    // Opaque: the 14% white of the design on the dark background, still readable over a white page
    backgroundColor: '#3A3C4D',
  },
  dimmed: {
    opacity: 0.45,
  },
  zoomBar: {
    position: 'absolute',
    alignSelf: 'center',
    minHeight: 56,
    maxWidth: '92%',
    paddingHorizontal: 8,
    borderRadius: 28,
    // Opaque: the 16% white of the design on the dark background, still readable over a white page
    backgroundColor: '#3F4051',
    flexDirection: 'row',
    alignItems: 'center',
  },
  percent: {
    minWidth: 58,
    textAlign: 'center',
    color: '#FFFFFF',
    fontSize: 15,
    fontFamily: FONTS.semiBold,
  },
  divider: {
    width: 1,
    height: 24,
    marginHorizontal: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
  },
  pageLabel: {
    flexShrink: 1,
    paddingHorizontal: 12,
    color: '#FFFFFF',
    fontSize: 14,
    fontFamily: FONTS.medium,
  },
});
