import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import type { SFSymbol } from 'expo-symbols';
import { Icon } from '@/components/icon';
import { useEffect, useRef, useState } from 'react';
import { NavigationBar } from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import type { ReactNode } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { announce } from '@/a11y/accessibility';
import { FrontBackComposer, type FrontBackComposerHandle } from '@/components/front-back-composer';
import { Segmented } from '@/components/segmented';
import { Switch } from '@/components/switch';
import { Text } from '@/components/text';
import { BRAND_GRADIENT, GRADIENT_END, GRADIENT_START } from '@/constants/brand';
import { onSoftTint, type Palette, softTint, Spacing } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { useDbQuery } from '@/hooks/use-db-query';
import { useI18n } from '@/i18n';
import { copyToClipboard, emailFiles, printFiles, saveToFiles, shareFiles } from '@/send/deliver';
import { resolveDocumentFile } from '@/storage/document-files';
import { categoryTint } from '@/utils/colors';
import { usesFrontBack } from '@/utils/page-labels';
import { fileBaseName } from '@/send/file-name';
import { imageSize } from '@/send/images';
import { loadSendItems, type SendItem } from '@/send/load';
import { forgetReductions, type ReduceProgress } from '@/send/reduce-pdf';
import { prepareSend, ReduceCancelled, type PreparedSend, type SendFormat } from '@/send/prepare';
import {
  formatBytes,
  loadSendPreferences,
  saveSendPreferences,
  SIZE_LIMITS,
  sizeLimitLabel,
  type SendPreferences,
  type SizeLimit,
} from '@/send/send-preferences';
import { useIconRow } from '@/components/icon-row';
import { PrimaryButton } from '@/components/primary-button';
import { SecondaryButton } from '@/components/secondary-button';
import { useLargeText } from '@/hooks/use-large-text';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { setDocumentPrintFormat } from '@/db/documents';
import { useImageAspects } from '@/hooks/use-image-aspects';
import { canChoosePrintFormat, effectivePrintFormat, type PrintFormat } from '@/send/physical-size';
import { useBottomInset, useTopInset } from '@/hooks/use-bottom-inset';
import { AndroidNavBarBackdrop } from '@/components/android-bottom-inset';
import { useSQLiteContext } from 'expo-sqlite';

// Warnings: soft orange box, dark orange text
const WARNING_COLORS = (p: Palette) => ({ text: onSoftTint(p, '#B35400', '#FFB089'), background: softTint(p, '#FFF1E0', '#2A1E24') });

// Sheet "Invia" on iOS, a full page on Android (see _layout.tsx) (docs/design/Invia.dc.html):
// /send?ids=12 for one document, /send?ids=3,7,9&label=…
// for several. The document with "PDF unico · 2 pagine · 1,2 MB", PDF / Foto, then Email, WhatsApp,
// Stampa, Salva in File, Copia, Altro, "Includi la nota del documento" and Annulla. On top of our
// send engine: the files are prepared (and compressed) as before; our extras stay below the
// actions (front and back together, Peso massimo, the files that will go, warnings).
export default function SendSheet() {
  const { ids, label } = useLocalSearchParams<{ ids: string; label?: string }>();
  const { data: items } = useDbQuery((db) => loadSendItems(db, ids.split(',').map(Number)), [ids]);
  // The form reads its documents once: useDbQuery loads them again after ANY change to the
  // database (a PDF preview finished, a reminder saved) or of language and theme, and a new list
  // would start the preparation again from the beginning
  const [frozen, setFrozen] = useState<SendItem[] | null>(null);
  if (items && frozen === null) setFrozen(items);
  // The sizes and versions remembered between limits are only for this sheet
  useEffect(() => () => forgetReductions(), []);

  // Android: the page and its close button at once, while the documents are read
  if (!frozen) return Platform.OS === 'android' ? <AndroidPage /> : null;
  return <SendForm items={frozen} label={label ?? null} />;
}

// Android: Invia is a full page (a formSheet there is a Material bottom sheet that takes a new
// gesture on scrolled content for itself): the bar of "Nuovo documento" (round X and the title) on
// top, the content under it, the clean band behind the system navigation. iOS: only the content.
function AndroidPage({ children }: { children?: ReactNode }) {
  const { t } = useI18n();
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const topInset = useTopInset(); // Android: the status bar, also when the measured inset is 0
  return (
    <View style={styles.screen}>
      <StatusBar style={theme.isDark ? 'light' : 'dark'} />
      <NavigationBar style={theme.isDark ? 'light' : 'dark'} />
      <View style={[styles.bar, { paddingTop: topInset + 12 }]}>
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          style={({ pressed }) => [styles.close, pressed && styles.closePressed]}>
          <Icon name="xmark" tintColor={theme.text} size={18} weight="semibold" />
        </Pressable>
        <Text style={styles.barTitle} accessibilityRole="header">
          {t('common.send')}
        </Text>
        <View style={styles.barSpace} />
      </View>
      {children}
      <AndroidNavBarBackdrop />
    </View>
  );
}

type Result = { key: string; prepared?: PreparedSend; error?: string };

type DeliverAction = 'email' | 'whatsapp' | 'print' | 'save' | 'copy' | 'other';

// The six actions of the design, in its colors (labels: send.actions.<key>)
const ACTIONS: {
  key: DeliverAction;
  symbol: SFSymbol;
  gradient?: readonly [string, string];
  shadow?: string;
}[] = [
  { key: 'email', symbol: 'envelope', gradient: BRAND_GRADIENT, shadow: '100, 90, 235' },
  { key: 'whatsapp', symbol: 'message', gradient: ['#3DD37A', '#1FA855'], shadow: '31, 168, 85' },
  { key: 'print', symbol: 'printer', gradient: ['#A9AFC4', '#6E7591'], shadow: '110, 117, 145' },
  { key: 'save', symbol: 'folder', gradient: ['#86B4F7', '#6494EE'], shadow: '100, 148, 238' },
  { key: 'copy', symbol: 'doc.on.doc', gradient: ['#FFA36E', '#F5824A'], shadow: '245, 130, 74' },
  { key: 'other', symbol: 'ellipsis' },
];

function SendForm({ items, label }: { items: SendItem[]; label: string | null }) {
  const theme = useTheme();
  const { t } = useI18n();
  const styles = useThemedStyles(makeStyles);
  const bottomInset = useBottomInset(); // Android: the navigation bar, also when the measured inset is 0
  const large = useWindowDimensions().fontScale > 1.3; // larger text: names and labels wrap
  const largeText = useLargeText(); // leading pictures and icons on their own line, above the texts
  const composerRef = useRef<FrontBackComposerHandle>(null);
  const [preferences, setPreferences] = useState<SendPreferences>(loadSendPreferences);
  const [result, setResult] = useState<Result | null>(null);
  const [aspects, setAspects] = useState<{ front: number; back: number } | null>(null);
  const [delivering, setDelivering] = useState(false);
  const [includeNote, setIncludeNote] = useState(false);
  // An imported PDF always starts from "Originale" (the file untouched); its choice is not remembered
  const [pdfLimit, setPdfLimit] = useState<SizeLimit>('original');
  // Photos and scans: "Annulla" of an unreachable limit goes back to Originale for this sheet only
  const [photoLimit, setPhotoLimit] = useState<SizeLimit | null>(null);
  // The options for which the user chose "Invia a 750 KB" (the smallest, over the limit)
  const [acceptedFor, setAcceptedFor] = useState<string | null>(null);
  const [progress, setProgress] = useState<(ReduceProgress & { key: string }) | null>(null);

  const single = items.length === 1 ? items[0] : null;
  const importedPdf = Boolean(single?.hasPdf);
  const multi = items.length > 1;
  // "Formato" (Documenti, Tessere e card): the document's choice, saved with it; null = automatic.
  // The effective format (effectivePrintFormat) is the one the PDF, the photos and the labels use.
  const db = useSQLiteContext();
  const [formatChoice, setFormatChoice] = useState<PrintFormat | null>(single?.printFormat ?? null);
  const photoUris = (single?.files ?? []).filter((f) => f.kind === 'image').map((f) => resolveDocumentFile(f.path).uri);
  const photoAspects = useImageAspects(single ? photoUris : []);
  const showPrintFormat = Boolean(single && !importedPdf && single.faces > 0 && canChoosePrintFormat(single.category));
  const printFormat: PrintFormat | null = single
    ? photoAspects
      ? effectivePrintFormat(single.category, photoAspects, formatChoice)
      : (formatChoice ?? (single.category.builtinKey === 'creditcard' ? 'card' : null))
    : null;
  // "Fronte e retro" only when the effective format is 'card' and there are exactly 2 photos;
  // anything else is pages. Until the proportions are read: the stored choice, else the category.
  const twoFaces = Boolean(
    single &&
      single.faces === 2 &&
      (printFormat ? printFormat === 'card' : usesFrontBack(single.category, 2, undefined, formatChoice)),
  );
  const skipped = multi ? items.filter((i) => i.faces === 0).length : 0;

  // What the sheet actually allows for these documents
  const format: SendFormat = multi || importedPdf ? 'pdf' : preferences.format;
  const together = multi ? true : preferences.together;
  const limit = SIZE_LIMITS.find((l) => l.key === (importedPdf ? pdfLimit : (photoLimit ?? preferences.limit))) ?? SIZE_LIMITS[1];
  const needsComposer = Boolean(single && twoFaces && format === 'jpeg' && together);

  const title = single ? single.title : t('common.documents', { count: items.length });
  const baseName = single ? fileBaseName([single.title, single.personName]) : fileBaseName([t('send.fileNameSeveral'), label]);
  // The two photos of a 2-photo document, in page order (a card: front, back)
  const photos = single?.files.filter((f) => f.kind === 'image') ?? [];
  const front = photos.length === 2 ? photos[0] : undefined;
  const back = photos.length === 2 ? photos[1] : undefined;

  // Real proportions of the two photos: card or pages (Fronte e retro), and the off-screen composer
  useEffect(() => {
    if (!front || !back) return;
    let active = true;
    Promise.all([imageSize(resolveDocumentFile(front.path).uri), imageSize(resolveDocumentFile(back.path).uri)]).then(
      ([f, b]) => active && setAspects({ front: f.width / f.height, back: b.width / b.height }),
      () => active && setAspects({ front: 1.585, back: 1.585 }),
    );
    return () => {
      active = false;
    };
  }, [front, back]);

  // Re-prepare the files whenever an option changes. `busy` is derived: the shown result
  // belongs to other options until the new one arrives (no setState at the start of the effect).
  const choice = JSON.stringify({ format, together, limit: limit.key, printFormat: formatChoice });
  const allowOverLimit = acceptedFor === choice;
  const key = JSON.stringify({ choice, allowOverLimit });
  const busy = result?.key !== key;
  // The proportions matter only to the composer: when they arrive they must not start another
  // preparation for the other options
  const composerAspects = needsComposer ? aspects : null;
  useEffect(() => {
    if (needsComposer && !composerAspects) return; // the composer needs the real proportions first
    let active = true;
    // Another option, Interrompi or closing the sheet stop the reduction of an imported PDF
    const stop = new AbortController();
    // One document: with its "Formato" choice of this sheet (several: each its own saved one)
    const docs = items.length === 1 ? [{ ...items[0], printFormat: formatChoice }] : items;
    prepareSend(
      docs,
      {
        format,
        together,
        limitBytes: limit.bytes,
        allowOverLimit,
        signal: stop.signal,
        onProgress: (step) => active && setProgress({ ...step, key }),
      },
      baseName,
      needsComposer ? (options) => composerRef.current!.compose(options) : null,
    ).then(
      (prepared) => active && setResult({ key, prepared }),
      (error: unknown) => {
        if (!active || error instanceof ReduceCancelled) return;
        setResult({ key, error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      active = false;
      stop.abort();
    };
  }, [key, items, format, together, limit.bytes, allowOverLimit, baseName, needsComposer, composerAspects, formatChoice]);

  // "Immagine 4 di 27…" while a document is made lighter (only for the options shown)
  const reducing = busy && limit.bytes !== null && progress?.key === key ? progress : null;

  function chooseLimit(next: SizeLimit) {
    if (importedPdf) setPdfLimit(next);
    else {
      setPhotoLimit(null);
      update({ limit: next });
    }
  }

  // "Annulla" of an unreachable limit: back to Originale, nothing over the limit is prepared
  function cancelLimit() {
    if (importedPdf) setPdfLimit('original');
    else setPhotoLimit('original');
  }

  function update(change: Partial<SendPreferences>) {
    const next = { ...preferences, ...change };
    saveSendPreferences(next);
    setPreferences(next);
  }

  const notes = includeNote ? (single?.notes?.trim() || null) : null;
  const copyText = [title, notes].filter(Boolean).join('\n\n'); // "Copia" of a PDF

  // Runs one of the six actions on the prepared files
  async function deliver(action: DeliverAction) {
    const prepared = result?.prepared;
    if (!prepared || busy || prepared.unreachable || prepared.files.length === 0 || prepared.files.some((f) => f.bytes <= 0)) return;
    setDelivering(true);
    try {
      if (action === 'email') {
        if (!(await emailFiles(prepared.files, title, notes))) await shareFiles(prepared.files, title, notes);
      } else if (action === 'whatsapp' || action === 'other') {
        // WhatsApp: the iOS share sheet, where WhatsApp is one of the apps (Expo Go can't open it directly)
        await shareFiles(prepared.files, title, notes);
      } else if (action === 'print') {
        await printFiles(prepared.files);
      } else if (action === 'save') {
        if (await saveToFiles(prepared.files)) Alert.alert(t('send.alerts.savedToFiles'), prepared.files.map((f) => f.name).join('\n'));
      } else {
        const copied = await copyToClipboard(prepared.files, copyText);
        Alert.alert(
          copied === 'image' ? t('send.alerts.imageCopied') : t('send.alerts.textCopied'),
          copied === 'image'
            ? prepared.files.length > 1
              ? t('send.alerts.firstPageCopied')
              : t('send.alerts.pasteImage')
            : t('send.alerts.pdfNotCopied'),
        );
      }
    } catch (error) {
      Alert.alert(t('send.alerts.failed'), error instanceof Error ? error.message : String(error));
    } finally {
      setDelivering(false);
    }
  }

  const prepared = !busy ? result?.prepared : undefined;
  const error = !busy ? result?.error : undefined;
  const unreachable = prepared?.unreachable ?? null;
  const meta = unreachable
    ? t('send.meta.waiting')
    : prepared
    ? [
        format === 'pdf'
          ? prepared.files.length > 1
            ? t('send.meta.pdfs', { count: prepared.files.length })
            : t('send.meta.singlePdf')
          : t('common.photos', { count: prepared.files.length }),
        prepared.pages !== null ? t('common.pages', { count: prepared.pages }) : null,
        formatBytes(prepared.bytes),
      ]
        .filter(Boolean)
        .join(' · ')
    : error
      ? t('send.meta.failed')
      : t('send.meta.preparing');
  // The six actions wait while the limit can't be reached and the user hasn't chosen
  // …and only ever act on real files (never an empty one)
  const ready =
    Boolean(prepared) && !unreachable && (prepared?.files.length ?? 0) > 0 && prepared!.files.every((f) => f.bytes > 0) && !delivering;
  const unreachableTitle = unreachable ? t('send.limit.unreachableTitle', { limit: sizeLimitLabel(limit) }) : '';
  const unreachableText = unreachable
    ? t(`send.limit.reason.${unreachable.reason}`, { size: formatBytes(unreachable.minBytes) })
    : '';

  // VoiceOver: the files are ready ("PDF unico · 2 pagine · 1,2 MB"), the limit that can't be
  // reached with the smallest size, or why nothing is ready
  useEffect(() => {
    if (busy) return;
    if (unreachable) announce(`${unreachableTitle}. ${unreachableText}`);
    else announce(prepared ? t('a11y.send.ready', { meta }) : error);
  }, [busy, prepared, unreachable, unreachableTitle, unreachableText, error, meta, t]);
  const firstPhoto = single?.files.find((f) => f.kind === 'image');
  const { tint, onTint } = single ? categoryTint(single.category.colors, theme) : { tint: theme.lilac, onTint: theme.indigo };

  const content = (
    <ScrollView
      contentContainerStyle={[
        styles.container,
        Platform.OS === 'android' && styles.androidContent, // the bar above holds the top inset
        { paddingBottom: bottomInset + 24 },
      ]}>
      <View style={[styles.head, largeText && styles.stackLarge]}>
        <View
          style={[styles.thumb, { backgroundColor: tint }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants">
          {firstPhoto ? (
            <Image source={{ uri: resolveDocumentFile(firstPhoto.path).uri }} style={styles.thumbPhoto} contentFit="cover" />
          ) : (
            <View style={styles.miniPage}>
              <View style={[styles.miniTitle, { backgroundColor: onTint }]} />
              <View style={styles.miniLine} />
              <View style={[styles.miniLine, styles.miniShort]} />
            </View>
          )}
        </View>
        <View style={[styles.flex, largeText && styles.fillLarge]}>
          <Text style={styles.title} numberOfLines={large ? undefined : 2} accessibilityRole="header">
            {t('send.title', { title })}
          </Text>
          <View style={styles.metaRow} accessible accessibilityLabel={meta} accessibilityState={{ busy }}>
            {busy && <ActivityIndicator size="small" />}
            <Text style={styles.meta} numberOfLines={large ? undefined : 1}>
              {meta}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.format}>
        <Segmented
          accessibilityLabel={t('a11y.segmented.format')}
          values={['PDF', t('send.formatPhotos')]}
          selectedIndex={format === 'pdf' ? 0 : 1}
          enabled={!multi && !importedPdf}
          onChange={(index) => update({ format: index === 0 ? 'pdf' : 'jpeg' })}
        />
      </View>

      <View style={styles.actions}>
        {ACTIONS.map((action) => (
          <Pressable
            key={action.key}
            onPress={() => deliver(action.key)}
            disabled={!ready}
            accessibilityRole="button"
            accessibilityState={{ disabled: !ready }}
            style={({ pressed }) => [styles.action, large && styles.actionLarge, (pressed || !ready) && styles.dimmed]}>
            {action.gradient ? (
              <LinearGradient
                colors={action.key === 'email' ? theme.gradient : action.gradient}
                start={GRADIENT_START}
                end={GRADIENT_END}
                style={[styles.actionIcon, { boxShadow: `0 8px 16px rgba(${action.shadow}, 0.30)` }]}>
                <Icon name={action.symbol} tintColor="#FFFFFF" size={26} />
              </LinearGradient>
            ) : (
              <View style={[styles.actionIcon, { backgroundColor: theme.lilac }]}>
                <Icon name={action.symbol} tintColor={theme.indigo} size={26} />
              </View>
            )}
            <Text
              style={styles.actionLabel}
              numberOfLines={large ? 2 : 1}
              adjustsFontSizeToFit={!large}
              minimumFontScale={0.8}>
              {t(`send.actions.${action.key}`)}
            </Text>
          </Pressable>
        ))}
      </View>

      <SwitchRow
        label={t('send.includeNote')}
        value={includeNote}
        onValueChange={setIncludeNote}
        disabled={!single?.notes}
      />
      {single && !single.notes && <Text style={styles.small}>{t('send.noNote')}</Text>}

      {/* Our extras: front and back together, the weight limit, the files that will go */}
      {single && twoFaces && (
        <SwitchRow
          label={format === 'pdf' ? t('send.frontBackPage') : t('send.frontBackImage')}
          value={together}
          onValueChange={(value) => update({ together: value })}
        />
      )}

      {showPrintFormat && single && (
        <>
          <Text style={styles.section} accessibilityRole="header">
            {t('send.printFormat.title')}
          </Text>
          <Segmented
            accessibilityLabel={t('send.printFormat.title')}
            values={[t('send.printFormat.page'), t('send.printFormat.card')]}
            selectedIndex={(printFormat ?? 'page') === 'card' ? 1 : 0}
            onChange={(index) => {
              const next: PrintFormat = index === 1 ? 'card' : 'page';
              setFormatChoice(next);
              // Remembered for this document (the next Invia, the tax package, the labels)
              void setDocumentPrintFormat(db, single.id, next).catch(() => undefined);
            }}
          />
        </>
      )}

      <Text style={styles.section} accessibilityRole="header">
        {t('send.maxSize')}
      </Text>
      <Segmented
        accessibilityLabel={t('send.maxSize')}
        values={SIZE_LIMITS.map(sizeLimitLabel)}
        selectedIndex={SIZE_LIMITS.indexOf(limit)}
        onChange={(index) => chooseLimit(SIZE_LIMITS[index].key)}
      />
      {prepared?.minBytes !== undefined && limit.bytes !== null && (
        <Text style={styles.small}>{t('send.limit.minimum', { size: formatBytes(prepared.minBytes) })}</Text>
      )}
      {unreachable ? (
        <Unreachable
          title={unreachableTitle}
          text={unreachableText}
          sendLabel={t('send.limit.sendAt', { size: formatBytes(unreachable.minBytes) })}
          onSend={() => setAcceptedFor(choice)}
          onCancel={cancelLimit}
        />
      ) : (
        prepared && limit.bytes !== null && <QualityRow quality={prepared.quality} />
      )}
      {reducing && <ReduceProgressBox progress={reducing} onStop={cancelLimit} />}
      {importedPdf && !unreachable && !reducing && <ImportedPdfInfo prepared={prepared} limitLabel={sizeLimitLabel(limit)} />}
      {multi && (
        <Text style={styles.small}>{t('send.severalInfo')}</Text>
      )}

      {prepared && (
        <View style={styles.files}>
          {prepared.files.map((file) => (
            // One element for VoiceOver: "Bolletta.pdf, 1,2 MB"
            <View
              key={file.name}
              style={[styles.fileRow, largeText && styles.fileRowLarge]}
              accessible
              accessibilityLabel={`${file.name}, ${formatBytes(file.bytes)}`}>
              <Icon name={format === 'pdf' ? 'doc.richtext' : 'photo'} tintColor={theme.indigo} size={20} />
              <Text style={[styles.fileName, largeText && styles.fillLarge]} numberOfLines={large ? undefined : 1}>
                {file.name}
              </Text>
              <Text style={styles.small}>{formatBytes(file.bytes)}</Text>
            </View>
          ))}
        </View>
      )}

      {error && <Warning text={error} />}
      {prepared?.warnings.map((warning) => <Warning key={warning} text={warning} />)}
      {skipped > 0 && (
        <Warning
          text={t('send.skipped', { count: skipped })}
        />
      )}

      <Pressable onPress={() => router.back()} accessibilityRole="button" style={({ pressed }) => [styles.cancel, pressed && styles.dimmed]}>
        <Text style={styles.cancelText}>{t('common.cancel')}</Text>
      </Pressable>

      {/* Off screen: draws front and back into one JPEG when that option is chosen */}
      {needsComposer && front && back && aspects && (
        <FrontBackComposer
          ref={composerRef}
          frontUri={resolveDocumentFile(front.path).uri}
          backUri={resolveDocumentFile(back.path).uri}
          frontAspect={aspects.front}
          backAspect={aspects.back}
        />
      )}
    </ScrollView>
  );
  return Platform.OS === 'android' ? <AndroidPage>{content}</AndroidPage> : content;
}

// The quality the chosen limit reaches, before sending: words and a sign of their own (never the
// colour alone)
const QUALITY_SYMBOL: Record<PreparedSend['quality'], SFSymbol> = {
  original: 'checkmark.seal',
  high: 'checkmark.circle',
  good: 'circle.lefthalf.filled',
  reduced: 'exclamationmark.triangle',
};

function QualityRow({ quality }: { quality: PreparedSend['quality'] }) {
  const theme = useTheme();
  const { t } = useI18n();
  const styles = useThemedStyles(makeStyles);
  const iconRow = useIconRow();
  const text = t(`send.quality.${quality}`);
  return (
    <View style={[styles.qualityRow, iconRow.row]} accessible accessibilityLabel={text}>
      <Icon name={QUALITY_SYMBOL[quality]} tintColor={theme.indigo} size={18} />
      <Text style={[styles.qualityText, iconRow.text]}>{text}</Text>
    </View>
  );
}

// A limit this document can't reach (with its text intact, or legible): the option is marked
// with a sign and words, the smallest size is given, and nothing goes until the user chooses
// "Invia a 750 KB" or "Annulla" (back to Originale)
function Unreachable({ title, text, sendLabel, onSend, onCancel }: {
  title: string;
  text: string;
  sendLabel: string;
  onSend: () => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  const { t } = useI18n();
  const styles = useThemedStyles(makeStyles);
  const iconRow = useIconRow();
  return (
    <View style={styles.unreachable}>
      <View style={[styles.unreachableHead, iconRow.row]} accessible accessibilityLabel={`${title}. ${text}`}>
        <Icon name="exclamationmark.triangle.fill" tintColor={WARNING_COLORS(theme).text} size={18} />
        <View style={[styles.flex, iconRow.texts]}>
          <Text style={[styles.unreachableTitle, iconRow.text]}>{title}</Text>
          <Text style={[styles.warningText, iconRow.text]}>{text}</Text>
        </View>
      </View>
      <PrimaryButton label={sendLabel} onPress={onSend} />
      <SecondaryButton label={t('common.cancel')} onPress={onCancel} accessibilityHint={t('send.limit.cancelHint')} />
    </View>
  );
}

// Under "Peso massimo" for an imported PDF: what will go, or the progress of the reduction with
// Interrompi (back to the original)
// The progress of a reduction to a limit ("Immagine 4 di 27…") with Interrompi (back to Originale)
function ReduceProgressBox({ progress, onStop }: { progress: ReduceProgress; onStop: () => void }) {
  const { t } = useI18n();
  const styles = useThemedStyles(makeStyles);
  const text =
    progress.phase === 'analyze'
      ? t('send.pdfReduce.analyzing')
      : t(progress.phase === 'minimum' ? 'send.pdfReduce.minimumProgress' : 'send.pdfReduce.imageProgress', {
          index: progress.index,
          count: progress.count,
        });
  return (
    <View style={styles.reduceBox}>
      <View style={styles.metaRow} accessible accessibilityLabel={text} accessibilityState={{ busy: true }}>
        <ActivityIndicator size="small" />
        <Text style={styles.reduceText}>{text}</Text>
      </View>
      <Pressable
        onPress={onStop}
        accessibilityRole="button"
        accessibilityHint={t('send.limit.cancelHint')}
        style={({ pressed }) => [styles.stop, pressed && styles.dimmed]}>
        <Text style={styles.stopText}>{t('send.pdfReduce.stop')}</Text>
      </Pressable>
    </View>
  );
}

function ImportedPdfInfo({ prepared, limitLabel }: { prepared: PreparedSend | undefined; limitLabel: string }) {
  const { t } = useI18n();
  const styles = useThemedStyles(makeStyles);
  const pdf = prepared?.pdf;
  if (!pdf) return null;
  if (pdf.outcome === 'underLimit') {
    return (
      <Text style={styles.small}>
        {t('send.pdfReduce.underLimit', { size: formatBytes(pdf.originalBytes), limit: limitLabel })}
      </Text>
    );
  }
  if (pdf.outcome === 'reduced' && prepared) {
    return (
      <>
        <Text style={styles.small}>
          {t('send.pdfReduce.result', { size: formatBytes(prepared.bytes), original: formatBytes(pdf.originalBytes) })}
        </Text>
        <Text style={styles.small}>{t('send.pdfReduce.textKept')}</Text>
      </>
    );
  }
  return <Text style={styles.small}>{t('send.pdfAsIs')}</Text>;
}

// A row with a switch, read by VoiceOver as one switch (the whole row toggles it)
function SwitchRow({ label, value, onValueChange, disabled = false }: {
  label: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      onPress={() => onValueChange(!value)}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      style={styles.noteRow}>
      <Text style={styles.noteLabel}>{label}</Text>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Switch value={value} onValueChange={onValueChange} disabled={disabled} />
      </View>
    </Pressable>
  );
}

function Warning({ text }: { text: string }) {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const largeText = useLargeText(); // the sign above the text
  return (
    <View style={[styles.warning, largeText && styles.stackLarge]} accessible accessibilityLabel={text}>
      <Icon name="exclamationmark.triangle.fill" tintColor={WARNING_COLORS(theme).text} size={16} />
      <Text style={[styles.warningText, largeText && styles.fillLarge]}>{text}</Text>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  container: {
    paddingHorizontal: Spacing.side,
    paddingTop: 30,
  },
  // Android page: under the bar, as in "Nuovo documento"
  androidContent: {
    paddingTop: 8,
  },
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
  closePressed: {
    opacity: 0.8,
  },
  barSpace: {
    width: 44,
  },
  barTitle: {
    flexShrink: 1,
    textAlign: 'center',
    color: c.text,
    fontSize: 17,
    fontFamily: FONTS.semiBold,
  },
  flex: {
    flex: 1,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  // Large text: the leading picture or icon on its own line, the texts on the whole width under it
  stackLarge: {
    flexDirection: 'column',
    alignItems: 'flex-start',
  },
  fillLarge: {
    flex: 0,
    alignSelf: 'stretch',
  },
  thumb: {
    width: 52,
    height: 66,
    borderRadius: 8,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  thumbPhoto: {
    width: '100%',
    height: '100%',
  },
  miniPage: {
    width: 36,
    height: 48,
    borderRadius: 4,
    padding: 5,
    gap: 3,
    backgroundColor: '#FFFFFF',
    boxShadow: '0 3px 8px rgba(28, 30, 70, 0.12)',
  },
  miniTitle: {
    width: 14,
    height: 4,
    borderRadius: 2,
  },
  miniLine: {
    width: 22,
    height: 3,
    borderRadius: 2,
    backgroundColor: c.separator,
  },
  miniShort: {
    width: 18,
  },
  title: {
    fontSize: 18,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  meta: {
    flexShrink: 1,
    fontSize: 13,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  format: {
    marginTop: 18,
  },
  actions: {
    marginTop: 22,
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 18,
  },
  action: {
    width: '25%',
    alignItems: 'center',
    gap: 8,
  },
  actionLarge: {
    width: '33.33%', // larger text: three actions a row, labels on two lines
  },
  dimmed: {
    opacity: 0.5,
  },
  actionIcon: {
    width: 62,
    height: 62,
    borderRadius: 20,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionLabel: {
    fontSize: 13,
    fontFamily: FONTS.medium,
    color: c.text,
  },
  noteRow: {
    marginTop: 22,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: c.paleLilac,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  noteLabel: {
    flex: 1,
    fontSize: 14,
    fontFamily: FONTS.medium,
    color: c.text,
  },
  section: {
    marginTop: 22,
    marginBottom: 8,
    fontSize: 13,
    fontFamily: FONTS.regular,
    textTransform: 'uppercase',
    color: c.textSecondary,
  },
  small: {
    marginTop: 6,
    marginHorizontal: 4,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  unreachable: {
    marginTop: 12,
    padding: 14,
    gap: 12,
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: WARNING_COLORS(c).background,
  },
  unreachableHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  unreachableTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontFamily: FONTS.semiBold,
    color: WARNING_COLORS(c).text,
  },
  qualityRow: {
    marginTop: 10,
    marginHorizontal: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  qualityText: {
    flexShrink: 1,
    fontSize: 14,
    lineHeight: 19,
    fontFamily: FONTS.medium,
    color: c.text,
  },
  reduceBox: {
    marginTop: 10,
    gap: 10,
  },
  reduceText: {
    flexShrink: 1,
    fontSize: 14,
    lineHeight: 19,
    fontFamily: FONTS.medium,
    color: c.text,
  },
  stop: {
    alignSelf: 'flex-start',
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 24,
    backgroundColor: c.lilac,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopText: {
    fontSize: 15,
    fontFamily: FONTS.semiBold,
    color: c.indigo,
  },
  files: {
    marginTop: 14,
    gap: 4,
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  fileRowLarge: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 2,
    marginBottom: 6,
  },
  fileName: {
    flex: 1,
    fontSize: 14,
    fontFamily: FONTS.regular,
    color: c.text,
  },
  warning: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderCurve: 'continuous',
    backgroundColor: WARNING_COLORS(c).background,
  },
  warningText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 19,
    color: WARNING_COLORS(c).text,
  },
  cancel: {
    marginTop: 18,
    minHeight: 50,
    paddingVertical: 10,
    borderRadius: 25,
    backgroundColor: c.lilac,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontSize: 16,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
});
