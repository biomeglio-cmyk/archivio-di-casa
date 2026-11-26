import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useIsFocused } from 'expo-router';
import { ToastSlot } from '@/components/toast';
import { KeyboardAvoidingView, Modal, Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, ZoomIn } from 'react-native-reanimated';

import { ActionSheet } from '@/components/action-sheet';
import { Text, TextInput } from '@/components/text';
import { type Palette } from '@/constants/theme';
import { FONTS } from '@/constants/typography';
import { useTheme, useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';
import { registerDialogPresenter, type DialogRequest } from '@/utils/action-sheet';

// Draws the requests of chooseAction() (our ActionSheet) and promptText() (a dialog with one text
// field), on iOS and Android alike. One inside every screen of the root Stack (ScreenDialogs below,
// the focused screen answers) and one at the root as a fallback.
export function DialogHost({ active = true, fallback = false }: { active?: boolean; fallback?: boolean }) {
  const [request, setRequest] = useState<DialogRequest | null>(null);
  const [visible, setVisible] = useState(false);
  // Every request gets a fresh dialog (key): the text field starts from ITS value, not from what
  // was typed in an earlier one
  const [serial, setSerial] = useState(0);
  // The request on screen: answered null when another one replaces it or when this host goes
  // away (its screen closed), so no caller waits forever. Answers are kept once (once()).
  const pending = useRef<DialogRequest | null>(null);

  useEffect(() => {
    if (!active) return;
    return registerDialogPresenter((next) => {
      pending.current?.resolve(null);
      pending.current = next;
      setRequest(next);
      setSerial((n) => n + 1);
      setVisible(true);
    }, fallback);
  }, [active, fallback]);

  useEffect(
    () => () => {
      pending.current?.resolve(null);
      pending.current = null;
    },
    [],
  );

  if (!request) return null;

  if (request.kind === 'choose') {
    // The chosen option resolves after the sheet is gone (its next screen or alert is never hidden
    // behind it); closing without a choice (Annulla, tap outside, back) resolves null. A request
    // resolves only once (see once() in utils/action-sheet.ts), so the later null is ignored
    const settle = request.resolve;
    return (
      <ActionSheet
        visible={visible}
        title={request.title}
        actions={request.options.map((label, index) => ({
          key: String(index),
          label,
          destructive: request.extra.destructive === index,
          selected: request.extra.selected === undefined ? undefined : request.extra.selected === index,
          onPress: () => settle(index),
        }))}
        onClose={() => setVisible(false)}
        onDismissed={() => settle(null)}
      />
    );
  }

  return (
    <PromptDialog
      key={serial}
      visible={visible}
      title={request.title}
      message={request.extra.message}
      initialValue={request.extra.value ?? ''}
      confirmLabel={request.extra.confirmLabel}
      onDone={(value) => {
        setVisible(false);
        request.resolve(value);
      }}
    />
  );
}

type PromptProps = {
  visible: boolean;
  title: string;
  message?: string;
  initialValue: string;
  confirmLabel?: string;
  onDone: (value: string | null) => void;
};

// The dialog of the design (white, 30pt corners, title, explanation) with one text field,
// the full button and "Annulla" on lilac
function PromptDialog({ visible, title, message, initialValue, confirmLabel, onDone }: PromptProps) {
  const { t } = useI18n();
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [value, setValue] = useState(initialValue);

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={() => onDone(null)}>
      {/* The keyboard opens at once (autoFocus): the dialog moves up above it */}
      <KeyboardAvoidingView behavior="padding" style={styles.fill}>
      <Animated.View entering={FadeIn.duration(160)} style={styles.dim} accessibilityViewIsModal onAccessibilityEscape={() => onDone(null)}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => onDone(null)}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        />
        <Animated.View entering={ZoomIn.duration(180)} style={styles.dialog} accessibilityRole="alert">
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
          {message ? <Text style={styles.message}>{message}</Text> : null}
          <TextInput
            value={value}
            onChangeText={setValue}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={() => onDone(value)}
            accessibilityLabel={title}
            placeholderTextColor={theme.placeholder}
            selectionColor={theme.indigo}
            style={styles.input}
          />
          <Pressable
            onPress={() => onDone(value)}
            accessibilityRole="button"
            style={({ pressed }) => [styles.confirm, pressed && styles.pressed]}>
            <Text style={styles.confirmLabel}>{confirmLabel ?? t('common.ok')}</Text>
          </Pressable>
          <View style={styles.cancelWrap}>
            <Pressable
              onPress={() => onDone(null)}
              accessibilityRole="button"
              style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}>
              <Text style={styles.cancelLabel}>{t('common.cancel')}</Text>
            </Pressable>
          </View>
        </Animated.View>
      </Animated.View>
      </KeyboardAvoidingView>
      {/* Android: "Copiato" and other toasts above this Modal's window */}
      <ToastSlot />
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    fill: {
      flex: 1,
    },
    dim: {
      flex: 1,
      justifyContent: 'center',
      paddingHorizontal: 24,
      backgroundColor: c.isDark ? c.scrim : 'rgba(28, 30, 70, 0.42)',
    },
    dialog: {
      paddingTop: 24,
      paddingHorizontal: 22,
      paddingBottom: 20,
      borderRadius: 30,
      borderCurve: 'continuous',
      backgroundColor: c.surface,
      boxShadow: '0 20px 50px rgba(28, 30, 70, 0.25)',
    },
    title: {
      fontSize: 21,
      lineHeight: 27,
      fontFamily: FONTS.bold,
      textAlign: 'center',
      color: c.text,
    },
    message: {
      marginTop: 8,
      fontSize: 15,
      lineHeight: 22,
      fontFamily: FONTS.regular,
      textAlign: 'center',
      color: c.textOnLilac,
    },
    input: {
      marginTop: 18,
      minHeight: 52,
      borderRadius: 16,
      borderCurve: 'continuous',
      paddingHorizontal: 16,
      paddingVertical: 12,
      backgroundColor: c.lilac,
      fontSize: 16,
      fontFamily: FONTS.regular,
      color: c.text,
    },
    confirm: {
      marginTop: 18,
      minHeight: 54,
      borderRadius: 27,
      backgroundColor: c.indigo,
      alignItems: 'center',
      justifyContent: 'center',
    },
    confirmLabel: {
      color: '#FFFFFF',
      fontSize: 16,
      fontFamily: FONTS.semiBold,
    },
    cancelWrap: {
      marginTop: 8,
    },
    cancel: {
      minHeight: 52,
      borderRadius: 26,
      backgroundColor: c.lilac,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cancelLabel: {
      color: c.text,
      fontSize: 16,
      fontFamily: FONTS.semiBold,
    },
    pressed: {
      opacity: 0.75,
    },
  });

// The `screenLayout` of the root Stack: each screen with its own DialogHost, which answers while
// the screen is focused (on iOS the sheet must open from the screen on top)
export function ScreenDialogs({ children }: { children: ReactNode }) {
  const focused = useIsFocused();
  return (
    <>
      {children}
      <DialogHost active={focused} />
    </>
  );
}
