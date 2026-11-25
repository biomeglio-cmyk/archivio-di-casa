import { Platform, type TextStyle } from 'react-native';

import { currentLanguage } from '@/i18n';

// Onest (Google Fonts, SIL OFL), loaded at runtime by useFonts in the root layout (so it works in
// Expo Go). Each weight is its own family: the keys below are the names useFonts registers.
export const FONTS = {
  regular: 'Onest_400Regular',
  medium: 'Onest_500Medium',
  semiBold: 'Onest_600SemiBold',
  bold: 'Onest_700Bold',
  // The "Sottomano" wordmark (Home header, opening screen, lock screen)
  wordmark: 'Onest_700Bold',
} as const;

const OUR_FAMILIES = new Set<string>(Object.values(FONTS));

// The Onest family for a fontWeight (a custom font has no weights of its own on iOS)
// With iOS "Testo in grassetto" (bold = true) every weight goes up a step, as the system font does
export function fontForWeight(weight: TextStyle['fontWeight'], bold = false): string {
  const base = weight === 'bold' ? 700 : weight === 'normal' || weight === undefined ? 400 : Number(weight);
  const value = bold ? Math.min(700, base + 200) : base;
  if (value >= 700) return FONTS.bold;
  if (value >= 600) return FONTS.semiBold;
  if (value >= 500) return FONTS.medium;
  return FONTS.regular;
}

// Letter spacing of the guide: +0.02em on text, +0.005em on large titles, +0.1em on uppercase labels
export const TRACKING = { text: 0.02, largeTitle: 0.005, label: 0.1 } as const;
const LARGE_TITLE_SIZE = 28;

export function letterSpacingFor(fontSize: number, uppercase = false): number {
  const em = uppercase ? TRACKING.label : fontSize >= LARGE_TITLE_SIZE ? TRACKING.largeTitle : TRACKING.text;
  return Math.round(fontSize * em * 100) / 100;
}

// An explicit Onest family one step heavier with "Testo in grassetto"
const HEAVIER: Record<string, string> = {
  [FONTS.regular]: FONTS.semiBold,
  [FONTS.medium]: FONTS.semiBold,
  [FONTS.semiBold]: FONTS.bold,
};
function boldFamily(family: string | undefined, bold: boolean): string | undefined {
  if (family === undefined || !bold) return family;
  return HEAVIER[family] ?? family;
}

// Onest family and guide letter spacing for a (flattened) text style. An explicit fontFamily that
// is not ours (the monospaced code font) or an explicit letterSpacing is kept as it is.
// Without a fontSize the spacing is computed on defaultSize (iOS body 17), or not set at all when
// defaultSize is undefined (a nested Text, which inherits it from its parent).
export function withOnest(style: TextStyle, defaultSize: number | undefined = 17, bold = false): TextStyle {
  const { fontWeight, fontFamily, letterSpacing, textTransform } = style;
  const fontSize = style.fontSize ?? defaultSize;
  const ours = fontFamily === undefined || OUR_FAMILIES.has(fontFamily);
  const family = ours ? (boldFamily(fontFamily, bold) ?? fontForWeight(fontWeight, bold)) : undefined;
  return {
    ...style,
    ...(ours && family !== undefined && familyStyle(family, style)),
    ...(letterSpacing === undefined &&
      fontSize !== undefined && { letterSpacing: letterSpacingFor(fontSize, textTransform === 'uppercase') }),
  };
}

const WEIGHT_OF: Record<string, TextStyle['fontWeight']> = {
  [FONTS.regular]: '400',
  [FONTS.medium]: '500',
  [FONTS.semiBold]: '600',
  [FONTS.bold]: '700',
};

// The style of one of our families. iOS: just the family (each weight is its own font).
// Android: no extra font padding above and below the letters (Onest's tall ascent would push the
// text down in fixed-height pills and chips), and in Greek the system font at the same weight:
// Onest has no Greek letters, and Android would mix them with Roboto glyph by glyph.
function familyStyle(family: string, style: TextStyle): TextStyle {
  if (Platform.OS !== 'android') return { fontFamily: family, fontWeight: undefined };
  const includeFontPadding = style.includeFontPadding ?? false;
  if (currentLanguage() === 'el') return { fontFamily: undefined, fontWeight: WEIGHT_OF[family], includeFontPadding };
  return { fontFamily: family, fontWeight: undefined, includeFontPadding };
}
