import { router } from 'expo-router';
import { Stack } from 'expo-router/stack';
import { HeaderButton } from '@/components/header-button';
import { AndroidBottomInset, AndroidNavBarBackdrop } from '@/components/android-bottom-inset';
import { Icon } from '@/components/icon';
import { Fragment, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { announce } from '@/a11y/accessibility';
import { useIconRow } from '@/components/icon-row';
import { Text } from '@/components/text';
import { WhiteCard } from '@/components/white-card';
import { BRAND_COLOR } from '@/constants/brand';
import { type Palette, Spacing } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';
import { useLanguageSetting } from '@/i18n/use-language';
import { LANGUAGE_INFO, languageInfo, resolveLanguage, type LanguageSetting } from '@/settings/language';

type Option = { setting: LanguageSetting; name: string; detail: string | null; search: string };

// Lowercase without accents: "Français" is found with "francais", "Čeština" with "cestina"
const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

// "Lingua" (Impostazioni › Aspetto): a searchable list. "Automatica" first (the iPhone language
// when the app has it, otherwise English), then every language in its own name. A tap applies
// it at once, in place, like the theme.
export default function LanguageScreen() {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const { setting, setSetting } = useLanguageSetting();
  const [query, setQuery] = useState('');
  const iconRow = useIconRow(); // larger text: the check under the language, on the right

  const automatic = languageInfo(resolveLanguage('auto'));
  const languages = [...LANGUAGE_INFO].sort((a, b) => a.name.localeCompare(b.name));
  const options: Option[] = [
    {
      setting: 'auto',
      name: t('language.auto'),
      detail: t('language.autoDetail', { language: automatic.name }),
      search: `${t('language.auto')} auto automatic`,
    },
    ...languages.map((l) => ({
      setting: l.code,
      name: l.name,
      // The English name under the native one, so everybody recognizes it ("Magyar · Hungarian")
      detail: l.code === 'en' ? null : l.english,
      search: `${l.name} ${l.english} ${l.code}`,
    })),
  ];
  const filter = (text: string) => {
    const needle = fold(text.trim());
    return needle ? options.filter((o) => fold(o.search).includes(needle)) : options;
  };
  const shown = filter(query);

  // VoiceOver: how many languages the search leaves
  function search(text: string) {
    setQuery(text);
    const found = filter(text).length;
    announce(found === 0 ? t('language.noResults', { query: text.trim() }) : t('search.results', { count: found }));
  }

  return (
    <>
      <Stack.SearchBar
        placeholder={t('language.search')}
        onChangeText={(event) => search(event.nativeEvent.text)}
        onCancelButtonPress={() => setQuery('')}
        hideWhenScrolling={false}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}>
        {shown.length === 0 ? (
          <Text style={styles.empty}>{t('language.noResults', { query: query.trim() })}</Text>
        ) : (
          <WhiteCard style={styles.card}>
            {shown.map((option, index) => {
              const selected = option.setting === setting;
              return (
                <Fragment key={option.setting}>
                  {index > 0 && <View style={styles.separator} />}
                  <Pressable
                    onPress={() => void setSetting(option.setting)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={option.detail ? `${option.name}, ${option.detail}` : option.name}
                    style={({ pressed }) => [styles.row, iconRow.row, pressed && styles.pressed]}>
                    <View style={[styles.texts, iconRow.texts]}>
                      <Text style={styles.name}>{option.name}</Text>
                      {option.detail && <Text style={styles.detail}>{option.detail}</Text>}
                    </View>
                    {selected && (
                      <Icon
                        name="checkmark"
                        tintColor={BRAND_COLOR(theme)}
                        size={18}
                        weight="semibold"
                        style={iconRow.trailingEnd}
                        accessibilityElementsHidden
                      />
                    )}
                  </Pressable>
                </Fragment>
              );
            })}
          </WhiteCard>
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
    },
    card: {
      paddingVertical: 4,
    },
    row: {
      minHeight: 52,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    pressed: {
      opacity: 0.6,
    },
    texts: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 16,
      fontFamily: FONTS.medium,
      color: c.text,
    },
    detail: {
      fontSize: 13,
      fontFamily: FONTS.regular,
      color: c.textSecondary,
    },
    separator: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: c.separator,
      marginLeft: 16,
    },
    empty: {
      marginTop: 24,
      textAlign: 'center',
      fontSize: 15,
      fontFamily: FONTS.regular,
      color: c.textSecondary,
    },
  });
