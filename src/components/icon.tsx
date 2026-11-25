import { SymbolView, type SFSymbol, type SymbolViewProps } from 'expo-symbols';

// The one icon component of the app. iOS (this file): the SF Symbol itself, exactly as before.
// Android (icon.android.tsx): the same name drawn as its Material Symbol (src/constants/android-icons.ts).
export type IconProps = Omit<SymbolViewProps, 'name'> & { name: SFSymbol };

// Fonts the icons need, loaded with the app fonts in the root layout (none on iOS)
export const ICON_FONTS: Record<string, number> = {};

export function Icon(props: IconProps) {
  return <SymbolView {...props} />;
}
