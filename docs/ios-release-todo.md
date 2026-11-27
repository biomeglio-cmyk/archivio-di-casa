# iOS release: open points

- **Export compliance (TODO, not done on purpose).** `ios.config.usesNonExemptEncryption` is not
  declared in `app.json`. The app encrypts its `.sottomano` backups (AES-GCM via expo-crypto,
  PBKDF2 210,000 iterations) and uses the Keychain; decide with the publisher whether the
  standard exemption applies, then set `"ios": { "config": { "usesNonExemptEncryption": false } }`
  (or answer the question in App Store Connect at every upload until then).
- **Permission texts.** Base `Info.plist` texts are the Italian ones of the plugins in `app.json`;
  every language of the app has its own in `locales/<lang>.json` (`expo.locales` → `InfoPlist.strings`):
  camera, photos, calendar (`NSCalendarsUsageDescription` and the iOS 17
  `NSCalendarsFullAccessUsageDescription`), Face ID. Notifications have no usage text on iOS (the
  system prompt is fixed), so there is nothing to translate there.
- **Bundle identifier:** `com.wknstudio.sottomano` (same as the Android package).
