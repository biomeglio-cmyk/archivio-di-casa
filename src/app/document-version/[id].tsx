import { router, useLocalSearchParams } from 'expo-router';
import { Stack } from 'expo-router/stack';
import { ScrollView, StyleSheet } from 'react-native';

import { AndroidBottomInset } from '@/components/android-bottom-inset';
import { filesLabel, Preview } from '@/components/document-detail';
import { ThemedText } from '@/components/themed-text';
import { type Palette, Spacing } from '@/constants/theme';
import { getDocumentDetail, getDocumentVersion, listVersionFiles } from '@/db/documents';
import { useDbQuery } from '@/hooks/use-db-query';
import { toISODate } from '@/utils/dates';
import { categoryTint } from '@/utils/colors';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';
import { useFormat } from '@/i18n/use-format';

// Modal "Versione precedente", from "Versioni precedenti" in the detail: the pages the document
// had before a "Rinnovato" with a new scan, with the deadline it had then. Read only. The same
// preview as the detail (first photo, or page 1 of a PDF drawn as an image; a protected or damaged
// PDF keeps the generic icon with its note) and "Foto, 3 pagine" / "PDF, 4 pagine"; a tap opens
// these pages in Visualizza (zoom, "Pag. X di N", "Apri con…").
export default function DocumentVersionScreen() {
  const { t } = useI18n();
  const fmt = useFormat();
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { id } = useLocalSearchParams<{ id: string }>();
  const versionId = Number(id);
  const { data: version } = useDbQuery((db) => getDocumentVersion(db, versionId), [versionId]);
  const { data: files } = useDbQuery((db) => listVersionFiles(db, versionId), [versionId]);
  const documentId = version?.documentId ?? 0;
  const { data: document } = useDbQuery((db) => getDocumentDetail(db, documentId), [documentId]);

  const open = () =>
    router.push({ pathname: '/view/[id]', params: { id: String(documentId), version: String(versionId) } });

  return (
    <>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
        {version && document && files && (
          <>
            <ThemedText style={styles.title} accessibilityRole="header">
              {document.title}
            </ThemedText>
            <ThemedText themeColor="textSecondary">
              {[
                t('documentVersion.replacedOn', { date: fmt.date(toISODate(new Date(version.archivedAt))) }),
                version.expiresAt ? t('documentVersion.expiredOn', { date: fmt.date(version.expiresAt) }) : null,
                filesLabel(files, t),
              ]
                .filter(Boolean)
                .join(' · ')}
            </ThemedText>
            <Preview
              document={document}
              files={files}
              tint={categoryTint(document.category.colors, theme).tint}
              onPress={files.length > 0 ? open : undefined}
            />
          </>
        )}
        <AndroidBottomInset />
      </ScrollView>

      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button variant="done" onPress={() => router.back()}>
          {t('common.done')}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
    </>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  content: {
    paddingVertical: 16,
    paddingHorizontal: Spacing.side,
    paddingBottom: 48,
    gap: 12,
  },
  title: {
    fontWeight: 600,
  },
});
