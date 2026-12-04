import { Icon } from '@/components/icon';
import { useCallback, useEffect, useRef, useState } from 'react';
import { allowScreenCaptureAsync, preventScreenCaptureAsync } from 'expo-screen-capture';
import { Alert, AppState, Modal, Platform, Pressable, StyleSheet, View, type ViewProps } from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';

import { Text } from '@/components/text';
import { BRAND_COLOR } from '@/constants/brand';
import { FONTS } from '@/constants/typography';
import { t as translate, useI18n } from '@/i18n';
import {
  LOCK_AFTER_MS,
  dropAppLockIfNoScreenLock,
  isAppLockEnabled,
  unlockApp,
  unlockMethod,
  useAppLockEnabled,
  type UnlockMethod,
} from '@/security/app-lock';
import { systemScreenOpenSince } from '@/security/system-screen';
import { type Palette } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

// Android: a return from a system screen the app opened locks anyway after this long (several
// scanned pages or a long mail fit; Home pressed from that screen and a later return do not)
const SYSTEM_SCREEN_MAX_MS = 10 * 60_000;

// "Blocca con Face ID". Mounted once in the root layout, above everything.
// - locked: at a cold start, and back from the background after more than 1 minute.
//   The Face ID / passcode prompt starts by itself; the white button retries.
// - covered: while the app is inactive or in the background, the same red screen (without the
//   button) hides the documents, so the app switcher never shows them.
// FullWindowOverlay draws it in the window itself, so it also covers open sheets and modals,
// which a normal absolutely positioned View would not.
// Android (no FullWindowOverlay, no "inactive" state): a full-screen Modal, its own window above
// the app and its sheets, which the back button cannot close; and while the lock is on the window
// is marked secure (FLAG_SECURE), so the recent apps screen never shows the documents (the
// thumbnail is taken before the app could cover itself). Screenshots are blocked meanwhile too.
export function AppLock() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const enabled = useAppLockEnabled();
  const [locked, setLocked] = useState(isAppLockEnabled); // cold start: locked if the lock is on
  const [covered, setCovered] = useState(false);
  const [method, setMethod] = useState<UnlockMethod | null>(null); // null until known: "Sblocca"

  const lockedRef = useRef(locked); // the latest value, for the AppState listener
  const authenticating = useRef(false);
  const backgroundAt = useRef<number | null>(null);
  // Android: paused by a system screen the app opened (scanner, picker, share…), since then
  const systemScreenAt = useRef<number | null>(null);

  const setLockedBoth = useCallback((value: boolean) => {
    lockedRef.current = value;
    setLocked(value);
  }, []);

  const unlock = useCallback(async () => {
    if (authenticating.current) return; // one prompt at a time
    authenticating.current = true;
    try {
      const result = await unlockApp(translate('appLock.prompt'));
      if (result === 'unlocked') setLockedBoth(false);
      else if (result === 'lock-removed') {
        // No screen lock any more: the app lock was turned off, the app opens, and says why once
        setLockedBoth(false);
        tellAppLockTurnedOff();
      } else if (result === 'failed') {
        // Not a cancel (a system error, a prompt that could not start): a short message, the
        // button stays to try again. The same text as for the saved passwords.
        Alert.alert(translate('passwordDetail.authFailed'), undefined, [{ text: translate('common.ok') }]);
      }
    } catch (error) {
      // The prompt could not start: the button stays, to try again
      console.warn(`[lock] unlock prompt failed: ${String(error)}`);
    } finally {
      authenticating.current = false;
    }
  }, [setLockedBoth]);

  // Cold start: ask right away
  useEffect(() => {
    unlockMethod().then(setMethod);
    if (lockedRef.current) unlock();
  }, [unlock]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (!isAppLockEnabled()) {
        setCovered(false);
        return;
      }
      if (state === 'background') {
        // Android: a system screen opened by the app itself is not leaving the app (no cover
        // flashing behind it, no unlock on return); the recent apps screen is still hidden by
        // FLAG_SECURE. Pressing Home from such a screen can't be told apart, so a return after
        // SYSTEM_SCREEN_MAX_MS from its opening locks anyway.
        const systemSince = Platform.OS === 'android' ? systemScreenOpenSince() : null;
        if (systemSince !== null && backgroundAt.current === null) {
          systemScreenAt.current ??= systemSince;
          return;
        }
        backgroundAt.current ??= Date.now();
        setCovered(true);
      } else if (state === 'inactive') {
        // The Face ID prompt itself makes the app inactive: no need to cover the lock screen
        if (!authenticating.current) setCovered(true);
      } else if (state === 'active') {
        const away = backgroundAt.current;
        const systemSince = systemScreenAt.current;
        backgroundAt.current = null;
        systemScreenAt.current = null;
        if (away !== null && Date.now() - away > LOCK_AFTER_MS) setLockedBoth(true);
        if (systemSince !== null && Date.now() - systemSince > SYSTEM_SCREEN_MAX_MS) setLockedBoth(true);
        setCovered(false);
        // Ask by itself only when coming back to the app: the prompt closing (Annulla) also makes
        // the app active again, and asking then opened it again and again
        if (lockedRef.current && (away !== null || systemSince !== null)) unlock();
        // Not locked: the screen lock may have been removed meanwhile; then the app lock is turned
        // off at once, so the switch in Impostazioni is true (locked: unlock() checks it)
        else if (!lockedRef.current && !authenticating.current) {
          void dropAppLockIfNoScreenLock().then((dropped) => {
            if (dropped) tellAppLockTurnedOff();
          });
        }
      }
    });
    return () => subscription.remove();
  }, [unlock, setLockedBoth]);

  // Android: hide the content from the recent apps screen while the lock is on
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    if (enabled) void preventScreenCaptureAsync(SECURE_KEY);
    else void allowScreenCaptureAsync(SECURE_KEY);
  }, [enabled]);

  // Lock turned off from the Menu: nothing is shown. Turned on: the app is already unlocked.
  if (!enabled || (!locked && !covered)) return null;

  const label = method ? t(`appLock.unlockWith.${method}`) : t('appLock.unlock');

  return (
    <Cover>
      <View style={styles.screen}>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Icon name="lock.fill" tintColor="#FFFFFF" size={56} />
        </View>
        <Text style={styles.name} maxFontSizeMultiplier={1.5}>
          {'Sottomano' /* i18n-ignore: brand */}
        </Text>
        <Text style={styles.message} maxFontSizeMultiplier={2}>
          {t('appLock.message')}
        </Text>
        {locked && (
          <Pressable
            onPress={unlock}
            accessibilityRole="button"
            style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
            <Text style={styles.buttonText} maxFontSizeMultiplier={2}>
              {label}
            </Text>
          </Pressable>
        )}
      </View>
    </Cover>
  );
}

const SECURE_KEY = 'app-lock';

// Once, when the app lock turned itself off because the phone has no screen lock any more
function tellAppLockTurnedOff() {
  Alert.alert(translate('appLock.turnedOffTitle'), translate('appActions.lockUnavailableMessage'), [
    { text: translate('common.ok') },
  ]);
}

// What lifts the lock screen above everything: the window itself on iOS, a Modal on Android
function Cover({ children }: Pick<ViewProps, 'children'>) {
  if (Platform.OS === 'ios') {
    return <FullWindowOverlay unstable_accessibilityContainerViewIsModal>{children}</FullWindowOverlay>;
  }
  return (
    <Modal
      visible
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      // Back can't close it: only unlocking does
      onRequestClose={() => undefined}>
      {children}
    </Modal>
  );
}

// White text needs a deep blue: the night accent (#A99CFF) is too light under it
const LOCK_COLOR = (c: Palette) => (c.isDark ? c.gradient[0] : BRAND_COLOR(c));

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: LOCK_COLOR(c),
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 8,
  },
  name: {
    marginTop: 16,
    color: '#FFFFFF',
    fontSize: 40,
    lineHeight: 50,
    fontFamily: FONTS.wordmark,
  },
  message: {
    color: '#FFFFFF',
    fontSize: 17,
    textAlign: 'center',
    fontFamily: FONTS.medium,
  },
  button: {
    marginTop: 32,
    minHeight: 50,
    paddingHorizontal: 28,
    paddingVertical: 14,
    borderRadius: 25,
    backgroundColor: '#FFFFFF',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.8,
  },
  buttonText: {
    color: LOCK_COLOR(c),
    fontSize: 17,
    fontFamily: FONTS.semiBold,
    textAlign: 'center',
  },
});
