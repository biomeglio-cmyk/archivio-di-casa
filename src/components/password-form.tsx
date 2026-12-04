import * as ImagePicker from 'expo-image-picker';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import type { SFSymbol } from 'expo-symbols';
import { KeyboardAvoider } from '@/components/keyboard-avoider';
import { Icon } from '@/components/icon';
import { copyPassword } from '@/security/copy-password';
import { useState, type ReactNode } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { announce } from '@/a11y/accessibility';
import { scanDocument } from '@/capture/scan-document';
import { ColorPicker } from '@/components/color-picker';
import { PasswordPreviewTile } from '@/components/password-preview';
import { PrimaryButton } from '@/components/primary-button';
import { RoundIconButton } from '@/components/round-icon-button';
import { Switch } from '@/components/switch';
import { Text, TextInput } from '@/components/text';
import { WhiteCard } from '@/components/white-card';
import { GRADIENT_END, GRADIENT_START, PIN_TINT } from '@/constants/brand';
import {
  PASSWORD_COLORS,
  PASSWORD_GRADIENT,
  PASSWORD_ICONS,
  PASSWORD_INK,
  PASSWORD_NOTE,
  PASSWORD_TINT,
  passwordColorName,
  passwordIconName,
  passwordTypes,
  previewGradient,
  previewSymbol,
  typeMeta,
} from '@/constants/password-options';
import { cardSurface, type Palette, Spacing } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import {
  insertDocument,
  listCustomPasswordTypes,
  savePasswordFields,
  setPinned,
  setPreviewImage,
  updateDocument,
  type DocumentInput,
} from '@/db/documents';
import { listPeople } from '@/db/people';
import type { DocumentDetail, PasswordPreview, PasswordType } from '@/db/types';
import { useConfirmDiscard, useHasChanged } from '@/hooks/use-confirm-discard';
import { useDbQuery } from '@/hooks/use-db-query';
import { useLargeText } from '@/hooks/use-large-text';
import { useI18n } from '@/i18n';
import { authenticateToReveal } from '@/security/app-lock';
import { deletePassword, readPasswordForDisplay, savePassword } from '@/security/password-vault';
import { chooseAction } from '@/utils/action-sheet';
import { generatePassword, passwordStrength, wheelHex } from '@/utils/password-tools';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { systemScreen } from '@/security/system-screen';
import { AndroidNavBarBackdrop, AndroidStatusBarBackdrop } from '@/components/android-bottom-inset';
import { useBottomInset, useTopInset } from '@/hooks/use-bottom-inset';


type ImageChange = { kind: 'keep' } | { kind: 'new'; uri: string; source: 'scan' | 'gallery' } | { kind: 'remove' };

type Props = {
  existing: DocumentDetail | null; // null = "Nuova password"
  categoryId: number; // the Password category
  personId?: number | null; // "Aggiungi documento" from a person
  hasSavedPassword?: boolean; // editing an entry that has one in the Keychain
};

// "Nuova password" / "Modifica password" (docs/design/NuovaPassword.dc.html): the aqua note
// "Restano solo su questo telefono…", CHE COSA SALVI (Sito o app, Wi-Fi, PIN, Altro + the types
// written before; "Altro" asks "Che cos'è?"), NOME, ANTEPRIMA (7 colors + "Il tuo colore" with the
// wheel and the hex code, 12 icons, or an image: Scansiona / Dalla galleria), ACCESSO (user or
// network, the password with Mostra / Copia — after Face ID for a saved one — the strength bars and
// "Genera una password sicura"), SITO O APP (address) or the Wi-Fi "QR per gli ospiti", DI CHI È,
// NOTE, "Aggiungi ai preferiti", "Salva password". The fields follow the type exactly as the design.
// The password goes ONLY to the iOS Keychain.
export function PasswordForm({ existing, categoryId, personId: initialPerson = null, hasSavedPassword = false }: Props) {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const db = useSQLiteContext();
  const topInset = useTopInset(); // Android: the status bar, also when the measured inset is 0
  const bottomInset = useBottomInset(); // Android: the navigation bar, also when the measured inset is 0
  const large = useWindowDimensions().fontScale > 1.3; // larger text: 2 types per row, names on 2 lines
  // Large text: every leading icon on its own line, the texts and controls on the whole width under it
  const iconAbove = useLargeText();
  const { data: people } = useDbQuery(listPeople, []);
  const { data: customTypes } = useDbQuery(listCustomPasswordTypes, []);
  const info = existing?.password ?? null;

  const [type, setType] = useState<PasswordType>(info?.type ?? 'site');
  const [customType, setCustomType] = useState(info?.customType ?? '');
  const [title, setTitle] = useState(existing?.title ?? '');
  const [user, setUser] = useState(existing?.username ?? '');
  const [password, setPassword] = useState(''); // typed now; '' with a saved one = unchanged
  const [loadedSaved, setLoadedSaved] = useState(false); // the saved one was read after Face ID
  const [show, setShow] = useState(false);
  const [url, setUrl] = useState(info?.url ?? '');
  const [wifiQr, setWifiQr] = useState(info?.wifiQr ?? true);
  const [personId, setPersonId] = useState<number | null>(existing ? existing.personId : initialPerson);
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [pinned, setPinnedState] = useState(existing?.isPinned ?? false);
  // Preview
  const [color, setColor] = useState<string>(info?.preview.color ?? 'aqua');
  const [hex, setHex] = useState(info?.preview.hex ?? wheelHex(220, 0.85));
  const [icon, setIcon] = useState<string | null>(info?.preview.icon ?? null);
  const [image, setImage] = useState<ImageChange>({ kind: 'keep' });
  const [saving, setSaving] = useState(false);
  const [createdId, setCreatedId] = useState<number | null>(null); // see save()
  const [wheelDragging, setWheelDragging] = useState(false); // a finger on the color wheel: no scroll
  // Android: back asks before throwing away what was typed or chosen (no change on iOS). The saved
  // password shown after authenticating is not a change.
  const fieldsChanged = useHasChanged({
    type, customType, title, user, password: loadedSaved ? '' : password, url, wifiQr, personId, notes, pinned,
    color, hex, icon, image,
  });
  useConfirmDiscard(fieldsChanged && !saving);

  const meta = typeMeta(type);
  const isPin = type === 'pin';
  const savedImage = image.kind === 'keep' && Boolean(info?.preview.imagePath);
  const hasImage = image.kind === 'new' || savedImage;
  const preview: PasswordPreview = {
    color,
    hex: color === 'custom' ? hex : null,
    icon,
    imagePath: image.kind === 'keep' ? (info?.preview.imagePath ?? null) : null,
  };
  const [gradientTop, gradientBottom] = previewGradient(preview);
  const chosenSymbol = previewSymbol(preview, type);
  const keepsSaved = Boolean(existing) && hasSavedPassword && password === '' && !loadedSaved;
  const strength = passwordStrength(password, type, theme);
  const canSave = title.trim().length > 0 && !saving;

  function pickType(next: PasswordType, written?: string) {
    setType(next);
    setCustomType(written ?? (next === 'other' ? customType : ''));
    setShow(false);
    setIcon(null); // the icon follows the type until one is chosen
  }

  // ——— Accesso ———

  async function savedPassword(reason: string): Promise<string | null> {
    if (!existing) return null;
    if (!(await authenticateToReveal(reason))) return null;
    const value = await readPasswordForDisplay(existing.id);
    // Missing or unreadable: said, as in the detail (Mostra / Copia would otherwise do nothing)
    if (value === null) Alert.alert(t('passwordDetail.noPasswordTitle'), t('passwordDetail.noPasswordMessage'));
    return value;
  }

  async function toggleShow() {
    if (show) {
      setShow(false);
      return;
    }
    if (keepsSaved) {
      const value = await savedPassword(t('passwordForm.showPrompt'));
      if (value === null) return;
      setPassword(value);
      setLoadedSaved(true);
    }
    setShow(true);
    announce(t('a11y.passwordForm.shown'));
  }

  async function copy() {
    let value = password;
    if (keepsSaved) value = (await savedPassword(t('passwordForm.copyPrompt'))) ?? '';
    if (!value) return;
    try {
      await copyPassword(value);
    } catch {
      Alert.alert(t('backup.alerts.copyFailed')); // the clipboard refused it (rare)
      return;
    }
    Alert.alert(t('passwordForm.copiedTitle'), t('passwordForm.copiedMessage'));
  }

  function generate() {
    const value = generatePassword();
    setPassword(value);
    setShow(true);
    announce(t('a11y.passwordForm.generated', { strength: passwordStrength(value, type, theme).label }));
  }

  // ——— Anteprima ———

  async function scanImage() {
    const result = await scanDocument({ tip: false });
    if (result === 'cancelled') return;
    if (result === 'unavailable') {
      Alert.alert(t('passwordForm.scannerUnavailableTitle'), t('passwordForm.scannerUnavailableMessage'));
      return;
    }
    setImage({ kind: 'new', uri: result.pages[0], source: 'scan' });
  }

  async function galleryImage() {
    const result = await systemScreen(() => ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.85,
    }));
    if (!result.canceled && result.assets[0]) setImage({ kind: 'new', uri: result.assets[0].uri, source: 'gallery' });
  }

  function chooseColor(key: string) {
    setColor(key);
    if (hasImage) setImage({ kind: 'remove' });
  }

  // A preset key, or "Il tuo colore" as '#RRGGBB'
  function pickColor(value: string) {
    if (PASSWORD_COLORS.some((c) => c.key === value)) {
      chooseColor(value);
      return;
    }
    setHex(value);
    chooseColor('custom');
  }

  // ——— Persona ———

  async function choosePerson() {
    if (!people) return;
    const index = await chooseAction(t('passwordForm.sections.whose'), [t('common.wholeFamily'), ...people.map((p) => p.name)]);
    if (index !== null) setPersonId(index === 0 ? null : people[index - 1].id);
  }

  // ——— Salva ———

  async function save() {
    if (!canSave) return;
    setSaving(true);
    // A new entry already created by an earlier attempt that failed later (the preview image or
    // the Keychain): this attempt updates it instead of creating a second one
    const knownId = existing?.id ?? createdId;
    try {
      const input: DocumentInput = {
        title,
        categoryId,
        personId,
        number: existing?.number ?? null,
        expiresAt: existing?.expiresAt ?? null,
        reminderDays: existing?.reminderDays ?? null,
        repeat: existing?.repeat ?? null,
        notes,
        username: isPin ? null : user,
        coverMode: existing?.coverMode ?? null,
        coverColor: existing?.coverColor ?? null,
      };
      const id = knownId ?? (await insertDocument(db, input));
      if (knownId === null) {
        setCreatedId(id);
        // Ids are reused and Keychain items outlive the app (uninstall, restore): a NEW entry with
        // an empty field must not show an old password stored under its id
        await deletePassword(id);
      } else {
        await updateDocument(db, id, input);
      }
      await savePasswordFields(db, id, {
        type,
        customType: type === 'other' ? customType : null,
        url: type === 'site' ? url : null,
        wifiQr: type === 'wifi' && wifiQr,
        preview: { color: preview.color, hex: preview.hex, icon },
      });
      if (image.kind === 'new') await setPreviewImage(db, id, image.uri);
      if (image.kind === 'remove') await setPreviewImage(db, id, null);
      // Only to the Keychain; an empty field on an entry that has one keeps it as it is
      if (password !== '') await savePassword(id, password);
      if (pinned !== (existing?.isPinned ?? false)) await setPinned(db, id, pinned);
      router.back();
    } catch (error) {
      setSaving(false);
      Alert.alert(t('passwordForm.saveFailed'), error instanceof Error ? error.message : String(error));
    }
  }

  const types: { key: string; type: PasswordType; name: string; symbol: SFSymbol; written?: string }[] = [
    ...passwordTypes().map((item) => ({ key: item.id, type: item.id, name: item.name, symbol: item.symbol })),
    ...(customTypes ?? []).map((written) => ({
      key: `custom-${written}`,
      type: 'other' as const,
      name: written,
      symbol: 'key' as SFSymbol,
      written,
    })),
  ];
  const typeSelected = (item: (typeof types)[number]) =>
    item.written
      ? type === 'other' && customType.trim().toLowerCase() === item.written.toLowerCase()
      : item.type === type && (item.type !== 'other' || !(customTypes ?? []).some((w) => w.toLowerCase() === customType.trim().toLowerCase()));
  const personName = people?.find((p) => p.id === personId)?.name ?? t('common.wholeFamily');
  const masked = keepsSaved ? '••••••••' : '';

  return (
    <KeyboardAvoider>
      <ScrollView
        style={styles.screen}
        scrollEnabled={!wheelDragging}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[styles.page, { paddingTop: topInset + 8, paddingBottom: bottomInset + 36 }]}>
        <View style={styles.bar}>
          <RoundIconButton symbol="chevron.left" accessibilityLabel={t('common.back')} background={PASSWORD_TINT(theme)} color={theme.text} onPress={() => router.back()} />
          <Text style={styles.heading} accessibilityRole="header">
            {existing ? t('passwordForm.editTitle') : t('passwordForm.newTitle')}
          </Text>
          <View style={styles.barSpace} />
        </View>

        <View style={[styles.privacy, iconAbove && styles.stackLarge]}>
          <LinearGradient
            colors={PASSWORD_GRADIENT}
            start={GRADIENT_START}
            end={GRADIENT_END}
            style={styles.privacyIcon}
            accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Icon name="faceid" tintColor="#FFFFFF" size={26} />
          </LinearGradient>
          <Text style={[styles.privacyText, iconAbove && styles.fillLarge]}>{t('passwordForm.privacy')}</Text>
        </View>

        <Section>{t('passwordForm.sections.what')}</Section>
        <View style={styles.types} accessibilityRole="radiogroup" accessibilityLabel={t('passwordForm.typesLabel')}>
          {types.map((item) => {
            const on = typeSelected(item);
            return (
              <View key={item.key} style={[styles.typeCell, large && styles.typeCellLarge]}>
                <Pressable
                  onPress={() => pickType(item.type, item.written)}
                  accessibilityRole="radio"
                  accessibilityLabel={item.name}
                  accessibilityState={{ checked: on }}
                  style={[styles.typeButton, on && styles.typeOn]}>
                  {on && <LinearGradient colors={PASSWORD_GRADIENT} start={GRADIENT_START} end={GRADIENT_END} style={[StyleSheet.absoluteFill, styles.typeFill]} />}
                  {/* Chosen: not only the fill, a check mark too */}
                  {on && <SelectedMark />}
                  <Icon name={item.symbol} tintColor={on ? '#FFFFFF' : theme.iconGrey} size={22} />
                  <Text
                    style={[styles.typeName, on && styles.typeNameOn]}
                    numberOfLines={large ? 2 : 1}
                    adjustsFontSizeToFit={!large}
                    minimumFontScale={0.8}>
                    {item.name}
                  </Text>
                </Pressable>
              </View>
            );
          })}
        </View>
        {type === 'other' && (
          <>
            <View style={[styles.field, styles.whatField, iconAbove && styles.fieldLarge]}>
              <Icon name="questionmark.circle" tintColor={PASSWORD_INK(theme)} size={20} accessibilityElementsHidden />
              <TextInput
                value={customType}
                onChangeText={setCustomType}
                placeholder={t('passwordForm.customTypePlaceholder')}
                placeholderTextColor={theme.placeholder}
                accessibilityLabel={t('passwordForm.customTypeLabel')}
                style={[styles.input, iconAbove && styles.fillLarge]}
              />
            </View>
            <Text style={styles.hint}>{t('passwordForm.customTypeHint')}</Text>
          </>
        )}

        <Section>{t('passwordForm.sections.name')}</Section>
        <View style={[styles.field, styles.whiteField]}>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder={meta.namePlaceholder}
            placeholderTextColor={theme.placeholder}
            accessibilityLabel={t('passwordForm.sections.name')}
            style={styles.input}
          />
        </View>

        <Section>{t('passwordForm.sections.preview')}</Section>
        <WhiteCard style={styles.previewCard}>
          <View style={styles.previewHead}>
            <PasswordPreviewTile
              info={{ type, preview }}
              size={64}
              imageUri={image.kind === 'new' ? image.uri : null}
            />
            <View style={styles.flex}>
              <Text style={styles.previewTitle}>{t('passwordForm.previewTitle')}</Text>
              <Text style={styles.previewText}>{t('passwordForm.previewText')}</Text>
            </View>
          </View>

          <Text style={styles.small} accessibilityRole="header">
            {t('passwordForm.color')}
          </Text>
          <View style={styles.colors}>
            <ColorPicker
              presets={PASSWORD_COLORS.map((c) => ({ key: c.key, name: passwordColorName(c.key), colors: [c.top, c.bottom] as const }))}
              value={hasImage ? null : color === 'custom' ? hex : color}
              onChange={pickColor}
              columns={8}
              label={t('passwordForm.colorLabel')}
              onDraggingChange={setWheelDragging}
            />
          </View>

          <Text style={styles.small} accessibilityRole="header">
            {t('passwordForm.icon')}
          </Text>
          <View style={styles.icons} accessibilityRole="radiogroup" accessibilityLabel={t('passwordForm.iconLabel')}>
            {PASSWORD_ICONS.map((i) => {
              const on = !hasImage && i.symbol === chosenSymbol;
              return (
                <View key={i.key} style={styles.iconCell}>
                  <Pressable
                    onPress={() => {
                      setIcon(i.key);
                      if (hasImage) setImage({ kind: 'remove' });
                    }}
                    accessibilityRole="radio"
                    accessibilityLabel={passwordIconName(i.key)}
                    accessibilityState={{ checked: on }}
                    style={styles.iconButton}>
                    {on && (
                      <LinearGradient
                        colors={[gradientTop, gradientBottom]}
                        start={GRADIENT_START}
                        end={GRADIENT_END}
                        style={[StyleSheet.absoluteFill, styles.iconFill]}
                      />
                    )}
                    {on && <SelectedMark small />}
                    <Icon name={i.symbol} tintColor={on ? '#FFFFFF' : theme.iconGrey} size={20} />
                  </Pressable>
                </View>
              );
            })}
          </View>

          <Text style={styles.small} accessibilityRole="header">
            {t('passwordForm.image')}
          </Text>
          <View style={styles.imageButtons}>
            <ImageButton label={t('passwordForm.scan')} symbol="doc.viewfinder" on={image.kind === 'new' && image.source === 'scan'} onPress={scanImage} />
            <ImageButton label={t('passwordForm.gallery')} symbol="photo" on={image.kind === 'new' && image.source === 'gallery'} onPress={galleryImage} />
          </View>
          {hasImage && (
            <Pressable
              onPress={() => {
                setImage({ kind: 'remove' });
                announce(t('a11y.passwordForm.imageRemoved'));
              }}
              accessibilityRole="button"
              style={styles.removeImage}>
              <Text style={styles.removeImageText}>{t('passwordForm.removeImage')}</Text>
            </Pressable>
          )}
        </WhiteCard>

        <Section>{t('passwordForm.sections.access')}</Section>
        <WhiteCard style={styles.card}>
          {meta.userLabel !== null && (
            <>
              <View style={[styles.accessRow, iconAbove && styles.stackLarge]}>
                <IconBox symbol={meta.userSymbol} />
                <View style={[styles.flex, iconAbove && styles.fillLarge]}>
                  <Text style={styles.fieldLabel} accessibilityElementsHidden importantForAccessibility="no">
                    {meta.userLabel}
                  </Text>
                  <TextInput
                    value={user}
                    onChangeText={setUser}
                    placeholder={meta.userPlaceholder}
                    placeholderTextColor={theme.placeholder}
                    autoCapitalize="none"
                    autoCorrect={false}
                    textContentType="none"
                    accessibilityLabel={meta.userLabel}
                    style={styles.accessInput}
                  />
                </View>
              </View>
              <View style={[styles.separator, iconAbove && styles.insetLarge]} />
            </>
          )}
          <View style={[styles.accessRow, styles.passwordRow, iconAbove && styles.stackLarge]}>
            <IconBox symbol={isPin ? 'circle.grid.3x3' : 'key'} />
            {/* Label, field, show and copy: the rest of the row, or the whole width under the icon */}
            <View style={[styles.passwordMain, iconAbove && styles.fillLarge]}>
              <View style={styles.flex}>
                <Text style={styles.fieldLabel} accessibilityElementsHidden importantForAccessibility="no">
                  {meta.passwordLabel}
                </Text>
                <TextInput
                  value={password}
                  onChangeText={(text) => {
                    setPassword(text);
                    setLoadedSaved(false);
                  }}
                  placeholder={masked || (isPin ? '••••' : t('passwordForm.passwordPlaceholder'))}
                  placeholderTextColor={masked ? theme.text : theme.textSecondary}
                  secureTextEntry={!show}
                  keyboardType={isPin ? 'number-pad' : 'default'}
                  autoCapitalize="none"
                  autoCorrect={false}
                  textContentType="none" // no iOS "save password" prompt: it is not this app's login
                  accessibilityLabel={meta.passwordLabel}
                  style={[styles.accessInput, styles.passwordInput]}
                />
              </View>
              <Pressable onPress={toggleShow} accessibilityRole="button" accessibilityLabel={show ? t('passwordForm.hide') : t('passwordForm.show')} style={styles.eye}>
                <Icon name={show ? 'eye.slash' : 'eye'} tintColor={theme.iconGrey} size={20} />
              </Pressable>
              <Pressable onPress={copy} accessibilityRole="button" accessibilityLabel={t('passwordForm.copy')} style={styles.eye}>
                <Icon name="doc.on.doc" tintColor={theme.iconGrey} size={19} />
              </Pressable>
            </View>
          </View>
          <View style={[styles.strength, iconAbove && styles.insetLarge]}>
            <View style={styles.bars} accessibilityElementsHidden>
              {[0, 1, 2, 3].map((i) => (
                <View key={i} style={[styles.barPiece, { backgroundColor: !isPin && i < strength.level ? strength.color : theme.separator }]} />
              ))}
            </View>
            <Text style={[styles.strengthLabel, { color: strength.color }]}>
              {keepsSaved && !isPin ? t('passwordForm.saved') : strength.label}
            </Text>
          </View>
          {meta.canGenerate && (
            <View style={styles.generateRow}>
              <Pressable
                onPress={generate}
                accessibilityRole="button"
                hitSlop={4}
                style={({ pressed }) => [styles.generate, pressed && styles.pressed]}>
                <Icon name="wand.and.stars" tintColor={PASSWORD_INK(theme)} size={16} />
                <Text style={styles.generateText}>{t('passwordForm.generate')}</Text>
              </Pressable>
            </View>
          )}
        </WhiteCard>

        {type === 'site' && (
          <>
            <Section>{t('passwordForm.sections.site')}</Section>
            <View style={[styles.field, styles.whiteField, iconAbove && styles.fieldLarge]}>
              <Icon name="link" tintColor={theme.textSecondary} size={18} accessibilityElementsHidden />
              <TextInput
                value={url}
                onChangeText={setUrl}
                placeholder={t('passwordForm.urlPlaceholder')}
                placeholderTextColor={theme.placeholder}
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={t('passwordForm.urlLabel')}
                style={[styles.input, iconAbove && styles.fillLarge]}
              />
            </View>
          </>
        )}

        {type === 'wifi' && (
          <WhiteCard style={[styles.card, styles.wifiCard]}>
            {/* One element for VoiceOver: title, switch state, subtitle as hint */}
            <Pressable
              onPress={() => setWifiQr(!wifiQr)}
              accessibilityRole="switch"
              accessibilityLabel={t('passwordForm.wifiQrTitle')}
              accessibilityHint={t('passwordForm.wifiQrSubtitle')}
              accessibilityState={{ checked: wifiQr }}
              style={[styles.switchRow, iconAbove && styles.stackLarge]}>
              <IconBox symbol="qrcode" />
              <View style={[styles.flex, iconAbove && styles.fillLarge]}>
                <Text style={styles.rowTitle}>{t('passwordForm.wifiQrTitle')}</Text>
                <Text style={styles.rowSubtitle}>{t('passwordForm.wifiQrSubtitle')}</Text>
              </View>
              {/* Large text: under the texts, still on the right */}
              <View style={iconAbove && styles.switchLarge}>
                <Switch value={wifiQr} onValueChange={setWifiQr} accessibilityLabel={t('passwordForm.wifiQrTitle')} />
              </View>
            </Pressable>
          </WhiteCard>
        )}

        <Section>{t('passwordForm.sections.whose')}</Section>
        <WhiteCard style={styles.card}>
          <View style={[styles.personRow, iconAbove && styles.personLarge]}>
            <View style={[styles.iconBox, { backgroundColor: theme.lilac }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Icon name="person" tintColor={theme.indigo} size={19} />
            </View>
            <Text style={styles.personLabel} accessibilityElementsHidden importantForAccessibility="no">
              {t('passwordForm.person')}
            </Text>
            <Pressable onPress={choosePerson} accessibilityRole="button" accessibilityLabel={t('passwordForm.personA11y', { name: personName })} style={[styles.select, iconAbove && styles.selectLarge]}>
              <Text style={styles.selectText}>{personName}</Text>
              <Icon name="chevron.down" tintColor={theme.textSecondary} size={13} weight="semibold" />
            </Pressable>
          </View>
        </WhiteCard>

        <Section>{t('passwordForm.sections.notes')}</Section>
        <WhiteCard style={styles.notesCard}>
          <TextInput
            value={notes}
            onChangeText={setNotes}
            placeholder={meta.notePlaceholder}
            placeholderTextColor={theme.placeholder}
            multiline
            accessibilityLabel={t('passwordForm.sections.notes')}
            style={styles.notes}
          />
        </WhiteCard>

        <WhiteCard style={[styles.card, styles.favCard]}>
          <Pressable
            onPress={() => setPinnedState(!pinned)}
            accessibilityRole="switch"
            accessibilityLabel={t('passwordForm.favoriteTitle')}
            accessibilityHint={t('passwordForm.favoriteSubtitle')}
            accessibilityState={{ checked: pinned }}
            style={[styles.switchRow, iconAbove && styles.stackLarge]}>
            <View style={[styles.iconBox, { backgroundColor: PIN_TINT(theme) }]}>
              <Icon name={pinned ? 'heart.fill' : 'heart'} tintColor={theme.heart} size={19} />
            </View>
            <View style={[styles.flex, iconAbove && styles.fillLarge]}>
              <Text style={styles.rowTitle}>{t('passwordForm.favoriteTitle')}</Text>
              <Text style={styles.rowSubtitle}>{t('passwordForm.favoriteSubtitle')}</Text>
            </View>
            <View style={iconAbove && styles.switchLarge}>
              <Switch value={pinned} onValueChange={setPinnedState} accessibilityLabel={t('passwordForm.favoriteTitle')} />
            </View>
          </Pressable>
        </WhiteCard>

        <PrimaryButton label={t('passwordForm.saveButton')} disabled={!canSave} onPress={save} style={styles.save} />
        {!title.trim() && <Text style={styles.note}>{t('passwordForm.saveHint')}</Text>}
      </ScrollView>
      <AndroidNavBarBackdrop />
      <AndroidStatusBarBackdrop />
    </KeyboardAvoider>
  );
}

function Section({ children }: { children: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Text style={styles.section} accessibilityRole="header">
      {children}
    </Text>
  );
}

function IconBox({ symbol }: { symbol: SFSymbol }) {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.iconBox} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Icon name={symbol} tintColor={PASSWORD_INK(theme)} size={19} />
    </View>
  );
}

// The check mark in the corner of a chosen type or icon: the choice is not shown by the fill alone
function SelectedMark({ small = false }: { small?: boolean }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={[styles.mark, small && styles.markSmall]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Icon name="checkmark.circle.fill" tintColor="#FFFFFF" size={small ? 12 : 16} />
    </View>
  );
}

function ImageButton({ label, symbol, on, onPress }: { label: string; symbol: SFSymbol; on: boolean; onPress: () => void }): ReactNode {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      style={({ pressed }) => [styles.imageButton, pressed && styles.pressed]}>
      {on && <LinearGradient colors={PASSWORD_GRADIENT} start={GRADIENT_START} end={GRADIENT_END} style={[StyleSheet.absoluteFill, styles.imageFill]} />}
      {/* Chosen: a check mark instead of the icon, not only the fill */}
      <Icon name={on ? 'checkmark.circle.fill' : symbol} tintColor={on ? '#FFFFFF' : PASSWORD_INK(theme)} size={18} />
      <Text style={[styles.imageButtonText, on && { color: '#FFFFFF' }]}>{label}</Text>
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: c.background,
  },
  page: {
    paddingHorizontal: Spacing.side,
  },
  flex: {
    flex: 1,
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  heading: {
    fontSize: 17,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  barSpace: {
    width: 44,
  },
  privacy: {
    marginTop: 18,
    padding: 16,
    borderRadius: 22,
    borderCurve: 'continuous',
    backgroundColor: PASSWORD_TINT(c),
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  privacyIcon: {
    width: 52,
    height: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 6px 12px rgba(47, 163, 184, 0.28)',
  },
  privacyText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: FONTS.regular,
    color: PASSWORD_NOTE(c),
  },
  section: {
    marginTop: 24,
    fontSize: 13,
    fontFamily: FONTS.regular,
    textTransform: 'uppercase',
    color: c.textSecondary,
  },
  types: {
    marginTop: 10,
    marginHorizontal: -4,
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 8,
  },
  typeCell: {
    width: '25%',
    paddingHorizontal: 4,
  },
  typeCellLarge: {
    width: '50%',
  },
  mark: {
    position: 'absolute',
    top: 6,
    right: 6,
  },
  markSmall: {
    top: 3,
    right: 3,
  },
  typeButton: {
    minHeight: 74,
    paddingVertical: 8,
    borderRadius: 18,
    borderCurve: 'continuous',
    backgroundColor: c.elevated,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 4,
  },
  typeOn: {
    boxShadow: '0 6px 14px rgba(47, 163, 184, 0.30)',
  },
  typeFill: {
    borderRadius: 18,
  },
  typeName: {
    fontSize: 13,
    fontFamily: FONTS.semiBold,
    color: c.textSecondary,
  },
  typeNameOn: {
    color: '#FFFFFF',
  },
  field: {
    minHeight: 56,
    paddingHorizontal: 18,
    borderRadius: 18,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  whatField: {
    marginTop: 12,
    backgroundColor: PASSWORD_TINT(c),
  },
  whiteField: {
    ...cardSurface(c),
    marginTop: 10,
    borderRadius: 18,
  },
  input: {
    flex: 1,
    fontSize: 16,
    fontFamily: FONTS.medium,
    color: c.text,
  },
  hint: {
    marginTop: 8,
    marginHorizontal: 4,
    fontSize: 12,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  previewCard: {
    marginTop: 10,
    padding: 16,
  },
  previewHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  previewTitle: {
    fontSize: 15,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  previewText: {
    marginTop: 2,
    fontSize: 13,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  small: {
    marginTop: 18,
    fontSize: 12,
    fontFamily: FONTS.semiBold,
    textTransform: 'uppercase',
    color: c.textSecondary,
  },
  colors: {
    marginTop: 10,
  },
  icons: {
    marginTop: 10,
    marginHorizontal: -4,
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 8,
  },
  iconCell: {
    width: `${100 / 6}%`,
    paddingHorizontal: 4,
  },
  iconButton: {
    height: 44,
    borderRadius: 14,
    borderCurve: 'continuous',
    backgroundColor: c.elevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconFill: {
    borderRadius: 14,
  },
  imageButtons: {
    marginTop: 10,
    flexDirection: 'row',
    gap: 8,
  },
  imageButton: {
    flex: 1,
    minHeight: 48,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: PASSWORD_TINT(c),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  imageFill: {
    borderRadius: 16,
  },
  imageButtonText: {
    fontSize: 14,
    fontFamily: FONTS.semiBold,
    color: PASSWORD_INK(c),
  },
  removeImage: {
    marginTop: 8,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeImageText: {
    fontSize: 14,
    fontFamily: FONTS.semiBold,
    color: c.textSecondary,
  },
  card: {
    marginTop: 10,
    paddingVertical: 4,
  },
  accessRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  passwordRow: {
    paddingRight: 8,
  },
  passwordMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  // Large text: the leading icon on its own line, the texts on the whole width under it
  stackLarge: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 10,
  },
  fillLarge: {
    flex: 0,
    alignSelf: 'stretch',
  },
  switchLarge: {
    alignSelf: 'flex-end', // under the texts, still on the right
  },
  insetLarge: {
    marginLeft: 16, // no icon column to start after
  },
  fieldLarge: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 6,
    paddingVertical: 12,
  },
  personLarge: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 8,
  },
  selectLarge: {
    flex: 0, // under its label, on the whole width
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: PASSWORD_TINT(c),
    alignItems: 'center',
    justifyContent: 'center',
  },
  fieldLabel: {
    fontSize: 12,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  accessInput: {
    paddingVertical: 2,
    fontSize: 16,
    fontFamily: FONTS.medium,
    color: c.text,
  },
  passwordInput: {
    fontFamily: FONTS.semiBold,
  },
  eye: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  separator: {
    height: 1,
    marginLeft: 70,
    marginRight: 16,
    backgroundColor: c.separator,
  },
  strength: {
    marginLeft: 70,
    marginRight: 16,
    marginBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  bars: {
    flex: 1,
    flexDirection: 'row',
    gap: 4,
  },
  barPiece: {
    flex: 1,
    height: 5,
    borderRadius: 3,
  },
  strengthLabel: {
    fontSize: 12,
    fontFamily: FONTS.semiBold,
  },
  generateRow: {
    marginLeft: 70,
    marginRight: 16,
    marginBottom: 12,
    flexDirection: 'row',
  },
  generate: {
    minHeight: 38,
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 19,
    backgroundColor: PASSWORD_TINT(c),
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  generateText: {
    fontSize: 14,
    fontFamily: FONTS.semiBold,
    color: PASSWORD_INK(c),
  },
  pressed: {
    opacity: 0.7,
  },
  wifiCard: {
    marginTop: 12,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  rowTitle: {
    fontSize: 16,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  rowSubtitle: {
    fontSize: 13,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  personRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  personLabel: {
    minWidth: 72,
    fontSize: 15,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
  },
  select: {
    flex: 1,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: c.paleLilac,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  selectText: {
    flex: 1,
    fontSize: 16,
    fontFamily: FONTS.semiBold,
    color: c.text,
  },
  notesCard: {
    marginTop: 10,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  notes: {
    minHeight: 68,
    fontSize: 15,
    lineHeight: 22,
    fontFamily: FONTS.regular,
    color: c.text,
    textAlignVertical: 'top',
  },
  favCard: {
    marginTop: 12,
  },
  save: {
    marginTop: 24,
  },
  note: {
    marginTop: 8,
    fontSize: 13,
    fontFamily: FONTS.regular,
    color: c.textSecondary,
    textAlign: 'center',
  },
});
