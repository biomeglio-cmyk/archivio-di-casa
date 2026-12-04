import { NavigationBar } from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import { CameraView, scanFromURLAsync, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { Image } from 'expo-image';
import { Icon } from '@/components/icon';
import { useRef, useState } from 'react';
import { Alert, Linking, Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useBottomInset } from '@/hooks/use-bottom-inset';

import { announce } from '@/a11y/accessibility';
import { Text } from '@/components/text';
import { cropToGuideFrame } from '@/capture/crop-photo';
import { guideFrameRect } from '@/capture/guide-frame';
import { pickImageUri } from '@/capture/pick-files';
import { PrimaryButton } from '@/components/primary-button';
import { GuideFrameOverlay } from '@/components/guide-frame-overlay';
import { FONTS } from '@/constants/typography';
import { CARD_BARCODE_TYPES } from '@/constants/card-colors';
import { useLargestPictureSize } from '@/capture/picture-size';
import { type Palette } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { useI18n } from '@/i18n';
import { useAndroidBackDiscardShots } from '@/hooks/use-android-back-discard-shots';

export type CardStep = 'front' | 'barcode';

// The code read by the camera (or from a QR photo); null = nothing read
export type ScannedCode = { value: string; type: string };

export type CardCaptureResult = {
  frontUri: string | null; // null = skipped
  barcodeUri: string | null; // the photo shown at the checkout; null = skipped
  code: ScannedCode | null;
};

type Props = {
  steps: CardStep[]; // ['front', 'barcode'] for a new card, one step to retake a photo
  onDone: (result: CardCaptureResult) => void;
  onCancel: () => void;
};


// Full-screen camera for a card: 1) the front, 2) the barcode, read live while framing it.
// The front here only when the iOS scanner is missing (start-add-card.ts): full sensor size,
// cropped to the card frame without resizing, JPEG 0.92 (crop-photo.ts); the automatic multi-camera
// device (macro where it works); tap to focus again. "Dalle foto" takes a shot made with the
// iPhone Camera app.
// Every shot gets a "Rifai / Usa" preview; both steps can use the photo library or be skipped.
// Android: light clock and battery over the dark camera page (iOS keeps the app's status bar)
export function CardCapture(props: Props) {
  return (
    <>
      {Platform.OS === 'android' && <StatusBar style="light" />}
      <NavigationBar style="light" />
      <CardCaptureContent {...props} />
    </>
  );
}

function CardCaptureContent({ steps, onDone, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const picture = useLargestPictureSize(cameraRef); // full sensor resolution, not the preview size
  const insets = useSafeAreaInsets();
  const bottomInset = useBottomInset(); // Android: never under the navigation buttons
  const { width, height } = useWindowDimensions();
  const frame = guideFrameRect(width, height);

  const [stepIndex, setStepIndex] = useState(0);
  const step = steps[stepIndex];
  const [result, setResult] = useState<CardCaptureResult>({ frontUri: null, barcodeUri: null, code: null });
  const [code, setCode] = useState<ScannedCode | null>(null); // last code seen by the camera
  const [previewUri, setPreviewUri] = useState<string | null>(null); // photo waiting for Rifai/Usa
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  // Android back with shots not saved yet: ask before discarding them
  useAndroidBackDiscardShots(previewUri !== null || result.frontUri !== null || result.barcodeUri !== null, onCancel);
  // Tap to focus: expo-camera has no "focus here", so a tap asks a new autofocus ('on' focuses
  // once, then back to continuous 'off') and shows a ring where the finger was
  const [focusMode, setFocusMode] = useState<'on' | 'off'>('off');
  const [focusRing, setFocusRing] = useState<{ x: number; y: number } | null>(null);

  function refocus(x: number, y: number) {
    setFocusRing({ x, y });
    setFocusMode('on');
    setTimeout(() => {
      setFocusMode('off');
      setFocusRing(null);
    }, 900);
  }

  // The scanner fires many times per second: update the state only when the code changes
  function onBarcodeScanned(scan: BarcodeScanningResult) {
    if (scan.data && scan.data !== code?.value) {
      setCode({ value: scan.data, type: scan.type });
      announce(t('cardCapture.read', { value: scan.data }));
    }
  }

  // Saves this step and goes to the next one, or finishes
  function next(uri: string | null) {
    const updated =
      step === 'front' ? { ...result, frontUri: uri } : { ...result, barcodeUri: uri, code: uri ? code : null };
    setPreviewUri(null);
    if (stepIndex + 1 < steps.length) {
      setResult(updated);
      setReady(false);
      setStepIndex(stepIndex + 1);
    } else {
      onDone(updated);
    }
  }

  async function shoot() {
    if (!cameraRef.current || !ready || busy) return;
    setBusy(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 1 });
      setPreviewUri(await cropToGuideFrame(photo, frame, { width, height }));
      announce(previewTitle(code));
    } catch (error) {
      // Not ready yet, app sent to the background mid-shot…: say so instead of nothing
      console.warn(`[camera] photo not taken: ${String(error)}`);
      Alert.alert(t('cameraCapture.shootFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function fromLibrary() {
    try {
      const uri = await pickImageUri();
      if (!uri) return;
      if (step === 'barcode') {
        // From a photo iOS can only read QR codes; other codes are typed in the form
        const found = await scanFromURLAsync(uri, CARD_BARCODE_TYPES).catch(() => []);
        const read = found[0]?.data ? { value: found[0].data, type: found[0].type } : null;
        setCode(read);
        setPreviewUri(uri);
        announce(previewTitle(read));
        return;
      }
      setPreviewUri(uri);
      announce(previewTitle(code));
    } catch (error) {
      Alert.alert(t('cardCapture.photoOpenFailed'), String(error));
    }
  }

  // What the preview says on top: "Si legge bene?" or the code read (also announced to VoiceOver)
  function previewTitle(read: ScannedCode | null): string {
    if (step === 'front') return t('cardCapture.frontCheck');
    return read ? t('cardCapture.read', { value: read.value }) : t('cardCapture.notRead');
  }

  // ---- Permission states ----

  if (!permission) {
    return <View style={styles.screen} />;
  }

  if (!permission.granted) {
    return (
      <View style={[styles.screen, styles.centered, { paddingTop: insets.top, paddingBottom: bottomInset }]}>
        <Icon name="camera" tintColor="#FFFFFF" size={44} accessibilityElementsHidden />
        <Text style={styles.permissionTitle}>{t('cardCapture.permissionTitle')}</Text>
        <Text style={styles.permissionText}>{t('cardCapture.permissionText')}</Text>
        <View style={styles.permissionButton}>
          <PrimaryButton
            label={permission.canAskAgain ? t('cardCapture.allow') : t('cardCapture.openSettings')}
            onPress={() => (permission.canAskAgain ? requestPermission() : Linking.openSettings())}
          />
        </View>
        <Pressable onPress={onCancel} hitSlop={12} accessibilityRole="button">
          <Text style={styles.link}>{t('common.cancel')}</Text>
        </Pressable>
      </View>
    );
  }

  // ---- Preview: Rifai / Usa ----

  if (previewUri) {
    return (
      <View style={styles.screen}>
        <Image source={{ uri: previewUri }} style={StyleSheet.absoluteFill} contentFit="contain" accessibilityIgnoresInvertColors />
        {/* On a dark band: readable over any photo */}
        <View style={[styles.topBar, styles.scrimBand, { paddingTop: insets.top + 8 }]}>
          <Text style={styles.instruction} accessibilityRole="header">
            {previewTitle(code)}
          </Text>
          {step === 'barcode' && !code && (
            <Text style={styles.hint}>{t('cardCapture.notReadHint')}</Text>
          )}
        </View>
        <View style={[styles.previewBar, { paddingBottom: bottomInset + 16 }]}>
          <Pressable style={styles.secondaryButton} onPress={() => setPreviewUri(null)} accessibilityRole="button">
            <Text style={styles.secondaryLabel}>{t('cardCapture.retake')}</Text>
          </Pressable>
          <View style={styles.flex}>
            <PrimaryButton label={t('cardCapture.use')} onPress={() => next(previewUri)} />
          </View>
        </View>
      </View>
    );
  }

  // ---- Camera ----

  return (
    <View style={styles.screen}>
      <CameraView
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        facing="back"
        // No selectedLens: on iPhones with macro, expo-camera picks the virtual back camera
        // (triple / dual wide), which switches to macro by itself when the card is close
        autofocus={focusMode}
        pictureSize={picture.pictureSize}
        onCameraReady={() => {
          setReady(true);
          picture.onReady();
        }}
        // The camera could not start (another app holds it, a device policy, a hardware error):
        // said, then back, instead of a black picture with a shutter that never wakes up
        onMountError={() =>
          Alert.alert(t('cameraCapture.unavailableTitle'), t('cameraCapture.unavailableMessage'), [
            { text: t('common.ok'), onPress: () => onCancel() },
          ], { cancelable: false })
        }
        barcodeScannerSettings={step === 'barcode' ? { barcodeTypes: CARD_BARCODE_TYPES } : undefined}
        onBarcodeScanned={step === 'barcode' ? onBarcodeScanned : undefined}
      />
      <GuideFrameOverlay frame={frame} />
      {/* Tap anywhere on the picture to focus again */}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={(e) => refocus(e.nativeEvent.locationX, e.nativeEvent.locationY)}
        accessibilityRole="button"
        accessibilityLabel={t('cardCapture.focus')}
      />
      {focusRing && <View pointerEvents="none" style={[styles.focusRing, { left: focusRing.x - 36, top: focusRing.y - 36 }]} />}

      <View style={[styles.topBar, styles.topBarRow, { paddingTop: insets.top + 8 }]}>
        <Pressable
          onPress={onCancel}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          style={styles.scrimRound}>
          <Icon name="xmark" tintColor="#FFFFFF" size={22} />
        </Pressable>
        {steps.length > 1 && (
          <Text style={[styles.stepCount, styles.scrimPill]}>{t('cardCapture.stepCount', { current: stepIndex + 1, total: steps.length })}</Text>
        )}
      </View>

      <View style={[styles.overFrame, styles.scrimBox, { bottom: height - frame.y + 12 }]} pointerEvents="none">
        <Text style={styles.instruction}>{t(`cardCapture.steps.${step}`)}</Text>
        {step === 'front' && <Text style={styles.hint}>{t('cardCapture.frameHint')}</Text>}
      </View>

      {step === 'barcode' && (
        <View
          style={[styles.codeBadge, { top: frame.y + frame.height + 16 }, code && styles.codeBadgeFound]}
          pointerEvents="none"
          accessible>
          <Icon name={code ? 'checkmark.circle.fill' : 'barcode.viewfinder'} tintColor="#FFFFFF" size={18} />
          <Text style={styles.codeText} numberOfLines={3}>
            {code ? t('cardCapture.read', { value: code.value }) : t('cardCapture.searching')}
          </Text>
        </View>
      )}

      <View style={[styles.cameraBar, { paddingBottom: bottomInset + 24 }]}>
        <View style={styles.sideSlot}>
          <Pressable
            onPress={fromLibrary}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('cardCapture.chooseFromPhotos')}
            style={styles.scrimRound}>
            <Icon name="photo.on.rectangle" tintColor="#FFFFFF" size={28} />
          </Pressable>
        </View>
        <Pressable
          onPress={shoot}
          disabled={!ready || busy}
          accessibilityRole="button"
          accessibilityLabel={t('cardCapture.shoot')}
          accessibilityState={{ disabled: !ready || busy, busy }}
          style={({ pressed }) => [styles.shutter, (pressed || busy) && styles.shutterPressed]}>
          <View style={styles.shutterInner} />
        </Pressable>
        <View style={styles.sideSlot}>
          <Pressable onPress={() => next(null)} hitSlop={12} accessibilityRole="button" style={styles.scrimButton}>
            <Text style={styles.link}>{t('cardCapture.skip')}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  focusRing: {
    position: 'absolute',
    width: 72,
    height: 72,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: '#FFD60A',
  },
  screen: {
    flex: 1,
    backgroundColor: '#000000',
  },
  centered: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    paddingHorizontal: 32,
  },
  flex: {
    flex: 1,
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 20,
    gap: 6,
  },
  topBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  stepCount: {
    color: '#FFFFFF',
    fontSize: 15,
    fontFamily: FONTS.medium,
  },
  overFrame: {
    position: 'absolute',
    left: 24,
    right: 24,
    gap: 4,
  },
  instruction: {
    color: '#FFFFFF',
    fontSize: 20,
    fontFamily: FONTS.semiBold,
    textAlign: 'center',
  },
  hint: {
    color: '#FFFFFF', // on the 55% black scrim: readable over a white scene
    fontSize: 15,
    textAlign: 'center',
  },
  codeBadge: {
    position: 'absolute',
    alignSelf: 'center',
    maxWidth: '86%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  codeBadgeFound: {
    backgroundColor: 'rgba(24, 120, 60, 0.92)', // white text at WCAG AA
  },
  // Dark backgrounds that keep white text readable over the camera or a photo
  scrimBand: {
    paddingBottom: 12,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  scrimBox: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 18,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  scrimPill: {
    overflow: 'hidden',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 14,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  scrimRound: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  scrimButton: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 22,
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  codeText: {
    flexShrink: 1,
    color: '#FFFFFF',
    fontSize: 16,
    fontFamily: FONTS.medium,
  },
  cameraBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 32,
  },
  sideSlot: {
    minWidth: 64,
    alignItems: 'center',
  },
  shutter: {
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 4,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterPressed: {
    opacity: 0.6,
  },
  shutterInner: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#FFFFFF',
  },
  previewBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 16,
    backgroundColor: 'rgba(0, 0, 0, 0.75)', // white labels stay readable over a white card
  },
  secondaryButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
  },
  secondaryLabel: {
    color: '#FFFFFF',
    fontSize: 17,
    fontFamily: FONTS.semiBold,
  },
  link: {
    color: '#FFFFFF',
    fontSize: 17,
    fontFamily: FONTS.medium,
  },
  permissionTitle: {
    color: '#FFFFFF',
    fontSize: 22,
    fontFamily: FONTS.bold,
  },
  permissionText: {
    color: 'rgba(255, 255, 255, 0.75)',
    fontSize: 16,
    textAlign: 'center',
  },
  permissionButton: {
    alignSelf: 'stretch',
  },
});
