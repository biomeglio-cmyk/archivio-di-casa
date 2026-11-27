import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/primary-button';
import { Text } from '@/components/text';
import { type Palette, Spacing } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';

// The database could not be opened or updated (storage full, a migration that failed…): instead
// of a crash at every launch (or a splash screen that never goes away), a plain screen that says
// so and lets the user try again after freeing space. Nothing has been changed: migrations run in
// transactions.
export function DatabaseError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const { t } = useI18n();
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  useEffect(() => {
    console.warn(`[db] could not open the database: ${error.message}`);
    // The native splash screen is hidden by SplashOverlay, which lives inside the database provider
    void SplashScreen.hideAsync().catch(() => undefined);
  }, [error]);
  return (
    <View style={[styles.screen, { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 24 }]}>
      <Text style={styles.title} accessibilityRole="header">
        {t('databaseError.title')}
      </Text>
      <Text style={styles.message}>{t('databaseError.message')}</Text>
      <PrimaryButton label={t('databaseError.retry')} onPress={onRetry} />
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    screen: {
      flex: 1,
      paddingHorizontal: Spacing.side,
      gap: 18,
      backgroundColor: c.background,
    },
    title: {
      fontSize: 24,
      fontFamily: FONTS.semiBold,
      color: c.text,
    },
    message: {
      fontSize: 16,
      lineHeight: 22,
      fontFamily: FONTS.regular,
      color: c.textSecondary,
    },
  });
