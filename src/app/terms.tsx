import { router } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';

import { HeaderButton } from '@/components/header-button';
import { SUPPORT_EMAIL, writeToSupport } from '@/actions/contact';
import { openWebPage } from '@/actions/open-web-page';
import { AndroidBottomInset, AndroidNavBarBackdrop } from '@/components/android-bottom-inset';
import { Group, Row } from '@/components/grouped-list';
import { ThemedText } from '@/components/themed-text';
import { type Palette, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';
import { TERMS_URL } from '@/constants/links';
import { FREE_LIMIT } from '@/settings/free-limit';

// "Termini d'uso" (Impostazioni › Informazioni): the main points, and the full terms on the site
// (constants/links.ts), in the browser.
export default function TermsScreen() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  return (
    <>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
        <ThemedText themeColor="textSecondary" style={styles.intro}>
          {t('terms.intro')}
        </ThemedText>
        <Group>
          <Row label={t('terms.free', { count: FREE_LIMIT })} symbol="gift" first />
          <Row label={t('terms.oneTime')} symbol="checkmark.seal" />
          <Row label={t('terms.yours')} symbol="lock.iphone" />
          <Row label={t('terms.backup')} symbol="icloud.and.arrow.up" />
          <Row label={t('terms.fullTerms')} symbol="doc.text" external onPress={() => void openWebPage(TERMS_URL)} />
        </Group>

        <Group title={t('contact.title')}>
          <Row label={t('contact.writeUs')} value={SUPPORT_EMAIL} symbol="envelope" onPress={() => void writeToSupport()} first />
        </Group>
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
    gap: 16,
  },
  intro: {
    paddingHorizontal: 4,
  },
});
