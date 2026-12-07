# iOS release: open points and facts

State on 2026-12-07: iOS has only run in Expo Go. Bundle identifier `com.wknstudio.sottomano`
(same as the Android package). Organization account: Wkn Srl.

## 1. Export compliance (encryption): facts, decision still open

**Decision for the first build:** the `ITSAppUsesNonExemptEncryption` key is **absent** (no
`ios.config.usesNonExemptEncryption` in `app.json`). The owner answers the export compliance
questionnaire in App Store Connect at each upload. The facts below are what that answer has to rest
on; they were checked in the code and in `node_modules` on 2026-12-07.

### Every use of cryptography

| # | Use | Algorithm | What runs it on iOS | OS-provided or bundled |
|---|---|---|---|---|
| 1 | `.sottomano` backup, content encryption (`src/backup/backup-crypto.ts`) | AES-256-GCM, in chunks, header authenticated as additional data | `expo-crypto` 58.0.9 → Apple **CryptoKit** `AES.GCM` (`node_modules/expo-crypto/ios/AES/AesCryptoModule.swift`) | **Operating system** |
| 2 | Backup key from the password | PBKDF2-HMAC-SHA256, 210,000 iterations | `@noble/hashes` 2.4.0, **JavaScript in the app bundle** | **Bundled** implementation of a standard algorithm (key derivation and hashing, part of the backup encryption) |
| 3 | Salt, nonces, generated passwords | random bytes | `expo-crypto` → `SecRandomCopyBytes` | Operating system |
| 4 | Password entries, cached purchase | Keychain, `WHEN_UNLOCKED_THIS_DEVICE_ONLY` | `expo-secure-store` → Keychain | Operating system |
| 5 | Reading imported PDFs (`assets/pdfjs/pdf.worker.pdfasset`) | pdf.js contains AES-128/256 and RC4 **decryption**, MD5 and SHA-2: it opens PDFs encrypted with an empty user password. PDFs that need a password are not opened (`previewState 'password'`) | pdf.js, JavaScript in the app, in a WebView | **Bundled**, decryption only, standard algorithms |
| 6 | Protected PDFs in the fallback view | whatever WKWebView does | WebKit | Operating system |
| 7 | Network | The app makes no network calls of its own (no `fetch` to a server, no SDK). The store goes through StoreKit (`expo-iap` → OpenIAP); links open in the browser | StoreKit, Safari | Operating system |
| 8 | Other libraries | `pdf-lib`: no encryption (an encrypted PDF makes it throw). `fflate`: compression only. `expo-sqlite`: plain SQLite; SQLCipher ships in the package but is compiled only with `useSQLCipher`, which is not set. `expo-crypto` digest (CommonCrypto SHA): compiled in, never called | — | — |

### What Apple says (verbatim, fetched 2026-12-07)

`ITSAppUsesNonExemptEncryption`
(developer.apple.com/documentation/bundleresources/information-property-list/itsappusesnonexemptencryption):

> Set the value for this key to NO in your app's Information Property List file to indicate that
> your app—including any third-party libraries you link against—either uses no encryption, or only
> uses encryption that's exempt from export compliance requirements … Set the value to YES to
> indicate that your app uses non-exempt encryption.

> If you don't have the ITSAppUsesNonExemptEncryption key in your app's Info.plist file, App Store
> Connect walks you through an export compliance questionnaire every time you upload a new version
> of your app.

Complying with Encryption Export Regulations
(developer.apple.com/documentation/security/complying-with-encryption-export-regulations):

> Typically, the use of encryption that's built into the operating system—for example, when your
> app makes HTTPS connections using URLSession—is exempt from export documentation upload
> requirements, whereas the use of proprietary encryption is not.

> If your app uses exempt forms of encryption, you might alternatively be required to submit a
> year-end self-classification report to the U.S. government. (If you use non-exempt encryption and
> provide documentation to Apple, the self-classification report isn't necessary.)

App Store Connect Help, "Export compliance documentation for encryption":

| Encryption algorithm in use | Required documentation |
|---|---|
| Your app uses encryption limited to that within the Apple operating system | No documentation required in App Store Connect. |
| Your app uses an industry standard algorithm, not provided within the Apple operating system | Upload your French encryption declaration in App Store Connect.¹ |
| Your app uses proprietary encryption algorithms not accepted by international standard bodies (such as IEEE, IETF, or ITU) | Upload your US CCATS and French encryption declaration¹ |

> ¹ French encryption declaration form is only required if you're distributing your app on the App
> Store in France.

App Store Connect Help, "Overview of export compliance":

> The main items of control for France are Secure Storage, Secure Communications, and Security
> Anti-Virus applications. Exemptions include Banking and Medical applications.

> you're responsible for all liabilities associated with misinterpretation of export regulations or
> claiming exemption inaccurately.

### How our case maps, and what is uncertain

- Rows 1, 3, 4, 6 and 7 of the table above are encryption within the Apple operating system.
- Rows 2 and 5 are standard algorithms bundled with the app, not provided by the OS. Read literally,
  they fall in the second row of Apple's table (French declaration, if sold in France).
- **Uncertain:**
  - whether an algorithm used only for key derivation (PBKDF2) or only to decrypt documents for
    reading (pdf.js) counts there: US rules (EAR Category 5 Part 2) exclude some functions, but
    reading them is a job for the publisher or an adviser;
  - whether the encrypted backup counts as "Secure Storage" for France.

### Options (not decided)

1. Keep the key absent and answer the questionnaire at each upload (the choice for the first build).
2. Set the key to `false`, only if the conclusion is that everything is exempt.
3. Make the backup crypto entirely OS-provided: PBKDF2 through CommonCrypto
   (`CCKeyDerivationPBKDF`) in a small local Swift module (also much faster than the JS). pdf.js
   would remain. A separate task, with test vectors so that existing backups still open.
4. Leave France out of the availability, if the French declaration turns out to be needed.
5. Second row: upload the French declaration, then set the key to `true` with the code Apple gives
   (`ITSEncryptionExportComplianceCode`).

## 2. Privacy manifest (`expo.ios.privacyManifests` in app.json)

Expo (docs.expo.dev/guides/apple-privacy): "Apple does not correctly parse all the PrivacyInfo
files included by static CocoaPods dependencies … You may need to include the required reasons for
the APIs used by those dependencies in your app's PrivacyInfo.xcprivacy file or the configuration
in the app.json." So the app declares the union:

| Category | Reasons | Why |
|---|---|---|
| File timestamp | C617.1, 3B52.1 | SQLite (`expo-sqlite` compiles `sqlite3.c`: `stat`, `fstat`, `lstat`, no manifest of its own) and files in the container; `expo-document-picker` reads `contentModificationDateKey` of files the user picked (no manifest of its own); React Native, expo-file-system |
| Disk space | E174.1 | from expo-file-system's own manifest (the app code does not read free space). To revisit if Apple objects |
| System boot time | 35F9.1 | React Native, expo-device |
| User defaults | CA92.1 | React Native, expo-localization, expo-constants, expo-system-ui, expo-notifications; expo-sharing and expo-dev-launcher / dev-menu use UserDefaults without a manifest |

- Not declared: active keyboards (nothing uses `activeInputModes`); `0A2A.1` (reserved for
  third-party SDKs).
- `NSPrivacyTracking: false`, no tracking domains, no collected data types: no analytics,
  advertising, crash reporting or update SDK (expo-updates is not installed), no network calls of
  the app's own. App Store Connect › App Privacy: **Data Not Collected**.
- Not checked: pods fetched by CocoaPods or Swift Package Manager (SDWebImage for expo-image,
  OpenIAP for expo-iap) are not in `node_modules`.

## 3. Info.plist

- **Permission texts.** Base `Info.plist` texts are the Italian ones of the plugins in `app.json`;
  every language has its own in `locales/<lang>.json` (`expo.locales` → `<lang>.lproj/InfoPlist.strings`).
  The development region is English, so a language outside the 24 gets the English texts.
  - Camera (`NSCameraUsageDescription`), photos (`NSPhotoLibraryUsageDescription`), calendar
    (`NSCalendarsUsageDescription` and the iOS 17 `NSCalendarsFullAccessUsageDescription`), Face ID
    (`NSFaceIDUsageDescription`).
  - The calendar text says what the code does: the app creates its own calendar "Sottomano" in the
    account of the default calendar (usually iCloud), or on the iPhone only when that account does
    not allow new calendars (`src/calendar/calendar-sync.ts`), and never writes into other calendars.
    It reads the list of calendars to find its own again, hence full access.
  - Not requested: microphone (disabled in both plugins), reminders, saving to Photos, location.
    Notifications have no usage text on iOS.
- **Notifications are local only.** `expo-notifications` has `"enableRemoteNotifications": false`:
  no `aps-environment` entitlement, no push capability, no APNs key. The permission prompt
  (`UNUserNotificationCenter.requestAuthorization`), scheduled reminders and the badge
  (`UNUserNotificationCenter.setBadgeCount`) do not depend on it; only push tokens would.
- **`LSApplicationQueriesSchemes: ["mailto"]`**, for `Linking.canOpenURL` in "Scrivici"
  (`src/actions/contact.ts`) when Mail has no account.
- **Languages on the App Store** come from the `.lproj` folders in the bundle (24).
  `CFBundleLocalizations` is not written; adding it would only be a safeguard.

## 4. First build (`eas build --platform ios --profile production`)

The owner runs it in their own Terminal: it is interactive the first time, and nobody else types
the Apple ID password or the two-factor code.

- **Beforehand:**
  - membership active;
  - the Account Holder has accepted the latest Program License Agreement;
  - an Apple ID with the Admin or Account Holder role.
- **What EAS asks:**
  - Apple ID login, or an App Store Connect API key made by an Admin in Users and Access ›
    Integrations;
  - the team (Wkn Srl);
  - it registers the bundle ID and syncs its capabilities (In-App Purchase is on by default);
  - it generates a distribution certificate and an App Store provisioning profile.
  
  No push key question: remote notifications are off.
- **Build number:** remote, `autoIncrement` (starts at 1). `version` stays in `app.json`.
- **Submit:** `eas submit --platform ios` can create the App Store Connect record (name "Sottomano",
  which must be free on the App Store; primary language; SKU). Afterwards add
  `submit.production.ios` with `ascAppId` and `appleTeamId` to `eas.json` (not secrets).
- **Deployment target:** iOS 16.4, which is the floor of Expo SDK 58's modules and of
  `modules/backup-exclusion`.

## 5. Only a real iOS build can show these (test list)

1. **`modules/backup-exclusion`:** autolinked; launch log `[backup] … N ≥ 2`; checks 1–6 of
   `docs/ios-backup-exclusion.md`.
2. **Face ID:**
   - the prompt in the phone's language;
   - Annulla doesn't ask again;
   - app lock with the phone passcode removed: turned off with the message (812917b);
   - saved secrets shown at once without a passcode (add8c90).
3. **Local notifications:** permission, reminder at the right time, tap opens the document, badge.
4. **App lock:**
   - cover in the background and in the app switcher;
   - unlock;
   - no new unlock after share, print, mail or the system pickers.
5. **Launch animation after the native splash** (943ba09): no jump, once per launch.
6. **White icon:**
   - no transparent edges (`logo-icon.png` is RGB, no alpha);
   - the dark and tinted looks of iOS 18+, which iOS makes by itself (no variants supplied).
7. **SF Symbols:** every icon present.
8. **pdf.js renderer in a release build:** assets come from the app bundle, not from Metro. On
   Android this broke the pages once (7799dc9).
9. **In-app purchase:** price, sandbox purchase, restore (`docs/in-app-purchase.md`).
10. **Calendar:** "Sottomano" created in iCloud or on the iPhone; turning it off deletes it.
11. **"Scrivici" with no Mail account:** mailto, or the address with "Copia indirizzo".

## 6. Shared code changed during the Android work, not yet tried on iOS

| Change | Where |
|---|---|
| Own choice sheets and text prompts on iOS too (no ActionSheetIOS) | `src/utils/action-sheet.ts`, `src/components/dialog-host.tsx` (14f9cc3, b1d4a1f) |
| Native splash → animation hand-off | `src/app/_layout.tsx` (943ba09) |
| Clean-up at launch of files no row points at; to check with the real container, which differs from Expo Go's | storage (f6e3372) |
| App lock and secrets without a phone passcode | `src/security/app-lock.ts`, `reveal-policy.ts`, `src/components/app-lock.tsx` (add8c90, 812917b, 6fe4754) |
| Purchase (no store in Expo Go) | `src/purchase/*` (317f1d3 → fc669d4) |
| No silent taps: camera permission, camera mount, backup picker | `pick-files.ts`, `camera-capture.tsx`, `card-capture.tsx`, `backup.tsx` (c9b5cbc) |
| Top and bottom insets (iOS returns the measured inset as before: low risk) | `src/hooks/use-bottom-inset.ts` (f1cc644, 9719064) |
| PDFLeggero engine and send preparation | `src/send/*`, `src/pdf/*` (47fe955 → 22933ea) |
| A double tap never opens a screen twice | navigation (e43d3e1) |
| SDK 58 version updates | `package.json` (decd8f5) |

Invia (be99acd) and Visualizza (8c49aba) keep their iOS branch unchanged.

## 7. Before the App Store submission

- App Privacy questionnaire: Data Not Collected.
- Export compliance (section 1); French declaration or France left out, if needed.
- `unlock_full` (Non-Consumable) submitted with version 1.0 (`docs/in-app-purchase.md`).
- Store page:
  - iPhone 6.9" and 6.5" screenshots, texts per language;
  - privacy and support URLs (getsottomano.com), age rating.
- With `supportsTablet: false` the app still runs on iPad in compatibility mode, and App Review may
  try it there.
