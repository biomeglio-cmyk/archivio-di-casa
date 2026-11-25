import { MaterialSymbols_400Regular } from '@expo-google-fonts/material-symbols/400Regular';
import { MaterialSymbols_400Regular_Filled } from '@expo-google-fonts/material-symbols/400Regular_Filled';
import type { SFSymbol, SymbolViewProps } from 'expo-symbols';
import { StyleSheet, Text, View } from 'react-native';

import { ANDROID_FALLBACK_GLYPH, ANDROID_ICONS } from '@/constants/android-icons';
import { useTheme } from '@/hooks/use-theme';

// Android: the SF Symbol name of the app drawn as its Material Symbol, a glyph of the Material
// Symbols font (outlined, or filled for the ".fill" symbols). Same box as SymbolView (size × size,
// default 24), never scaled by the system font size (like the iOS symbols), the glyph itself hidden from TalkBack.
export type IconProps = Omit<SymbolViewProps, 'name'> & { name: SFSymbol };

export const ICON_FONTS: Record<string, number> = {
  MaterialSymbols_400Regular,
  MaterialSymbols_400Regular_Filled,
};

export function Icon({ name, size = 24, tintColor, style, ...viewProps }: IconProps) {
  const theme = useTheme();
  const missing = !ANDROID_ICONS[name];
  if (missing && __DEV__) console.warn(`Icon: no Android glyph for "${name}" (src/constants/android-icons.ts)`);
  const [, code, filled] = ANDROID_ICONS[name] ?? ANDROID_FALLBACK_GLYPH;
  return (
    <View
      collapsable={false}
      {...viewProps}
      style={[styles.box, { width: size, height: size }, style]}>
      <Text
        allowFontScaling={false}
        accessible={false}
        importantForAccessibility="no"
        style={[
          styles.glyph,
          {
            fontFamily: filled ? 'MaterialSymbols_400Regular_Filled' : 'MaterialSymbols_400Regular',
            fontSize: size,
            lineHeight: size,
            color: tintColor ?? theme.text,
          },
        ]}>
        {String.fromCharCode(code)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  glyph: {
    includeFontPadding: false,
    textAlign: 'center',
  },
});
