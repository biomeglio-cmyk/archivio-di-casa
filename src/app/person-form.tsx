import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { KeyboardAvoider } from '@/components/keyboard-avoider';
import { Icon } from '@/components/icon';
import { useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { pickPersonPhoto } from '@/capture/pick-files';
import { ActionSheet } from '@/components/action-sheet';
import { PersonAvatar } from '@/components/person-avatar';
import { PrimaryButton } from '@/components/primary-button';
import { RoundIconButton } from '@/components/round-icon-button';
import { Text, TextInput } from '@/components/text';
import { PERSON_ROLES, roleChoiceLabel } from '@/constants/person-roles';
import { cardSurface, type Palette, Spacing } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { getPerson, insertPerson, updatePerson } from '@/db/people';
import type { Person, PersonRole } from '@/db/types';
import { useConfirmDiscard, useHasChanged } from '@/hooks/use-confirm-discard';
import { useDbQuery } from '@/hooks/use-db-query';
import { deletePersonPhoto, storePersonPhoto } from '@/storage/person-photos';
import { useLargeText } from '@/hooks/use-large-text';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';
import { AndroidNavBarBackdrop, AndroidStatusBarBackdrop } from '@/components/android-bottom-inset';
import { useBottomInset, useTopInset } from '@/hooks/use-bottom-inset';

// "Nuova persona" (no id) or "Modifica persona" (?id=…)
export default function PersonFormScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const personId = id ? Number(id) : null;
  const { data: person } = useDbQuery((db) => (personId ? getPerson(db, personId) : Promise.resolve(null)), [personId]);

  // Editing: wait for the saved values before showing the form (it reads its initial values once)
  if (personId !== null && !person) return null;

  return <PersonForm person={person ?? null} />;
}

// The photo in the form: unchanged, a new one just chosen, or removed
type PhotoChange = { kind: 'keep' } | { kind: 'new'; uri: string } | { kind: 'remove' };

// docs/design/NuovoUtente.dc.html: back and the title, the round "Aggiungi foto" (dashed), "NOME",
// "CHI È" (Partner, Figlio o figlia…; our extra "Sono io" gives the "Tu" badge), the note and
// "Aggiungi alla famiglia"
function PersonForm({ person }: { person: Person | null }) {
  const { t } = useI18n();
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const db = useSQLiteContext();
  const topInset = useTopInset(); // Android: the status bar, also when the measured inset is 0
  const bottomInset = useBottomInset(); // Android: the navigation bar, also when the measured inset is 0
  const [name, setName] = useState(person?.name ?? '');
  const [role, setRole] = useState<PersonRole>(person?.role ?? 'partner');
  const [photo, setPhoto] = useState<PhotoChange>({ kind: 'keep' });
  const [rolesOpen, setRolesOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // Android: back asks before throwing away what was typed or chosen. Only on Android: on iOS this
  // page sheet keeps its swipe-down as it is.
  const fieldsChanged = useHasChanged({ name, role, photo });
  useConfirmDiscard(fieldsChanged && !saving);

  const canSave = name.trim().length > 0 && !saving;
  const hasPhoto = photo.kind === 'new' || (photo.kind === 'keep' && Boolean(person?.photoPath));
  const { fontScale } = useWindowDimensions();
  const largeText = useLargeText();
  const circle = largeText ? Math.min(140, Math.round(112 * Math.min(fontScale, 1.25))) : 112;
  const roleName = roleChoiceLabel(role);

  async function changePhoto() {
    try {
      const result = await pickPersonPhoto(hasPhoto);
      if (result === 'remove') setPhoto({ kind: 'remove' });
      else if (result) setPhoto({ kind: 'new', uri: result });
    } catch (error) {
      Alert.alert(t('personScreen.photoFailed'), String(error));
    }
  }

  async function save() {
    if (!canSave) return;
    setSaving(true);
    let storedPath: string | null = null;
    try {
      // New photo: square-resize and copy into people/ first; the database stores the relative path
      if (photo.kind === 'new') storedPath = await storePersonPhoto(photo.uri);
      const photoPath = photo.kind === 'new' ? storedPath : photo.kind === 'remove' ? null : (person?.photoPath ?? null);

      if (person) {
        await updatePerson(db, person.id, name, photoPath, role);
        // The old photo file goes only after the database points to the new state
        if (photo.kind !== 'keep' && person.photoPath) deletePersonPhoto(person.photoPath);
      } else {
        await insertPerson(db, name, photoPath, role);
      }
      router.back();
    } catch (error) {
      if (storedPath) deletePersonPhoto(storedPath);
      setSaving(false);
      Alert.alert(t('personForm.saveFailed'), String(error));
    }
  }

  return (
    <>
      <KeyboardAvoider>
        <ScrollView
          style={styles.screen}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={[
            styles.page,
            // Android: 'modal' is a full-screen page, under the status bar (an iOS page sheet is below it)
            Platform.OS === 'android' && { paddingTop: topInset + 24 },
            { paddingBottom: bottomInset + 36 },
          ]}>
          <View style={styles.bar}>
            <RoundIconButton symbol="chevron.left" accessibilityLabel={t('common.back')} color={theme.text} onPress={() => router.back()} />
            <Text style={styles.heading} accessibilityRole="header">
              {person ? t('personScreen.editPerson') : t('personForm.newPerson')}
            </Text>
            <View style={styles.barSpace} />
          </View>

          <View style={styles.photoRow}>
            {/* Always a circle. With large text it grows a little (up to 140), holds only the camera
                (or the photo) and the label goes under it, centered, wrapping between words */}
            <Pressable
              onPress={changePhoto}
              accessibilityRole="button"
              accessibilityLabel={hasPhoto ? t('personScreen.changePhoto') : t('personForm.addPhoto')}
              style={({ pressed }) => [styles.photoButton, pressed && styles.pressed]}>
              <View
                style={[
                  styles.photo,
                  { width: circle, height: circle, borderRadius: circle / 2 },
                  !hasPhoto && styles.photoEmpty,
                ]}>
                {hasPhoto ? (
                  <PersonAvatar
                    name={name}
                    photoPath={photo.kind === 'keep' ? person?.photoPath : null}
                    photoUri={photo.kind === 'new' ? photo.uri : null}
                    size={circle}
                  />
                ) : (
                  <>
                    <Icon name="camera" tintColor={theme.indigo} size={largeText ? 32 : 26} />
                    {!largeText && <Text style={styles.photoLabel}>{t('personForm.addPhoto')}</Text>}
                  </>
                )}
              </View>
              {largeText && (
                <Text style={[styles.photoLabel, styles.photoLabelBelow]}>
                  {hasPhoto ? t('personScreen.changePhoto') : t('personForm.addPhoto')}
                </Text>
              )}
            </Pressable>
          </View>

          {/* The field says "Nome" itself */}
          <Text style={styles.section} accessibilityElementsHidden importantForAccessibility="no">
            {t('personForm.name')}
          </Text>
          <View style={styles.field}>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder={t('personForm.namePlaceholder')}
              placeholderTextColor={theme.placeholder}
              autoFocus={!person}
              autoCapitalize="words"
              returnKeyType="done"
              accessibilityLabel={t('personForm.name')}
              style={styles.input}
            />
          </View>

          {/* The button says "Chi è: …" itself */}
          <Text style={styles.section} accessibilityElementsHidden importantForAccessibility="no">
            {t('personForm.role')}
          </Text>
          <Pressable
            onPress={() => setRolesOpen(true)}
            accessibilityRole="button"
            accessibilityLabel={t('personForm.roleA11y', { role: roleName })}
            style={({ pressed }) => [styles.field, styles.select, pressed && styles.pressed]}>
            <Text style={styles.selectText}>{roleName}</Text>
            <Icon name="chevron.down" tintColor={theme.textSecondary} size={15} weight="semibold" />
          </Pressable>

          <Text style={styles.note}>{t('personForm.note')}</Text>

          <PrimaryButton
            label={person ? t('common.save') : t('personForm.addToFamily')}
            disabled={!canSave}
            onPress={save}
            style={styles.save}
          />
        </ScrollView>
        <AndroidNavBarBackdrop />
        <AndroidStatusBarBackdrop />
      </KeyboardAvoider>

      <ActionSheet
        visible={rolesOpen}
        title={t('personForm.roleSheetTitle')}
        actions={PERSON_ROLES.map((r) => ({
          key: r,
          label: roleChoiceLabel(r),
          symbol: 'person',
          selected: r === role,
          onPress: () => setRole(r),
        }))}
        onClose={() => setRolesOpen(false)}
      />
    </>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: c.background,
  },
  page: {
    paddingTop: 24,
    paddingHorizontal: Spacing.side,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  heading: {
    flexShrink: 1,
    textAlign: 'center',
    fontSize: 17,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  barSpace: {
    width: 44,
  },
  photoRow: {
    marginTop: 20,
    alignItems: 'center',
  },
  photoButton: {
    alignItems: 'center',
    gap: 8,
    maxWidth: '100%',
  },
  photo: {
    // width, height and radius: the circle size (always a circle)
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    overflow: 'hidden',
  },
  photoEmpty: {
    padding: 8,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: c.dashed,
    backgroundColor: c.paleLilac,
  },
  photoLabel: {
    textAlign: 'center',
    fontSize: 13,
    fontFamily: FONTS.semiBold,
    color: c.indigo,
  },
  photoLabelBelow: {
    fontSize: 15,
  },
  pressed: {
    opacity: 0.7,
  },
  section: {
    marginTop: 22,
    fontSize: 13,
    fontFamily: FONTS.regular,
    textTransform: 'uppercase',
    color: c.textSecondary,
  },
  field: {
    ...cardSurface(c),
    marginTop: 10,
    minHeight: 56,
    paddingVertical: 8,
    borderRadius: 18,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
  input: {
    fontSize: 16,
    fontFamily: FONTS.medium,
    color: c.text,
  },
  select: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  selectText: {
    flexShrink: 1,
    fontSize: 16,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  note: {
    marginTop: 18,
    marginHorizontal: 4,
    fontSize: 13,
    lineHeight: 19,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  save: {
    marginTop: 26,
  },
});
