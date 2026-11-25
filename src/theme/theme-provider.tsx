import Storage from 'expo-sqlite/kv-store';
import * as SystemUI from 'expo-system-ui';
import { createContext, useEffect, useState, type ReactNode } from 'react';
import { Appearance, Platform, useColorScheme } from 'react-native';

import { useAccessibilitySettings } from '@/a11y/accessibility';
import { setActiveDark } from '@/theme/active-theme';
import {
  DARK,
  DARK_HIGH_CONTRAST,
  LIGHT,
  LIGHT_HIGH_CONTRAST,
  readThemeMode,
  THEME_KEY,
  type Palette,
  type ThemeMode,
} from '@/constants/theme';

type ThemeState = {
  palette: Palette; // the active colors: light or "Tema notte" (docs/design-guide.md)
  mode: ThemeMode; // Impostazioni › Aspetto › Tema
  setMode: (mode: ThemeMode) => void;
};

export const ThemeContext = createContext<ThemeState>({ palette: LIGHT, mode: 'auto', setMode: () => undefined });

// Tells iOS the scheme, so the tab bar, the sheets and the alerts follow it too. Missing in
// react-native-web, where the app may be evaluated at build time (web export): skipped there.
function applyToSystem(mode: ThemeMode) {
  if (typeof Appearance.setColorScheme !== 'function') return;
  Appearance.setColorScheme(mode === 'auto' ? 'unspecified' : mode);
}

applyToSystem(readThemeMode()); // at start, before the first screen

// The theme of the whole app: our setting, and the phone (useColorScheme) for "Automatico".
// Changing it re-renders in place: the screens stay where they are, with the same stack.
export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>(readThemeMode);
  const dark = mode === 'auto' ? system === 'dark' : mode === 'dark';
  // iOS "Aumenta contrasto": the stronger version of the same palette
  const { increaseContrast } = useAccessibilitySettings();
  setActiveDark(dark); // for mapCategory (night tiles of Pastello), before the screens render
  const palette = increaseContrast ? (dark ? DARK_HIGH_CONTRAST : LIGHT_HIGH_CONTRAST) : dark ? DARK : LIGHT;

  // Android: the window behind every screen in the page color, so the night theme never flashes
  // white during transitions or behind the keyboard (edge-to-edge: the window shows through)
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    SystemUI.setBackgroundColorAsync(palette.background).catch(() => undefined);
  }, [palette.background]);

  function setMode(next: ThemeMode) {
    try {
      Storage.setItemSync(THEME_KEY, next);
    } catch {
      // the choice lasts until the app closes
    }
    applyToSystem(next);
    setModeState(next);
  }

  return <ThemeContext value={{ palette, mode, setMode }}>{children}</ThemeContext>;
}
