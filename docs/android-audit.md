# Android readiness audit (step 1)

> **Update 2026-11-25:** the items of §7 have been fixed on `feature/android`. See the status in §7. The sections below describe the state *before* the fixes.

Audit of the whole codebase for a first Android build. Status on 2026-11-25: Expo SDK 58 (expo ~58.0.25, React Native 0.88, expo-router ~58). The app has been built and tested only on iPhone in Expo Go.

Every finding was checked against the code in `src/` and against the installed libraries in `node_modules` (`.d.ts` `@platform` tags, Kotlin sources, config plugins). None of it has been run on an Android device yet. Items marked *(to verify on device)* are reasoned from the sources only.

Legend:
- ✅ works as is
- ⚠️ behaves differently, but acceptable or needs a small tweak
- ❌ needs Android-specific work

## 0. Identity

- `android.package` is now set to `com.wknstudio.sottomano` in `app.json`. This is the only code change in this step.
- **Proposal, not applied:** set `ios.bundleIdentifier` to `com.wknstudio.sottomano` as well, so both stores use the same id. Check that it is still free in App Store Connect before setting it. A bundle id cannot change after the first App Store upload.
- `slug` is `archivio-di-casa` and `scheme` is `archiviodicasa`. They are harmless, but the scheme becomes the Android deep-link scheme, so decide on it before release.

---

## 1. Capture and documents

### Document scanner — ✅ with ⚠️
- `CameraView.scanDocumentAsync` **exists on Android in SDK 58**. It uses the Google ML Kit Document Scanner (`play-services-mlkit-document-scanner`), included by default (`expo-camera/android/build.gradle:12-13,52`).
- `CameraView.isDocumentScannerAvailable` is true only when Google Play Services is present (`CameraViewModule.kt:219-221`).
- Our `isScannerAvailable()` / `'unavailable'` path (`src/capture/scan-document.ts`) already falls back to our own camera. Phones without Play Services (Huawei, some AOSP builds) get the in-app camera automatically.
- ⚠️ The scanner UI is Google's, not VisionKit:
  - multi-page, auto-crop and its own filters, all in Google's look;
  - `quality` is ignored, because ML Kit controls compression (`Camera.types.d.ts:627-630`).
- ❌ **Copy:** the two one-time tips (`scanDocument.documentTip`, `scanDocument.cardTip`) describe the iOS scanner ("tocca Salva", the filters button "Foto"). They need Android wording, or should not be shown on Android.

### Own camera (scanner fallback, card front, barcode photo) — ✅
- CameraX on Android.
- These work: `takePictureAsync`, `getAvailablePictureSizesAsync` with `pictureSize`, `enableTorch`, and tap-to-refocus by toggling `autofocus`.

### Barcode capture — ✅
- Live scanning (`barcodeScannerSettings`) and `scanFromURLAsync` both use ML Kit on Android.
  - ML Kit reads every type we ask for (`CARD_BARCODE_TYPES`). iOS reads only QR from a picture.
  - Android type names (`ean13`, `code128`, `itf14`, `upc_a`…) are already in `src/utils/barcode.ts`.
- Barcode/QR drawing stays on white (bwip-js, pure JS).

### Photo library and files — ✅ with ⚠️
- `launchImageLibraryAsync` with multiple selection works through the Android Photo Picker.
  - ⚠️ `orderedSelection` is iOS-only, so on Android the page order is the picker's order, not the tap order.
  - ⚠️ The comment about HEIC → JPEG does not apply on Android.
- The person photo (`pickPersonPhoto`) with `allowsEditing` + `aspect: [1,1]` gets Android's crop screen.
- ❌ `pickPersonPhoto` uses **`ActionSheetIOS`** (`src/capture/pick-files.ts:46`). It is `undefined` on Android, so the call **crashes**. See §2.
- `DocumentPicker.getDocumentAsync` for PDFs and for `.sottomano` backups (`*/*`, `copyToCacheDirectory`) works with the system file picker.

### PDF import — ✅
- pdf-lib page count is pure JS.
- Files are copied into `documents/` as on iOS.

### pdf.js renderer (hidden WebView) — ⚠️ to verify on device
- **Should work:** Android uses Chromium WebView, which has native `Promise.withResolvers`, `ArrayBuffer.transfer…` and module workers. The polyfills are harmless there.
- **To verify on device:**
  - blob: worker creation in a page loaded from `source={{ html }}` (opaque origin);
  - that a 1×1, `opacity: 0` WebView keeps running timers (we already avoid `requestAnimationFrame`);
  - memory with the ~4 MB of injected pdf.js and fonts on low-end phones.
- **Update (first release APK):** the opaque-origin worker was the failure. Pages stayed white with an endless spinner. Reproduced in desktop Chrome under a sandboxed (opaque) origin: the module Worker from a `blob:` URL fires a bare `error`, pdf.js (given a `workerPort`) never answers, and every open times out. The cover images queue in front of Visualizza, so the wait looked endless. The page also retried a failed page forever.
  - **Fixed on Android** (`pdf-renderer.tsx` `BOOT_OPTIONS`):
    - pdf.js runs on the page with no Worker, through `globalThis.pdfjsWorker`;
    - the page gets a real https `baseUrl`;
    - no ImageDecoder or OffscreenCanvas;
    - pages are capped at 5 MP and 4096 px a side;
    - scripts and JPEGs travel in 256 KB parts.
  - **Safety nets on both platforms:**
    - pdf.js errors and warnings go to the RN log (`adb logcat -s ReactNativeJS`, prefix `[pdf`);
    - a 90 s open limit;
    - a page that fails twice shows a message with "Apri con un'altra app".
  - **iOS keeps its Worker.**
- ❌ `onContentProcessDidTerminate` is iOS-only (`pdf-renderer.tsx:238`). Android needs **`onRenderProcessGone`** with the same `reset()` + remount. Otherwise a killed renderer makes every PDF time out until the next launch.

### PDF fallback viewer in Visualizza — ❌
- `PdfPage` (`src/app/view/[id].tsx:283-294`) shows protected or damaged PDFs by loading the `file://` PDF into a WebView. That relies on WKWebView's built-in PDF viewer.
- **Android WebView cannot display PDFs.** The frame would be blank, or it would try to download.
- Fix: on Android show the generic PDF icon and note, with an "Apri con…" button. Password PDFs then open in the user's PDF app.

### Zoom in Visualizza — ❌ crash (found on a Samsung, production build 10)
- The zoom buttons called `ScrollView.scrollResponderZoomTo`, which starts with `invariant(Platform.OS === 'ios', 'zoomToRect is not implemented')` (React Native 0.88.1, `Libraries/Components/ScrollView/ScrollView.js:1106`). On Android that is a JS exception, and a release build closes the app.
- `minimumZoomScale`, `maximumZoomScale`, `pinchGestureEnabled`, `bouncesZoom` and `centerContent` are iOS only: Android's native scroll view has no zoom at all, so pinch never did anything there.
- No other iOS-only call in `src/` throws on Android (calendar, store review, share with `url`, the document scanner and SF Symbols are all behind a platform check).
- **Fix (first step):** on Android the buttons draw the pages larger (`src/view/android-zoom-pages.tsx`, arithmetic in `src/view/zoom-math.ts`, `npm run test:zoom`): a vertical scroll view with a horizontal one inside, the middle of the screen kept in place, and above 100% only the page in the middle and two on each side drawn (memory). At 100% the layout is the one from before. iOS is unchanged. Pinch on Android is a later step (react-native-gesture-handler, already installed).

### "Apri con…" / Share in Visualizza — ⚠️
- `Sharing.shareAsync(uri, { mimeType: 'application/pdf' })` works through a FileProvider. `UTI` is ignored.
- On Android this opens the **share sheet**, not "Open with". It is acceptable.
- A true "Open with" would need `expo-intent-launcher` with `ACTION_VIEW` and a `content://` URI.

---

## 2. Navigation and UI

### SF Symbols — ❌ (largest piece of work)
- `SymbolView` with a plain SF name renders **only its `fallback`** on Android. We pass none, so nothing appears (`expo-symbols/build/SymbolView.js:13,25`).
- The app has about **158 `<SymbolView>` uses in 71 files**, with about 150–200 distinct SF names. This includes the category icons, the round buttons, the menu, settings rows, Visualizza and the camera screens.
- On Android, almost every icon in the app disappears, including icon-only buttons (✕, ⋯, flash, chevron back).
- Fix: one central map from SF name to Material Symbol, for example an `AppIcon` wrapper that passes `name={{ ios, android }}`. expo-symbols supports Material Symbols on Android natively.
- ~~`Stack.Toolbar` buttons use text labels (`variant="done"`), so they are fine.~~ Wrong: on Android `Stack.Toolbar.Button` renders nothing without an image icon (expo-router `native.android.js`), so Salva (Scadenza, Rinnovato, Pagine), Svuota cestino and the card's heart were missing. Fixed with `components/header-button.tsx`: the native toolbar on iOS as before, a header text/icon button on Android (Annulla/Fine are left to the back arrow).
- NativeTabs triggers already have `md` icons. ✅

### `ActionSheetIOS` and `Alert.prompt` — ❌ crash
- `src/utils/action-sheet.ts` (`chooseAction`) is used by the document form (type, owner, recurrence…). `pick-files.ts:46` is the person photo.
  - On Android, `ActionSheetIOS` is undefined, so the call throws.
- `Alert.prompt` (`document-form.tsx:205`, "Altro tipo…") is iOS-only. On Android it does nothing, or warns.
- Fix: we already have our own `components/action-sheet.tsx` (an RN Modal). Route `chooseAction` to it on Android. Replace `Alert.prompt` with a small text-input dialog.

### NativeTabs (Material bottom navigation) — ✅ with ⚠️
- These work: the disabled "+" tab still fires `tabPress`, the badge, hidden labels, and content padding above the bar.
- ⚠️ The bar colors come from Material You (the wallpaper), not our palette, in both themes.
  - Set `backgroundColor`, `indicatorColor` (or `disableIndicator`), `iconColor`, `rippleColor` and `labelVisibilityMode="unlabeled"`.
- ⚠️ The "+" shows a tinted `add_circle`, not the blue circle: `md` wins over `src`, and `renderingMode` is iOS-only.
- ⚠️ The floating bars (`folder-screen.tsx:452`, `person/[id].tsx:207`, at `insets.bottom + 90`) and `Spacing.belowContent = 124` assume iOS's overlaid tab bar. On Android they sit too high, with extra space below.

### Presentations — ✅ with ⚠️
- `modal` and `fullScreenModal` are plain full-screen pushes on Android, not cards. `slide_from_bottom` and `fade` still apply.
- `formSheet` (Invia, Calendario) becomes a Material bottom sheet: detents and corner radius work, but there is no grabber.
- `formSheet` scrolling: on a real device (Samsung, build 10) Invia's sheet still captured a new downward drag after scrolling to the bottom, even with `nestedScrollEnabled` on its root `ScrollView` (a2c21dd did not fix it). Likely cause, not confirmed in Material's source: `BottomSheetBehavior` (Material 1.13.0) looks for its scrolling child (`findScrollingChild`, a view with `isNestedScrollingEnabled()`) only when it lays out the sheet, and Invia renders nothing until its documents are loaded, so no scrolling child is found. **Fix:** on Android Invia is a full-screen page (`fullScreenModal`, with the round X bar of "Nuovo documento"); iOS keeps the formSheet. Calendario stays a formSheet with `nestedScrollEnabled`: its content is shorter than the sheet, so it does not scroll in normal conditions (still to try with the largest font and a long language). `nestedScrollEnabled` is not on by default in RN 0.88: only for a `ScrollView` with a `refreshControl` (`ScrollView.js`).
- `transparentModal` (menu, delete confirmations, limit, notifications) works.
- Large titles are ignored and a small title is shown instead.

### Edge-to-edge (always on in SDK 58) — ❌
- **Home draws under the status bar.** `TileScrollView` relies on `contentInsetAdjustmentBehavior="automatic"`, which is iOS-only (`tile-grid.tsx:81`), and Home has no header. Use `"never"` plus `insets.top`, as `folder-screen.tsx` already does.
- **Header-less modal screens** use a fixed top padding that was sized for iOS page sheets: category-form, person-form, unlock, backup. On Android they are full screen, so add `insets.top`.
- Content on screens with a header can scroll under the 3-button navigation bar. Add `insets.bottom`.
- ⚠️ There is no root window background color, so the night theme can flash white during transitions and behind the keyboard. Call `SystemUI.setBackgroundColorAsync(palette.background)` in the theme provider.
- ⚠️ Navigation-bar button contrast on the dark full-screen pages (Visualizza, camera, barcode) in the light theme: use expo-navigation-bar, or accept the system scrim.
- ⚠️ `<StatusBar hidden>` inside the barcode RN Modal may not hide the bar on Android.

### Keyboard — ❌ blocker
- Every form relies on `automaticallyAdjustKeyboardInsets`, which is iOS-only. These are document-form, card-form, password-form, person-form, category-form and backup.
- With edge-to-edge, Android no longer resizes the window, so **the keyboard covers the lower fields**.
- Fix: install `react-native-keyboard-controller` (`npx expo install`) and use `KeyboardAwareScrollView` in the forms.

### Android back button / gesture — ❌
- `predictiveBackGestureEnabled: false` is fine for now.

| Screen / overlay | Back today | Needed |
|---|---|---|
| Action sheet, quick menu, card form modal, barcode view (RN Modal with `onRequestClose`) | closes | ✅ |
| Camera Modal in `files-editor.tsx:199` | **does nothing** (no `onRequestClose`) | add `onRequestClose` |
| Side menu (`menu.tsx`) | pops at once, with no slide-out | ⚠️ ok; optional `usePreventRemove` → `close()` |
| Delete confirmations, limit, notifications panel | pop = cancel | ✅ (a delete in progress can be left) |
| capture, add-card, Visualizza | pop | ✅ |
| Onboarding | pops, so it skips onboarding | ⚠️ decide |
| **new-document, edit-document, new-card, edit-card** | **pops and loses everything typed** | `usePreventRemove` + "Annullare le modifiche?" |
| category-form, person-form | same | same |
| **Backup / restore in progress** | **leaves mid-operation** (`gestureEnabled:false` is iOS-only) | block back while working |
| Splash animation | leaves the app | ⚠️ minor |
| **App lock** | see §5: it does not cover the app | ❌ |

### Blur, shadows, gradients — ✅ with ⚠️
- `boxShadow` is used everywhere (69 places) and works on the New Architecture. ✅
- ⚠️ `splash-overlay.tsx:532` uses `shadowColor`/`shadowOpacity`, which are iOS-only, so the hand and document have no shadow. Switch to `boxShadow` or `filter: drop-shadow`.
- ⚠️ `BlurView` (`glass-fill.tsx`) has no real blur on Android (`blurMethod` defaults to `'none'`). The 92–94 % gradient on top makes it look almost the same.
- LinearGradient, MaskedView and react-native-svg work. ✅

### Haptics — ✅
- All calls are `impactAsync`, which uses Vibrator on Android.
- Optionally use `performAndroidHapticsAsync` for crisper feedback.

### Time picker in Impostazioni — ❌
- `@expo/ui` `DateTimePicker` (`settings.tsx:224`) opens a **dialog** on Android as soon as the row expands. `display="spinner"` becomes the keyboard input, `locale` is iOS-only, and with no `onDismiss` the row stays "open" and empty.
- Fix: use `presentation="inline"` on Android, or close the row on dismiss.

### Toast — ❌
- `toast.tsx` relies on the same iOS-only `FullWindowOverlay`, so on Android it is laid out in the flow and hidden under RN Modals.
- Fix: use an absolute-fill View on Android.

---

## 3. Text, theme, languages

- **Onest:** each weight has its own family (`typography.ts`, `withOnest`), so Android's missing weight synthesis doesn't matter. ✅ Onest covers Latin and Cyrillic (Russian, Ukrainian). ✅
- **Greek:** ⚠️ Onest has no Greek. On Android, Greek letters fall back to Roboto glyph by glyph, mixing fonts. Use the system font for `el`.
- **Large text:** `MAX_FONT_SCALE = 2` already caps Android's top scale. ✅ `onTextLayout`-based fitting works. ✅
  - ⚠️ Android's "Bold text" (`isBoldTextEnabled`) and "Increase contrast" (`isDarkerSystemColorsEnabled`) are not reported. `isHighTextContrastEnabled` could stand in for the second.
  - ⚠️ No `includeFontPadding: false`, so fixed-height pills and chips may look off-center. Consider adding it in `withOnest` on Android.
- **Dark theme:** `useColorScheme` and `Appearance.setColorScheme` work. `expo-system-ui` is applied by prebuild. ✅
- **24 languages:** only `Intl.DateTimeFormat`, `NumberFormat`, `PluralRules` (with our fallback) and `toLocaleDateString` are used, all supported by Hermes. ✅ The in-app language picker is enough; Android 13 per-app languages are optional.
- **iOS wording to adapt** (all 24 languages):
  - "Face ID" / "Touch ID" / "Blocca con Face ID";
  - "Portachiavi dell'iPhone" / "iOS Keychain";
  - "Impostazioni dell'iPhone", "su questo iPhone";
  - "app File", "iCloud Drive";
  - "versione dell'App Store";
  - the scanner tips.

  Suggested approach: `_android` key variants picked by a small helper.
- **TalkBack:** ⚠️ `accessibilityViewIsModal` and `onAccessibilityEscape` are iOS-only. Under the menu and dialogs, the screen behind stays reachable.

---

## 4. System services

### Notifications — ❌
- **Bug:** on Android `setBadgeCountAsync(0)` calls `NotificationManager.cancelAll()` (`expo-notifications …/BadgeHelper.kt:15-17`).
  - We call it on every return to the foreground and from Settings. When the urgent count is 0, or the badge is off, **it erases every reminder still in the notification shade**.
  - Most launchers ignore numeric badges anyway.
  - Fix: skip `setBadgeCountAsync` on Android and rely on notification dots.
- No channel is created, so reminders go to the library's fallback channel, named "Miscellaneous" in English.
  - Fix: create a `deadlines` channel with a localized name (`setNotificationChannelAsync`) before asking permission, and pass `channelId` when scheduling.
- **Exact alarms:** not needed. Without `SCHEDULE_EXACT_ALARM`, Android 12+ uses inexact `setAndAllowWhileIdle`, so a reminder may arrive minutes late. That is fine for deadlines.
  - Do **not** add `USE_EXACT_ALARM`: Play restricts it to alarm and calendar apps.
- **POST_NOTIFICATIONS** (Android 13+): declared by the library, and `requestPermissionsAsync` shows the system dialog. ✅
- **Reboot / app update:** the library re-schedules. ✅ The 64-reminder cap (an iOS limit) is harmless on Android. ✅
- **Status-bar icon:** none is configured, so the full-color app icon shows as a white square. Add a monochrome `notification-icon.png` and a `color` to the `expo-notifications` plugin.

### Calendar (dedicated «Sottomano» calendar) — ❌
- `createAppCalendar` uses `getDefaultCalendarAsync()` and `getSourcesAsync()` (`calendar-sync.ts:116,119`). Both are **iOS-only and throw on Android**, so turning on calendar sync always fails with "cannotCreate".
  - Fix on Android: `createCalendarAsync({ title, name, color, accessLevel: OWNER, ownerAccount: 'personal', source: { isLocalAccount: true, name: 'Sottomano', type: LOCAL } })`.
- **All-day events will likely land a day early** *(to verify on device)*. The code passes local midnight. Android's provider expects all-day events at UTC midnight in `timeZone: 'UTC'`, with the end on the next day.
- Event create, update and delete, `getCalendarsAsync('event')` and `deleteCalendarAsync` work. ✅
- READ/WRITE_CALENDAR are added by the plugin. ✅

### Secure store (Password values) — ✅ with ⚠️
- The values live in Android Keystore–backed encrypted storage. `keychainAccessible` is iOS-only and ignored. ✅
- The `expo-secure-store` plugin adds backup rules that exclude SecureStore. Values that cannot be decrypted after a reinstall come back as `null`, not a crash. ✅
- ⚠️ Those include-only rules also keep the SQLite database and `documents/` **out of Google's automatic backup**. This matches our model ("solo su questo dispositivo, backup .sottomano"). Optionally make it explicit with `"android": { "allowBackup": false }`.

### Local authentication (app lock) — ❌ blocker
- Fingerprint, face and device-PIN fallback work, and `USE_BIOMETRIC` is added. ✅
- ❌ **The lock screen does not cover the app.** `FullWindowOverlay` is iOS-only: on Android it returns a plain `<View>` (react-native-screens `FullWindowOverlay.tsx:29-31`).
  - So the lock is laid out after the Stack as a strip. It does not sit above RN Modals and does not stop the back button.
  - Fix: on Android render the lock inside an RN `<Modal>` with an `onRequestClose` that does nothing.
- ❌ **Recents thumbnail:** Android has no `inactive` state, so the app switcher shows the documents. Use `expo-screen-capture` (FLAG_SECURE) while the lock is on, or `setRecentsScreenshotEnabled(false)` through a config plugin.
- ⚠️ "Face" is reported from the hardware, not from what is enrolled, so the label may say face on a fingerprint-only setup. Use neutral wording on Android ("Blocca con impronta o volto", "Sblocca").

### Clipboard (password copies, 60 s expiry) — ❌ security
- All three password copies (`password-detail.tsx:99-101`, `password-form.tsx:159-161`, `password-card.tsx:63-65`) pass only `ios: { localOnly, expiresAt }`. On Android **nothing ever clears them**, although the toast says it will.
- Android 13+ also shows a visible clipboard preview of the copied password.
- Fix:
  - add `android: { isSensitive: true }`, which is available in the installed expo-clipboard and hides the preview;
  - add a 60 s timer that clears the clipboard;
  - also clear when the app returns to the foreground after more than 60 s, because JS timers do not run in the background.

### Share sheet — ❌
- `src/send/deliver.ts:20-31` uses React Native `Share` with `url`. On Android, **RN `Share` drops `url`**, so documents are sent as text only, or as nothing.
- Fix: on Android, call `Sharing.shareAsync(uri, { mimeType })` for each file. For several files, or a file plus a note, Android needs one intent: either a small native helper, or a PDF that merges everything.

### Mail composer — ✅
- It opens the mail app with attachments, through FileProviders and `<queries>` from the library.
- The result is always "sent": Android cannot tell whether the mail was sent or cancelled.

### Save backup / "Salva su File" — ❌ *(to verify on device)*
- `Directory.pickDirectoryAsync` returns a SAF `content://` tree.
- `new File(directory, name)` joins paths, which most likely does not produce a valid SAF document, so `exists` and `copy` in `deliver.ts:43-49` fail.
- Fix: on Android, `new File(src).copy(directory)`; the library creates the SAF document itself. Or use `directory.createFile(name, mime)`.
- Sharing the backup with `Sharing.shareAsync` (`application/octet-stream`) works. ✅

### Print — ❌
- For photos, `Print.printAsync({ html })` loads `<img src="file://…">`. Android renders print HTML with no file access, so **the pages are blank**.
- Fix: embed the images as `data:image/jpeg;base64,…`.
- Printing a PDF by `uri` works. ✅

### Brightness for cards and barcodes — ✅ with ⚠️
- `setBrightnessAsync` changes only the window brightness and needs no permission. ✅
- ⚠️ Restoring with `setBrightnessAsync(saved)` pins the window to a fixed value. On Android, use `restoreSystemBrightnessAsync()` so adaptive brightness comes back.

### Store review and purchase — ⚠️ / ❌
- `expo-store-review` uses the Play In-App Review, which shows only for apps installed from Play. Add `android.playStoreUrl`.
- ❌ The one-time unlock is designed around StoreKit. Android needs Google Play Billing, for example a cross-platform IAP library such as `expo-iap` or RevenueCat. That means a new native dependency and a Play Console product.
- `contact.ts:17` prints "android 34" as the OS: cosmetic.

### Backup and restore — ✅ with ⚠️
- Paths (`Paths.document`, `Paths.cache`), zip (fflate), AES (expo-crypto has an Android implementation) and the in-app reload are all platform-neutral. ✅
- ⚠️ PBKDF2 with 210,000 iterations in pure JS (`@noble/hashes`) will be noticeably slower on mid-range Android phones, perhaps several seconds.
  - The iteration count must stay as it is.
  - If needed, move the existing TODO about native crypto (react-native-quick-crypto) forward.

---

## 5. `app.json` — android section

Current state:

```json
"android": {
  "package": "com.wknstudio.sottomano",
  "adaptiveIcon": { "backgroundColor": "#E6F4FE", "foregroundImage": "./assets/images/android-icon-foreground.png", "backgroundImage": "./assets/images/android-icon-background.png", "monochromeImage": "./assets/images/android-icon-monochrome.png" },
  "predictiveBackGestureEnabled": false
}
```

- ❌ **Adaptive icon:** all three `android-icon-*.png` files are still the **Expo template icons** (the Expo chevron, from the initial commit), and `#E6F4FE` is the template color. They need real Sottomano artwork:
  - foreground 1024×1024 with the logo inside the central 66 % safe zone;
  - background #4A5CF0, or the gradient;
  - a monochrome version for Android 13 themed icons.
- ⚠️ **Splash:** `expo-splash-screen` with `logo-glyph.png` (white, 120 dp) on `#4A5CF0` works on Android 12+. The system shows the image inside a circular mask, so check that the glyph is not clipped. Optionally add a `dark` variant.
- **Permissions** (merged automatically, nothing to add by hand):
  - `CAMERA` (expo-camera; microphone disabled ✅);
  - `READ_MEDIA_IMAGES` is **not** needed, because the Photo Picker needs no permission. Check that the image-picker plugin does not add it;
  - `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`;
  - `READ_CALENDAR`, `WRITE_CALENDAR`;
  - `USE_BIOMETRIC`, `USE_FINGERPRINT`;
  - `VIBRATE`, `INTERNET` (default; it is unused, as the app is offline).
  - **Not needed:** `SCHEDULE_EXACT_ALARM`, `USE_EXACT_ALARM`, `WRITE_SETTINGS`, `RECORD_AUDIO`.
  - After the first build, check the merged manifest and use `android.blockedPermissions` for anything unwanted, for example `RECORD_AUDIO`, `READ_EXTERNAL_STORAGE`, `SYSTEM_ALERT_WINDOW`.
  - ⚠️ **Never block `DETECT_SCREEN_CAPTURE`** while expo-screen-capture is installed. See the 1.0.2 hotfix below.
- To add later:
  - `expo-notifications` plugin `icon` + `color`;
  - `android.playStoreUrl`;
  - optionally `android.allowBackup: false`;
  - `softwareKeyboardLayoutMode` stays `resize`, used together with keyboard-controller.
- `versionCode`: let EAS manage it (`appVersionSource: remote`, `autoIncrement`).

### Hotfix 1.0.2: launch crash on Android 14+

- **Seen in:** Play Console Android vitals for 1.0.1 (versionCode 12): Samsung Galaxy A16 on Android 16, and an Honor 400. Android 13 and older were fine.
- **Trace:** `terminating due to uncaught exception of type facebook::jni::JniException: com.facebook.react.common.JavascriptException: [runtime not ready]: Error: Exception in HostFunction: Permission Denial: registerScreenCaptureObserver from pid=…, uid=… requires android.permission.DETECT_SCREEN_CAPTURE`
- **Cause:** commit 5df4144 added `DETECT_SCREEN_CAPTURE` to `android.blockedPermissions`. On API 34+, expo-screen-capture calls `Activity.registerScreenCaptureCallback` in its `OnCreate` (`ScreenCaptureModule.kt`, `registerCallback()`). Expo runs `OnCreate` for every module when the JS runtime starts, so the call happened on every launch, with or without the app lock, and its `SecurityException` was never caught. Below API 34 the library uses a MediaStore observer, which needs no permission.
- **Fix:** the permission is declared again; it is removed from `blockedPermissions`. It is a normal permission: granted at install and on update, with no prompt and no Play declaration. The other blocked permissions were checked: none is required by a call the app makes in a way that could crash.
- **Follow-ups:**
  1. Replace expo-screen-capture with a small local Expo module that only sets and clears `FLAG_SECURE`, the only thing `app-lock.tsx` uses. That removes the screenshot observer and all of its permissions (`DETECT_SCREEN_CAPTURE`, `READ_MEDIA_IMAGES`, `READ_EXTERNAL_STORAGE`), so a missing permission can no longer crash startup.
  2. Person photo from the camera fails on Android 7–9 (API 24–28). On those versions `ImagePicker.launchCameraAsync` also requires `WRITE_EXTERNAL_STORAGE`, which is blocked, so the call rejects with `UserRejectedPermissionsException`. The callers catch it and show "photoFailed". It is not a crash, but the camera never opens there.

---

## 6. First Android build with EAS

> **Done 2026-11-25:** `eas.json` is in the repo (development / preview / production profiles, remote app version source, `autoIncrement` on production, submit track `internal` as draft). `expo-dev-client` is installed for the development profile, and `npx expo-doctor` passes 20/20 after `npx expo install --fix`. Release-config fix: the `expo-image-picker` plugin had `cameraPermission: false`, which on Android **removed the CAMERA permission** from the manifest. It now has the same text as `expo-camera`, so the iOS Info.plist is unchanged. `WRITE_SETTINGS` (from expo-brightness, unused) is blocked.

There is no `eas.json` yet.

1. `npx eas-cli@latest login` (Expo account), then `npx eas-cli@latest init`. This links the project and writes `extra.eas.projectId` and `owner` into `app.json`.
2. `npx eas-cli@latest build:configure` creates `eas.json`. Suggested profiles:

   ```json
   {
     "cli": { "version": ">= 16.0.0", "appVersionSource": "remote" },
     "build": {
       "development": { "developmentClient": true, "distribution": "internal", "android": { "buildType": "apk" } },
       "preview": { "distribution": "internal", "android": { "buildType": "apk" } },
       "production": { "autoIncrement": true, "android": { "buildType": "app-bundle" } }
     },
     "submit": { "production": { "android": { "track": "internal" } } }
   }
   ```

   - `development` needs `npx expo install expo-dev-client` and is useful once we add native libraries (keyboard-controller, screen-capture, IAP).
   - `preview` is a plain APK to install directly on a phone.
3. `npx eas-cli@latest build -p android --profile preview`. On the first build, let EAS **generate the upload keystore** and keep it on EAS.
4. Install the APK: open the build link or QR code on the phone and allow "install unknown apps" for the browser.
5. For Play:
   - build `production` (AAB);
   - the first upload goes **by hand** in Play Console (internal testing track);
   - after that, `eas submit -p android` with a Google service-account JSON key.
   - Opt in to **Play App Signing**: Google keeps the app signing key, and the EAS keystore is the upload key.

**What I need from you:**
- an Expo account (`eas login`) and confirmation of the owner/team;
- Play Console access:
  - confirm that `com.wknstudio.sottomano` has no uploaded build yet. If it has one, we need that build's upload key, or a Play upload-key reset;
  - later, a service-account JSON for `eas submit`;
- the Android icon artwork (foreground, background, monochrome) and a monochrome notification icon;
- an Android phone with Google Play Services (Android 13+ ideally, plus one older phone if possible), with developer options or "unknown sources" enabled;
- decisions: the iOS bundle id, the IAP approach on Android, and the Android wording of the iOS-specific strings.

Expo Go on Android can run the JS for quick checks, because all the modules we use are in Expo Go. But the native config (icon, permissions, backup rules, splash) only shows in an EAS build.

---

## 7. Work list, by priority — status

Fixed on `feature/android` on 2026-11-25, with one commit per step. Everything Android-specific sits behind `Platform.OS === 'android'` or in a `.android.tsx` file, so iPhone behaviour is unchanged. The one deliberate exception is item 2, where both platforms now use our own sheet. The tsc, lint, check:i18n and check:icons checks pass, and Android and iOS bundles export. **Nothing has been run on an Android device yet**: the "verify" notes below are still open.

**Blockers (crash, security, or the app is unusable):**

1. ✅ **SF Symbols.**
   - One `Icon` component (`src/components/icon.tsx` and `icon.android.tsx`) and one map, `src/constants/android-icons.ts` (133 symbols, Material Symbols outlined or filled).
   - `npm run check:icons` fails when a symbol has no Android glyph.
   - iOS still draws `SymbolView`. The Material Symbols fonts ship only in the Android bundle.
2. ✅ **ActionSheetIOS / Alert.prompt.**
   - `chooseAction()` and `promptText()` (`src/utils/action-sheet.ts`) are drawn by `<DialogHost />`, using our ActionSheet and a text dialog in the app's style, on both platforms.
   - The ActionSheet and the quick menu now run the chosen action on Android, where RN `Modal` has no `onDismiss`. Before this, no choice in those sheets did anything on Android.
   - Long lists scroll inside the sheet.
3. ✅ **App lock.**
   - On Android it is a full-screen `Modal`, its own window above sheets, and back can't close it.
   - FLAG_SECURE (expo-screen-capture) is on whenever the lock is enabled, so Recents shows nothing. Screenshots are blocked meanwhile too. The flag can't wait until the app is locked, because Android takes the Recents thumbnail before the app can cover itself.
   - Media permissions added by expo-screen-capture are blocked in `app.json`.
4. ✅ **Password clipboard.**
   - `copyPassword()` (`src/security/copy-password.ts`) uses `isSensitive` and clears the clipboard after 60 s, if it still holds our copy.
   - The check runs again on return to the foreground. If Android kills the app first, Android 13+ clears the clipboard by itself later.
5. ✅ **Keyboard.** `KeyboardAvoider` (KeyboardAvoidingView `padding`, Android only) wraps the 6 forms. *Verify* that the focused field is scrolled into view.
6. ✅ **Status bar.**
   - Home, category-form, person-form, unlock and backup add the top inset on Android.
   - Screens under a native header get `AndroidBottomInset`.
   - The root window background follows the theme.
7. ✅ **Notifications.** `setBadgeCountAsync` is never called on Android.

**Broken features:**

8. ✅ **Calendar.**
   - The local «Sottomano» calendar is created with `createCalendarAsync` and a local source.
   - All-day events use UTC dates and the UTC time zone. *Verify* the day and the 9:00 alarm in Google Calendar and Samsung Calendar.
9. ✅ **Sharing, saving, printing.**
   - **Sharing:** `Sharing.shareAsync` for each file. A note is copied to the clipboard first, and with several files the user confirms each next one.
   - **Saving:** "Salva in una cartella" writes into the SAF folder with `createFile`, and handles name clashes.
   - **Printing:** photos are embedded as base64.
   - *Verify* all three on a device.
10. ✅ **PDF.**
    - The fallback for protected or damaged PDFs on Android shows the PDF icon, the note and "Apri con…".
    - `onRenderProcessGone` restarts the pdf.js WebView.
11. ✅ **Back button.**
    - "Uscire senza salvare?" on Android in the document, password, card, category and person forms, when there are changes.
    - Back is ignored while a backup or restore is running, and during a delete.
    - The camera Modal closes on back.
    - Onboarding goes back one page, and leaves the app from the first page on first launch.
12. ✅ **Time picker and toast.**
    - On Android the time picker is the Material time dialog, opened from the row.
    - The toast floats above the screens and, on Android, also above open RN Modals (choice sheet, quick menu, text prompt, barcode, camera): each Modal holds a `<ToastSlot />` and the toast is drawn in the topmost open one.
13. ✅ **Notification channel and icon, brightness.**
    - A `deadlines` channel with a localized name, and `channelId` on every reminder.
    - A monochrome notification icon and color.
    - `restoreSystemBrightnessAsync` restores the brightness.
14. ⏳ **In-app purchase: postponed (decision of 2026-11-25), not Android-specific.**
    - The purchase isn't implemented on iOS either: `FREE_LIMIT_ENFORCED = false`, and "Sblocca" says it is available only in the store build.
    - It needs a cross-platform IAP library (Play Billing plus StoreKit), a development build, and products in both stores.

**Cosmetic / polish:**

15. ✅ **App icons, new brand.**
    - iOS icon, Android adaptive icon (foreground, background, monochrome), notification icon, favicon and splash glyph are all regenerated: the white hand + document of the launch animation on the main gradient #4A5CF0 → #8B6CF0. The old coral icon is gone.
    - Sources and generator: `docs/brand/`.
    - The Android mark stays inside the 66 dp safe circle. Splash: the same glyph on #4A5CF0.
16. ✅ **Tab bar and floating bars.**
    - The tab bar uses our palette: no Material You colors, icons only.
    - The "+" is the blue circle image.
    - The floating bar offsets and the space under the content follow Android's tab layout.
    - ✅ System buttons (`expo-navigation-bar` ~58.0.4, plugin `enforceContrast: false`): dark on the light theme, light on the night theme, light on Visualizza, camera and add-document, dark on the white barcode page. *Verify* on 3-button navigation, including inside the camera and barcode Modals, which are separate windows.
17. ✅ **Wording.**
    - An Android variant is a `<key>_android` sibling, applied when the language loads, on Android only (see `src/i18n/index.ts`). check-i18n validates the variants.
    - 29 keys have variants in all 24 languages, plus 19 German-only variants for "iPhone" → "Smartphone".
    - Covered: Face ID → "impronta o volto", the Keychain, iCloud and the Files app, the App Store, and the scanner tips. The lock button says "Sblocca con impronta o volto" or "con il blocco schermo".
18. ✅ **Text polish.**
    - Android splash shadow: `filter: drop-shadow`, Android 12+.
    - `includeFontPadding: false`.
    - Greek uses the system font on Android. ⚠️ Native header titles still mix fonts in Greek.
    - TalkBack modality: react-native-screens already hides the screens under a transparent modal.
    - Accepted as is: the formSheet has no grabber, and the photo order follows the picker.
19. ✅ **Launch animation hand-off (seen on a Samsung, production build 4).**
    - Cause: `hide()` only lets Android draw the app; the native splash then fades out over it (400 ms), and the animation clock had already started.
    - Now: the native splash stays until the animation's first frame is laid out. That frame is the splash itself: #4A5CF0 and the glyph, 120 pt wide, in the middle of the screen, drawn as vectors. The clock starts after hide, 2 frames and the splash fade (200 ms, `SplashScreen.setOptions`; 400 ms in Expo Go), so the whole 4.5 s sequence is seen. It plays once per launch.
20. ✅ **Bottom of screens without a tab bar.**
    - Bottom padding from `useBottomInset` (the measured inset, or the one at launch, which a modal can lose).
    - `AndroidNavBarBackdrop`: a band in the page color behind the transparent navigation bar, so the buttons are never drawn straight over scrolling content. The limit panel keeps its own color there.

Also still open:
- PBKDF2 speed on mid-range phones. The iteration count stays at 210,000.
- The `slug` and `scheme` names.
- The proposed `ios.bundleIdentifier`.
