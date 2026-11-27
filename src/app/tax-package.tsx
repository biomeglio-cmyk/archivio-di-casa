import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, View } from 'react-native';

import { HeaderButton } from '@/components/header-button';
import { announce } from '@/a11y/accessibility';
import { AndroidBottomInset, AndroidNavBarBackdrop } from '@/components/android-bottom-inset';
import { PrimaryButton } from '@/components/primary-button';
import { SecondaryButton } from '@/components/secondary-button';
import { Choice, Group, Row } from '@/components/grouped-list';
import { Segmented } from '@/components/segmented';
import { ThemedText } from '@/components/themed-text';
import { WhiteCard } from '@/components/white-card';
import { type Palette, Spacing } from '@/constants/theme';
import { getCategory } from '@/db/categories';
import { useDbQuery } from '@/hooks/use-db-query';
import { useI18n } from '@/i18n';
import { formatBytes, loadSendPreferences, SIZE_LIMITS, sizeLimitLabel, type SizeLimit } from '@/send/send-preferences';
import { emailFiles, saveToFiles, shareFiles } from '@/send/deliver';
import type { PreparedFile } from '@/send/prepare';
import { forgetReductions, ReduceCancelled } from '@/send/reduce-pdf';
import { buildYearPackages, loadTaxItems, taxYears, yearTitle } from '@/send/tax-package';
import { chooseAction } from '@/utils/action-sheet';
import { useThemedStyles } from '@/hooks/use-theme';

const ALL_YEARS = 0; // "Tutti gli anni"

// "Invia al commercialista" (the button of the Spese 730 folder, and its "…" menu): every document
// of the folder divided by year. "Tutti gli anni" (default) makes one PDF per year, each with its
// index and total; one year makes just that PDF. PDFs that can't be merged go along, apart.
export default function TaxPackageScreen() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const { categoryId } = useLocalSearchParams<{ categoryId: string }>();
  const id = Number(categoryId);
  const { data: category } = useDbQuery((db) => getCategory(db, id), [id]);
  const { data: years } = useDbQuery((db) => taxYears(db, id), [id]);
  const [year, setYear] = useState(ALL_YEARS); // "Tutti gli anni" by default
  const { data: items } = useDbQuery((db) => loadTaxItems(db, id, year === ALL_YEARS ? null : year), [id, year]);
  const [limit, setLimit] = useState<SizeLimit>(() => loadSendPreferences().limit);
  const [progress, setProgress] = useState<string | null>(null);
  const stopRef = useRef<AbortController | null>(null); // Interrompi, or leaving the screen
  useEffect(
    () => () => {
      stopRef.current?.abort();
      forgetReductions(); // the versions remembered between limits are only for this screen
    },
    [],
  );

  const photos = items?.reduce((n, item) => n + item.files.filter((f) => f.kind === 'image').length, 0) ?? 0;
  const pdfs = items?.reduce((n, item) => n + item.files.filter((f) => f.kind === 'pdf').length, 0) ?? 0;
  const busy = progress !== null;

  // VoiceOver: each step of the preparation ("Preparo il PDF…", "Riduco le foto…")
  useEffect(() => {
    announce(progress);
  }, [progress]);
  const limitBytes = SIZE_LIMITS.find((l) => l.key === limit)?.bytes ?? null;

  // `allowOverLimit`: the user chose "Invia a…" after a limit that can't be reached
  async function prepare(allowOverLimit = false): Promise<void> {
    if (!items || !category) return;
    const stop = new AbortController();
    stopRef.current = stop;
    setProgress(t('taxPackageBuilder.progressFirst'));
    try {
      const result = await buildYearPackages(items, category.name, {
        limitBytes,
        allowOverLimit,
        signal: stop.signal,
        onProgress: (text) => !stop.signal.aborted && setProgress(text),
      });
      if (stop.signal.aborted) return; // Interrompi while the package was being built
      setProgress(null);
      // Over the limit even at the smallest: nothing is sent without asking
      if (result.unreachable.length > 0 && limitBytes !== null) {
        if (await confirmOverLimit(result.unreachable, limitBytes)) return prepare(true);
        return;
      }
      const label = year === ALL_YEARS ? category.name : yearTitle(category.name, year);
      const pdfs = result.years
        .map((y) =>
          t('taxPackage.yearLine', {
            title: yearTitle(category.name, y.year),
            pages: t('common.pages', { count: y.pages }),
            size: formatBytes(y.bytes),
          }),
        )
        .join('\n');
      const notes = [
        ...result.warnings,
        result.sentApart.length > 0
          ? t('taxPackage.sentApart', { count: result.sentApart.length, titles: result.sentApart.join(', ') })
          : null,
      ].filter(Boolean);
      await deliver(result.files, label, [pdfs, ...notes].join('\n\n'));
    } catch (error) {
      if (stop.signal.aborted || error instanceof ReduceCancelled) return; // Interrompi (a new run may be on)
      setProgress(null);
      Alert.alert(t('taxPackage.alerts.prepareFailed'), error instanceof Error ? error.message : String(error));
    }
  }

  // "Limite non raggiungibile": the smallest size of each year over the limit, then
  // "Invia a 1,4 MB" or Annulla (VoiceOver reads the alert)
  function confirmOverLimit(over: { year: number; minBytes: number }[], limit: number): Promise<boolean> {
    const largest = Math.max(...over.map((y) => y.minBytes));
    const lines = over.length > 1 ? over.map((y) => `${y.year}: ${formatBytes(y.minBytes)}`).join('\n') + '\n\n' : '';
    return new Promise((resolve) => {
      Alert.alert(
        t('taxPackage.unreachable.title'),
        lines + t('taxPackage.unreachable.message', { size: formatBytes(largest), limit: formatBytes(limit) }),
        [
          { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(false) },
          { text: t('send.limit.sendAt', { size: formatBytes(largest) }), onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      );
    });
  }

  // One file: the share sheet. Several (more years, or PDFs sent apart): iOS shares one file per
  // sheet, so the ways to send them TOGETHER come first: one email with every PDF attached, or all
  // saved in one folder of File; the share sheet one after another stays as the last choice.
  async function deliver(files: PreparedFile[], label: string, summary: string) {
    if (files.length === 1) {
      Alert.alert(t('taxPackage.alerts.ready'), summary, [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.share'),
          onPress: () =>
            void shareFiles(files, label).catch((error: unknown) =>
              Alert.alert(t('taxPackage.alerts.sendFailed'), error instanceof Error ? error.message : String(error)),
            ),
        },
      ]);
      return;
    }
    const choice = await chooseAction(t('taxPackage.readyMany', { count: files.length }), [
      t('taxPackage.choices.email'),
      t('taxPackage.choices.save'),
      t('taxPackage.choices.oneByOne'),
    ]);
    try {
      if (choice === 0 && !(await emailFiles(files, label, summary))) {
        Alert.alert(t('taxPackage.alerts.noMailTitle'), t('taxPackage.alerts.noMailMessage'));
      } else if (choice === 1 && (await saveToFiles(files))) {
        Alert.alert(t('taxPackage.alerts.savedToFiles'), files.map((f) => f.name).join('\n'));
      } else if (choice === 2) {
        await shareFiles(files, label);
      }
    } catch (error) {
      Alert.alert(t('taxPackage.alerts.sendFailed'), error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.intro}>
          {t('taxPackage.intro', { category: category?.name ?? t('categories.builtin.tax') })}
        </ThemedText>

        <Group
          footer={
            items
              ? items.length === 0
                ? t('taxPackage.noDocuments')
                : year === ALL_YEARS && years
                  ? t('taxPackage.summaryWithYears', {
                      documents: t('common.documents', { count: items.length }),
                      photos: t('common.photos', { count: photos }),
                      pdfs: t('taxPackage.pdfs', { count: pdfs }),
                      years: t('dates.years', { count: years.length }),
                    })
                  : t('taxPackage.summary', {
                      documents: t('common.documents', { count: items.length }),
                      photos: t('common.photos', { count: photos }),
                      pdfs: t('taxPackage.pdfs', { count: pdfs }),
                    })
              : undefined
          }>
          <Row label={t('taxPackage.year')} symbol="calendar" first>
            <Choice
              title={t('taxPackage.year')}
              value={year}
              options={[ALL_YEARS, ...(years ?? [])]}
              labelFor={(y) => (y === ALL_YEARS ? t('taxPackage.allYears') : String(y))}
              onChange={setYear}
            />
          </Row>
        </Group>

        <View style={styles.group}>
          <ThemedText type="smallBold" themeColor="textSecondary" style={styles.groupTitle} accessibilityRole="header">
            {t('taxPackage.maxPhotoSize')}
          </ThemedText>
          <Segmented
            accessibilityLabel={t('taxPackage.maxPhotoSize')}
            values={SIZE_LIMITS.map(sizeLimitLabel)}
            selectedIndex={SIZE_LIMITS.findIndex((l) => l.key === limit)}
            enabled={!busy}
            onChange={(index) => setLimit(SIZE_LIMITS[index].key)}
          />
          <ThemedText type="small" themeColor="textSecondary">
            {t('taxPackage.limitInfo')}
          </ThemedText>
        </View>

        {busy ? (
          <>
            <WhiteCard style={styles.progress} accessible accessibilityLabel={progress} accessibilityState={{ busy }}>
              <ActivityIndicator />
              <ThemedText themeColor="textSecondary">{progress}</ThemedText>
            </WhiteCard>
            <SecondaryButton
              label={t('send.pdfReduce.stop')}
              onPress={() => {
                stopRef.current?.abort();
                setProgress(null); // at once: the build stops at its next document
              }}
            />
          </>
        ) : (
          <PrimaryButton
            label={t('taxPackage.prepare')}
            symbol="square.and.arrow.up"
            disabled={!items?.length || !category}
            onPress={() => void prepare()}
          />
        )}
        <AndroidBottomInset />
      </ScrollView>
      <AndroidNavBarBackdrop />

      <HeaderButton placement="right" dismiss variant="done" label={t('common.done')} onPress={() => router.back()} />
    </>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  content: {
    paddingVertical: 16,
    paddingHorizontal: Spacing.side,
    paddingBottom: 48,
    gap: 24,
  },
  intro: {
    paddingHorizontal: 4,
  },
  group: {
    gap: 8,
  },
  groupTitle: {
    paddingHorizontal: 4,
  },
  progress: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
});
