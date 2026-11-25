import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet } from 'react-native';

// Android: the forms end above the keyboard. With edge-to-edge (always on) Android no longer
// shrinks the window when the keyboard opens, and automaticallyAdjustKeyboardInsets (used by the
// form ScrollViews on iOS) is iOS-only: the padding of KeyboardAvoidingView makes the ScrollView
// shorter instead, so every field can be scrolled into view. iOS: the children, unchanged.
export function KeyboardAvoider({ children }: { children: ReactNode }) {
  if (Platform.OS !== 'android') return children;
  return (
    <KeyboardAvoidingView behavior="padding" style={styles.fill}>
      {children}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
});
