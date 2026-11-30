import { DateTimePicker } from '@expo/ui/community/datetime-picker';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import type { SFSymbol } from 'expo-symbols';
import { Icon } from '@/components/icon';
import { Fragment, useCallback, useState, type ReactNode } from 'react';
import { Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { SUPPORT_EMAIL, writeToSupport } from '@/actions/contact';
import { rateApp, turnOnAppLock } from '@/actions/app-actions';
import { openWebPage } from '@/actions/open-web-page';
import { SUPPORT_URL } from '@/constants/links';
import { daysSinceLastBackup } from '@/backup/backup-layout';
import { getCalendarSettings } from '@/calendar/calendar-settings';
import { resyncCalendarAlarms } from '@/calendar/calendar-sync';
import { FitLine } from '@/components/fit-line';
import { FreeUsageCard } from '@/components/free-usage-card';
import { Switch } from '@/components/switch';
import { NoBreakText } from '@/components/tile-title';
import { Text } from '@/components/text';
import { WhiteCard } from '@/components/white-card';
import { BRAND_COLOR } from '@/constants/brand';
import { type Palette, Spacing } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { rescheduleReminders, updateAppBadge } from '@/notifications/reminders';
import { disableAppLock, useAppLockEnabled } from '@/security/app-lock';
import { usePaletteId } from '@/settings/palette';
import { paletteName } from '@/constants/palettes';
import { getPreferences, savePreferences, type Preferences } from '@/settings/preferences';
import { setEmptyHomePreview, useEmptyHomePreview } from '@/settings/debug-previews';
import { DEBUG_TOOLS } from '@/settings/debug-tools';
import { getPurchaseState, isSimulating, restorePurchase, setSimulatePurchase, usePurchase } from '@/purchase/purchase-service';
import { setLimitPreview, useLimitPreview } from '@/settings/free-limit';
import { chooseAction } from '@/utils/action-sheet';
import { daysBefore } from '@/constants/deadline-options';
import type { ThemeMode } from '@/settings/theme-mode';
import { languageInfo } from '@/settings/language';
import { t, useI18n } from '@/i18n';
import { useLanguageSetting } from '@/i18n/use-language';
import { Segmented } from '@/components/segmented';
import { useLargeText } from '@/hooks/use-large-text';
import { useTheme, useThemeMode, useThemedStyles } from '@/hooks/use-theme';
import { useBottomInset, useTopInset } from '@/hooks/use-bottom-inset';
import { AndroidNavBarBackdrop, AndroidStatusBarBackdrop } from '@/components/android-bottom-inset';

// "Avviso predefinito": how many days before a deadline, for documents without their own value
const DAYS_OPTIONS = [1, 2, 3, 7, 15, 30, 60];

// Icon square colors of each section, from docs/design/Impostazioni.dc.html
// The icon squares of the sections: light and "Tema notte" values of the design guide
type Tint = { background: string; icon: string };
const TINTS = (p: Palette): Record<'security' | 'grey' | 'reminders' | 'backup' | 'info', Tint> => {
  const tint = (background: string, icon: string, darkBackground: string, darkIcon: string) =>
    p.isDark ? { background: darkBackground, icon: darkIcon } : { background, icon };
  return {
    security: { background: p.lilac, icon: p.indigo },
    grey: tint('#F0F1F5', '#4B5068', '#212339', '#B4B7CC'),
    reminders: tint('#FFF0E7', '#C2530F', '#2A1E24', '#FFB089'),
    backup: tint('#EAF2FE', '#2F62C8', '#18233D', '#9EC2FF'),
    info: tint('#E6F7F0', '#1F7A5A', '#14282A', '#7FE0BC'),
  };
};

// "Ripristina acquisto" from Impostazioni: the store is asked again; the answer in an alert
async function restoreAndTell(): Promise<void> {
  await restorePurchase();
  const { status, restoreResult, error } = getPurchaseState();
  if (status === 'restoring') return; // a second tap while the first is still asking
  // "Not owned" is said as such, also when a cached unlock stays (the 24-hour rule)
  if (restoreResult === 'none') Alert.alert(t('unlock.restoreNone'));
  else if (restoreResult === 'restored' || (status === 'unlocked' && !error)) Alert.alert(t('unlock.restored'));
  else if (error === 'network') Alert.alert(t('unlock.errorNetwork'));
  else if (error === 'unavailable' || status === 'unavailable') Alert.alert(t('unlock.unavailable'));
  else Alert.alert(t('unlock.errorOther'));
}

const daysLabel = daysBefore; // "1 giorno prima", "7 giorni prima"…

function timeLabel(hour: number, minute: number): string {
  return `${hour}:${String(minute).padStart(2, '0')}`;
}

function lastBackupLabel(days: number | null): string {
  if (days === null) return t('settings.lastBackup.never');
  if (days === 0) return t('settings.lastBackup.today');
  if (days === 1) return t('settings.lastBackup.yesterday');
  return t('settings.lastBackup.daysAgo', { count: days });
}

// "Impostazioni" (docs/design/Impostazioni.dc.html), from the side menu: free version card,
// SICUREZZA, PROMEMORIA, BACKUP, ASPETTO, INFORMAZIONI and the version. Our extras are inside the
// sections they belong to: "Numero sull'icona" and Calendario «Sottomano» in PROMEMORIA,
// "Colori delle categorie" (the palettes) in ASPETTO.
export default function SettingsScreen() {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const db = useSQLiteContext();
  const topInset = useTopInset(); // Android: the status bar, also when the measured inset is 0
  const bottomInset = useBottomInset(); // Android: the navigation bar, also when the measured inset is 0
  const { t, language } = useI18n();
  const lockEnabled = useAppLockEnabled();
  const paletteId = usePaletteId();
  const [preferences, setPreferences] = useState<Preferences>(getPreferences);
  const [notificationsBlocked, setNotificationsBlocked] = useState(false);
  const [timeOpen, setTimeOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // Hidden test switch: 5 taps on the version show "Anteprima limite gratuito"
  const limitPreview = useLimitPreview();
  const [versionTaps, setVersionTaps] = useState(0);
  const { state: purchase, unlocked } = usePurchase();
  const [simulating, setSimulating] = useState(isSimulating);
  const emptyHomePreview = useEmptyHomePreview();
  // Never in production builds (settings/debug-tools.ts)
  const showDebug = DEBUG_TOOLS && (versionTaps >= 5 || limitPreview || emptyHomePreview);
  // The calendar title while sync is on, null when it is off ("Spento", translated at render)
  const [calendarTitle, setCalendarTitle] = useState<string | null>(null);

  // Coming back from the iPhone Settings, Backup or Calendario: permission, dates and labels may have changed
  useFocusEffect(
    useCallback(() => {
      setNow(Date.now());
      const calendar = getCalendarSettings();
      setCalendarTitle(calendar.enabled && calendar.calendarTitle ? calendar.calendarTitle : null);
      Notifications.getPermissionsAsync().then((p) => setNotificationsBlocked(!p.granted && !p.canAskAgain));
    }, []),
  );

  // Saves a change and applies it at once: reminders and the icon number are rebuilt
  function update(change: Partial<Preferences>) {
    setPreferences(savePreferences(change));
    rescheduleReminders(db);
    updateAppBadge(db);
  }

  async function toggleReminders(enabled: boolean) {
    if (enabled) {
      const permission = await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowBadge: true, allowSound: true },
      });
      if (!permission.granted) {
        setNotificationsBlocked(!permission.canAskAgain);
        Alert.alert(
          t('settings.alerts.notificationsOffTitle'),
          t('settings.alerts.notificationsOffMessage'),
          [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('settings.alerts.openSettings'), onPress: () => Linking.openSettings() },
          ],
        );
        return;
      }
    }
    update({ remindersEnabled: enabled });
    // Calendar events: no alarm while the app reminds, the 9:00 alarm when it doesn't
    resyncCalendarAlarms(db);
  }

  function toggleLock(value: boolean) {
    if (value) turnOnAppLock();
    else disableAppLock();
  }

  async function chooseDefaultDays() {
    const index = await chooseAction(t('settings.defaultReminder'), DAYS_OPTIONS.map(daysLabel));
    if (index !== null) update({ defaultReminderDays: DAYS_OPTIONS[index] });
  }

  const reminderTime = new Date(2000, 0, 1, preferences.reminderHour, preferences.reminderMinute);
  const currentPalette = paletteName(paletteId);
  const version = Constants.expoConfig?.version ?? '1.0';
  const open = (href: Href) => router.push(href);
  const toggleSimulate = (on: boolean) => {
    setSimulatePurchase(on);
    setSimulating(on);
  };

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={[styles.content, { paddingTop: topInset + 8, paddingBottom: bottomInset + 40 }]}>
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t('common.back')}
          style={({ pressed }) => [styles.back, pressed && styles.pressed]}>
          <Icon name="chevron.left" tintColor={theme.text} size={20} weight="semibold" />
        </Pressable>
        <NoBreakText style={styles.title} accessibilityRole="header">
          {t('common.settings')}
        </NoBreakText>

        <View style={styles.card}>
          <FreeUsageCard variant="settings" />
        </View>

        <Section title={t('settings.sections.appearance')}>
          <ThemeRow />
          <LanguageRow onPress={() => open('/language')} />
          <SettingsRow
            symbol="paintpalette"
            tint={TINTS(theme).grey}
            label={t('settings.categoryColors')}
            value={currentPalette}
            onPress={() => open('/appearance')}
          />
        </Section>

        <Section title={t('settings.sections.security')}>
          <SettingsRow
            symbol="faceid"
            tint={TINTS(theme).security}
            label={t('settings.faceId')}
            subtitle={t('settings.faceIdSubtitle')}
            onPress={() => toggleLock(!lockEnabled)}
            checked={lockEnabled}
            trailing={<Switch value={lockEnabled} onValueChange={toggleLock} />}
          />
          <SettingsRow
            symbol="eye.slash"
            tint={TINTS(theme).grey}
            label={t('settings.hidePreviews')}
            subtitle={t('settings.hidePreviewsSubtitle')}
            onPress={() => update({ hidePreviews: !preferences.hidePreviews })}
            checked={preferences.hidePreviews}
            trailing={<Switch value={preferences.hidePreviews} onValueChange={(value) => update({ hidePreviews: value })} />}
          />
        </Section>

        <Section title={t('settings.sections.reminders')}>
          <SettingsRow
            symbol="bell"
            tint={TINTS(theme).reminders}
            label={t('settings.notifications')}
            onPress={() => toggleReminders(!preferences.remindersEnabled)}
            checked={preferences.remindersEnabled}
            trailing={<Switch value={preferences.remindersEnabled} onValueChange={toggleReminders} />}
          />
          <SettingsRow
            symbol="clock"
            tint={TINTS(theme).reminders}
            label={t('settings.reminderTime')}
            value={timeLabel(preferences.reminderHour, preferences.reminderMinute)}
            expanded={timeOpen}
            onPress={() => setTimeOpen((value) => !value)}
          />
          {/* Android: the Material time dialog, opened by the row and closed by OK or Cancel (an
              inline Material picker is a large clock dial, and display="spinner" is a text input) */}
          {timeOpen && Platform.OS === 'android' && (
            <DateTimePicker
              value={reminderTime}
              mode="time"
              presentation="dialog"
              is24Hour
              accentColor={BRAND_COLOR(theme)}
              themeVariant={theme.isDark ? 'dark' : 'light'}
              positiveButton={{ label: t('common.ok') }}
              negativeButton={{ label: t('common.cancel') }}
              onValueChange={(_, date) => {
                setTimeOpen(false);
                update({ reminderHour: date.getHours(), reminderMinute: date.getMinutes() });
              }}
              onDismiss={() => setTimeOpen(false)}
            />
          )}
          {timeOpen && Platform.OS !== 'android' && (
            <View style={styles.timePicker}>
              {/* Used on its own: this component creates its own Host */}
              <DateTimePicker
                value={reminderTime}
                mode="time"
                display="spinner"
                locale={languageInfo(language).locale.replace('-', '_')}
                accentColor={BRAND_COLOR(theme)}
                onValueChange={(_, date) => update({ reminderHour: date.getHours(), reminderMinute: date.getMinutes() })}
              />
            </View>
          )}
          <SettingsRow
            symbol="calendar"
            tint={TINTS(theme).reminders}
            label={t('settings.defaultReminder')}
            value={daysLabel(preferences.defaultReminderDays)}
            onPress={chooseDefaultDays}
          />
          <SettingsRow
            symbol="app.badge"
            tint={TINTS(theme).reminders}
            label={t('settings.iconBadge')}
            subtitle={t('settings.iconBadgeSubtitle')}
            onPress={() => update({ iconBadgeEnabled: !preferences.iconBadgeEnabled })}
            checked={preferences.iconBadgeEnabled}
            trailing={
              <Switch value={preferences.iconBadgeEnabled} onValueChange={(value) => update({ iconBadgeEnabled: value })} />
            }
          />
          <SettingsRow
            symbol="calendar.badge.plus"
            tint={TINTS(theme).reminders}
            label={t('settings.calendar')}
            value={calendarTitle ?? t('settings.calendarOff')}
            onPress={() => open('/calendar-settings')}
          />
          {notificationsBlocked && (
            <SettingsRow
              symbol="exclamationmark.triangle"
              tint={TINTS(theme).reminders}
              label={t('settings.notificationsBlocked')}
              subtitle={t('settings.notificationsBlockedSubtitle')}
              onPress={() => Linking.openSettings()}
            />
          )}
        </Section>

        <Section
          title={t('settings.sections.backup')}
          note={t('settings.backupNote')}>
          <SettingsRow
            symbol="icloud.and.arrow.up"
            tint={TINTS(theme).backup}
            label={t('settings.createBackup')}
            value={lastBackupLabel(daysSinceLastBackup(now))}
            onPress={() => open({ pathname: '/backup', params: { action: 'create' } })}
          />
          <SettingsRow
            symbol="arrow.down.to.line"
            tint={TINTS(theme).backup}
            label={t('settings.restoreBackup')}
            onPress={() => open({ pathname: '/backup', params: { action: 'restore' } })}
          />
        </Section>

        <Section title={t('settings.sections.info')}>
          {unlocked ? (
            <SettingsRow
              symbol="checkmark.seal"
              tint={TINTS(theme).info}
              label={t('settings.fullVersion')}
              value={t('settings.fullVersionValue')}
            />
          ) : (
            <SettingsRow
              symbol="arrow.clockwise"
              tint={TINTS(theme).info}
              label={purchase.status === 'restoring' ? t('unlock.restoring') : t('unlock.restore')}
              subtitle={t('settings.restorePurchaseSubtitle')}
              onPress={() => void restoreAndTell()}
            />
          )}
          <SettingsRow symbol="questionmark.circle" tint={TINTS(theme).info} label={t('settings.help')} onPress={() => open('/onboarding')} />
          <SettingsRow
            symbol="envelope"
            tint={TINTS(theme).info}
            label={t('contact.writeUs')}
            subtitle={SUPPORT_EMAIL}
            onPress={() => void writeToSupport()}
          />
          <SettingsRow
            symbol="globe"
            tint={TINTS(theme).info}
            label={t('contact.supportPage')}
            external
            onPress={() => void openWebPage(SUPPORT_URL)}
          />
          <SettingsRow symbol="lock" tint={TINTS(theme).info} label={t('settings.privacy')} onPress={() => open('/about')} />
          <SettingsRow symbol="doc.text" tint={TINTS(theme).info} label={t('settings.terms')} onPress={() => open('/terms')} />
          <SettingsRow symbol="star" tint={TINTS(theme).info} label={t('settings.rate')} onPress={rateApp} />
          {showDebug && (
            <SettingsRow
              symbol="ladybug"
              tint={TINTS(theme).info}
              label={t('settings.debug.simulatePurchase')}
              subtitle={t('settings.debug.simulatePurchaseSubtitle')}
              onPress={() => toggleSimulate(!simulating)}
              checked={simulating}
              trailing={<Switch value={simulating} onValueChange={toggleSimulate} />}
            />
          )}
          {showDebug && (
            <SettingsRow
              symbol="ladybug"
              tint={TINTS(theme).info}
              label={t('settings.debug.limitPreview')}
              subtitle={t('settings.debug.limitPreviewSubtitle')}
              onPress={() => setLimitPreview(!limitPreview)}
              checked={limitPreview}
              trailing={<Switch value={limitPreview} onValueChange={setLimitPreview} />}
            />
          )}
          {showDebug && (
            <SettingsRow
              symbol="ladybug"
              tint={TINTS(theme).info}
              label={t('settings.debug.emptyHome')}
              subtitle={t('settings.debug.emptyHomeSubtitle')}
              onPress={() => setEmptyHomePreview(!emptyHomePreview)}
              checked={emptyHomePreview}
              trailing={<Switch value={emptyHomePreview} onValueChange={setEmptyHomePreview} />}
            />
          )}
          {showDebug && (
            <SettingsRow
              symbol="ladybug"
              tint={TINTS(theme).info}
              label={t('settings.debug.onboarding')}
              subtitle={t('settings.debug.onboardingSubtitle')}
              onPress={() => open('/onboarding')}
            />
          )}
        </Section>

        <Pressable onPress={() => setVersionTaps((n) => n + 1)} accessibilityRole="text" hitSlop={10}>
          <Text style={styles.version}>{t('settings.version', { version })}</Text>
        </Pressable>
      </ScrollView>
      <AndroidNavBarBackdrop />
      <AndroidStatusBarBackdrop />
    </View>
  );
}

// "Tema" (updated Impostazioni design): moon in a lilac square, "Tema" and, when Automatico,
// "Segue l'impostazione del telefono"; under it Automatico / ☀ Chiaro / ☾ Scuro in a lilac pill
const THEME_MODES: ThemeMode[] = ['auto', 'light', 'dark'];

function ThemeRow() {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { mode, setMode } = useThemeMode();
  const { t } = useI18n();
  const large = useLargeText(); // the icon above the title
  return (
    <View style={styles.themeRow}>
      <View style={[styles.themeHead, large && styles.headLarge]}>
        <View style={[styles.icon, { backgroundColor: theme.lilac }]}>
          <Icon name="moon" tintColor={theme.indigo} size={19} />
        </View>
        <View style={styles.rowTexts}>
          <Text style={styles.rowLabel}>{t('settings.theme.title')}</Text>
          {mode === 'auto' && <Text style={styles.rowSubtitle}>{t('settings.theme.autoSubtitle')}</Text>}
        </View>
      </View>
      <Segmented
        accessibilityLabel={t('settings.theme.title')}
        values={[t('settings.theme.auto'), t('settings.theme.light'), t('settings.theme.dark')]}
        symbols={[undefined, 'sun.max', 'moon']}
        selectedIndex={THEME_MODES.indexOf(mode)}
        onChange={(index) => setMode(THEME_MODES[index])}
      />
    </View>
  );
}

// "Lingua": globe in a lilac square, the language in its own name on the right ("Automatica"
// under it when it follows the iPhone); it opens the searchable list (src/app/language.tsx)
function LanguageRow({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  const { t, language } = useI18n();
  const { setting } = useLanguageSetting();
  return (
    <SettingsRow
      symbol="globe"
      tint={{ background: theme.lilac, icon: theme.indigo }}
      label={t('language.title')}
      subtitle={setting === 'auto' ? t('language.autoSubtitle') : undefined}
      value={languageInfo(language).name}
      onPress={onPress}
    />
  );
}

// A section: grey capitals title, a white card of rows with inset separators, an optional note
function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  const rows = (Array.isArray(children) ? children : [children]).flat().filter(Boolean);
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      <WhiteCard style={styles.sectionCard}>
        {rows.map((row, index) => (
          <Fragment key={index}>
            {index > 0 && <View style={styles.separator} />}
            {row}
          </Fragment>
        ))}
      </WhiteCard>
      {note && <Text style={styles.note}>{note}</Text>}
    </View>
  );
}

type RowProps = {
  symbol: SFSymbol;
  tint: Tint;
  label: string;
  subtitle?: string;
  value?: string; // grey value on the right, before the chevron
  trailing?: ReactNode; // a switch instead of the chevron
  checked?: boolean; // with a switch: its value (VoiceOver reads the row as one switch)
  expanded?: boolean; // a row that opens something below it
  external?: boolean; // onPress opens a web page: an "open outside" arrow, read as a link
  onPress?: () => void;
};

// One row: 36pt icon square in the section color, label 16/500 (and 12 subtitle), then a value
// with a chevron, or a switch (the whole row toggles it). For VoiceOver the row is one element: a
// button ("Lingua, Italiano") or, with a switch, one switch with its state (the drawn one is hidden).
function SettingsRow({ symbol, tint, label, subtitle, value, trailing, checked, expanded, external = false, onPress }: RowProps) {
  const theme = useTheme();
  const { t } = useI18n();
  const styles = useThemedStyles(makeStyles);
  const isSwitch = checked !== undefined;
  // Large text: the icon square on its own line above the title, the texts get the whole width
  const large = useLargeText();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={isSwitch ? 'switch' : external ? 'link' : onPress ? 'button' : 'text'}
      accessibilityLabel={value ? `${label}, ${value}` : label}
      accessibilityHint={external ? [subtitle, t('webPage.hint')].filter(Boolean).join('. ') : subtitle}
      accessibilityState={isSwitch ? { checked } : expanded === undefined ? undefined : { expanded }}
      style={({ pressed }) => [styles.row, large && styles.rowLarge, pressed && onPress && styles.rowPressed]}>
      <View style={[styles.icon, { backgroundColor: tint.background }]}>
        <Icon name={symbol} tintColor={tint.icon} size={19} />
      </View>
      {value !== undefined && trailing === undefined ? (
        // Label and value on one line when they fit, else the value under the label (measured on
        // the title alone, so a long subtitle that wraps anyway doesn't push the value down)
        <FitLine
          style={large ? styles.mainLarge : undefined}
          startMeasure={<Text style={styles.rowLabel}>{label}</Text>}
          start={
            <View>
              <Text style={styles.rowLabel}>{label}</Text>
              {subtitle && <Text style={styles.rowSubtitle}>{subtitle}</Text>}
            </View>
          }
          end={
            <View style={styles.rowEnd}>
              <Text style={styles.rowValue}>{value}</Text>
              <Icon
                name={expanded ? 'chevron.down' : 'chevron.right'}
                tintColor={theme.textSecondary}
                size={16}
                weight="semibold"
              />
            </View>
          }
        />
      ) : trailing !== undefined ? (
        // A switch: next to the title when both fit on one line, else under it on the right (the
        // title then has the whole width and wraps only between words)
        <FitLine
          style={large ? styles.mainLarge : undefined}
          startMeasure={<Text style={styles.rowLabel}>{label}</Text>}
          endAlign="end"
          start={
            <View>
              <Text style={styles.rowLabel}>{label}</Text>
              {subtitle && <Text style={styles.rowSubtitle}>{subtitle}</Text>}
            </View>
          }
          end={
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              {trailing}
            </View>
          }
        />
      ) : (
        <View style={[styles.rowMain, large && styles.mainLarge]}>
          <View style={styles.rowTexts}>
            <Text style={styles.rowLabel}>{label}</Text>
            {subtitle && <Text style={styles.rowSubtitle}>{subtitle}</Text>}
          </View>
          <Icon
            name={external ? 'arrow.up.right.square' : expanded ? 'chevron.down' : 'chevron.right'}
            tintColor={theme.textSecondary}
            size={16}
            weight="semibold"
          />
        </View>
      )}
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
  back: {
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
  title: {
    marginTop: 22,
    fontSize: 30,
    lineHeight: 36,
    fontFamily: FONTS.bold,
    color: c.text,
  },
  card: {
    marginTop: 20,
  },
  section: {
    marginTop: 24,
  },
  sectionTitle: {
    fontSize: 13,
    fontFamily: FONTS.regular,
    textTransform: 'uppercase',
    color: c.textSecondary,
  },
  sectionCard: {
    marginTop: 10,
    paddingVertical: 4,
  },
  separator: {
    height: 1,
    marginLeft: 66,
    marginRight: 16,
    backgroundColor: c.separator,
  },
  note: {
    marginTop: 10,
    marginHorizontal: 6,
    fontSize: 13,
    lineHeight: 19,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 58,
    paddingVertical: 11,
    paddingHorizontal: 16,
  },
  rowPressed: {
    backgroundColor: c.paleLilac,
  },
  // Large text: icon square above, then the title (and its value or switch) across the whole row
  rowLarge: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 8,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  mainLarge: {
    flex: 0,
    alignSelf: 'stretch',
  },
  icon: {
    width: 36,
    height: 36,
    borderRadius: 11,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  themeRow: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    gap: 12,
  },
  themeHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  headLarge: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 8,
  },
  rowTexts: {
    flex: 1,
  },
  rowLabel: {
    fontSize: 16,
    fontFamily: FONTS.medium,
    color: c.text,
  },
  rowSubtitle: {
    fontSize: 12,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  rowEnd: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  rowValue: {
    flexShrink: 1,
    fontSize: 14,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  timePicker: {
    alignItems: 'center',
    paddingBottom: 8,
  },
  version: {
    marginTop: 22,
    fontSize: 12,
    fontFamily: FONTS.regular,
    textAlign: 'center',
    color: c.textSecondary,
  },
});
