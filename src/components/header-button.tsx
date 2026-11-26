import { Stack } from 'expo-router/stack';
import type { SFSymbol } from 'expo-symbols';
import { Platform, Pressable, StyleSheet } from 'react-native';

import { Icon } from '@/components/icon';
import { Text } from '@/components/text';
import { FONTS } from '@/constants/typography';
import { useTheme } from '@/hooks/use-theme';

// A button in the navigation bar of a screen. iOS: the native toolbar button, exactly as before
// (Stack.Toolbar). Android: Stack.Toolbar.Button draws NOTHING there without an image icon (no
// text buttons), so the action goes in the header as a text (or icon) button on the right.
// `dismiss`: a button that only closes the screen (Annulla, Fine): on Android the back arrow and
// the back gesture already do that, so it is not repeated. One action per screen on Android.
type Props = {
  placement: 'left' | 'right';
  onPress: () => void;
  label?: string; // the text (or the icon's accessibility label with `icon`)
  icon?: SFSymbol;
  disabled?: boolean;
  tintColor?: string;
  variant?: 'done';
  dismiss?: boolean;
};

export function HeaderButton({ placement, onPress, label, icon, disabled = false, tintColor, variant, dismiss = false }: Props) {
  if (Platform.OS !== 'android') {
    return (
      <Stack.Toolbar placement={placement}>
        {icon ? (
          <Stack.Toolbar.Button icon={icon} tintColor={tintColor} accessibilityLabel={label} disabled={disabled} onPress={onPress} />
        ) : (
          <Stack.Toolbar.Button variant={variant} tintColor={tintColor} disabled={disabled} onPress={onPress}>
            {label}
          </Stack.Toolbar.Button>
        )}
      </Stack.Toolbar>
    );
  }
  if (dismiss) return null;
  return (
    <Stack.Screen
      options={{
        headerRight: () => (
          <AndroidHeaderButton onPress={onPress} label={label} icon={icon} disabled={disabled} tintColor={tintColor} bold={variant === 'done'} />
        ),
      }}
    />
  );
}

function AndroidHeaderButton({ onPress, label, icon, disabled, tintColor, bold }: {
  onPress: () => void;
  label?: string;
  icon?: SFSymbol;
  disabled: boolean;
  tintColor?: string;
  bold: boolean;
}) {
  const theme = useTheme();
  const color = tintColor ?? theme.indigo;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={8}
      style={({ pressed }) => [styles.button, (pressed || disabled) && styles.dimmed]}>
      {icon ? (
        <Icon name={icon} tintColor={color} size={24} />
      ) : (
        <Text style={[styles.label, { color }, bold && styles.bold]} numberOfLines={1}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dimmed: {
    opacity: 0.4,
  },
  label: {
    fontSize: 16,
    fontFamily: FONTS.medium,
  },
  bold: {
    fontFamily: FONTS.semiBold,
  },
});
