import { usePreventRemove } from 'expo-router';
import { useState } from 'react';
import { Alert, Platform } from 'react-native';

import { useI18n } from '@/i18n';

/**
 * True once `values` differ from what they were on the first render (compared as JSON).
 * For a form: whether something was typed or chosen since it opened.
 */
export function useHasChanged(values: unknown): boolean {
  const current = JSON.stringify(values);
  const [initial] = useState(current);
  return current !== initial;
}

/**
 * Android only: leaving a form with unsaved changes (system back, or its own back button) asks
 * first; "Discard" leaves, "Keep editing" stays. On iOS nothing changes: the full-screen forms
 * can't be swiped away, and the page sheets keep their swipe-down as it is.
 * `unsaved` must turn false before the form closes itself (after saving: include `!saving`).
 */
export function useConfirmDiscard(unsaved: boolean) {
  const { t } = useI18n();
  const [leaving, setLeaving] = useState(false);
  usePreventRemove(Platform.OS === 'android' && unsaved && !leaving, ({ repeat }) => {
    Alert.alert(t('discardChanges.title'), t('discardChanges.message'), [
      { text: t('discardChanges.keepEditing'), style: 'cancel' },
      {
        text: t('discardChanges.discard'),
        style: 'destructive',
        onPress: () => {
          setLeaving(true);
          repeat();
        },
      },
    ]);
  });
}
