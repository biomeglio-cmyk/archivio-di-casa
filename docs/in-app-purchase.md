# In-app purchase: the one-time unlock

Sottomano is free up to **7 elements** (documents and cards; the Cestino does not count). One
one-time purchase removes the limit forever. It is not a subscription and it is not consumable.

| | |
|---|---|
| Product id (both stores) | `unlock_full` |
| Type | iOS: **Non-Consumable**. Android: **one-time product** (in-app, not a subscription) |
| Bundle id / package | `com.wknstudio.sottomano` |
| Library | `expo-iap` 6.6.0 (StoreKit 2 on iOS, Google Play Billing on Android) |
| Server | none: the app talks only to the phone's store. Nothing else leaves the phone |

## How it works in the app

- `src/purchase/purchase-logic.ts`: pure logic, tested by `npm run test:purchase`. It holds the
  error kinds, the state machine the screens show, the entitlement decision and the limit rule.
- `src/purchase/purchase-service.ts`: the store calls. It starts at launch from `src/app/_layout.tsx`.
  - **Store available**: `expo-iap` is loaded only when its native module exists, that is in
    development, preview and store builds. In **Expo Go** and on the **web** there is no store:
    every call does nothing and the free limit is **not** enforced.
  - **Price**: `fetchProducts({ skus: ['unlock_full'], type: 'in-app' })` gives `displayPrice`,
    the store's localized price, and the app shows that string. When it can't be loaded, the
    button reads "Sblocca" with no price, and a "Riprova" link appears.
  - **Purchase**: `requestPurchase({ request: { apple: { sku }, google: { skus: [sku] } }, type: 'in-app' })`.
    The outcome arrives through `purchaseUpdatedListener` and `purchaseErrorListener`.
    - `purchaseState: 'pending'` (Ask to Buy, slow payment methods) shows "Acquisto in attesa". The
      purchase arrives later through the same listener, even after a relaunch.
    - `user-cancelled`: the app goes back quietly, with no message.
    - `already-owned`: the app restores instead.
    - Network or store errors: a message is shown and the button can be tapped again.
  - **Finishing**: `finishTransaction({ purchase, isConsumable: false })` runs right after the
    unlock. On Android this **acknowledges** the purchase; Google refunds unacknowledged purchases
    after 3 days. If the app was killed in between, a purchase still unacknowledged
    (`isAcknowledgedAndroid === false`) is acknowledged at the next check. On iOS, an unfinished
    transaction is delivered again at launch and finished then.
  - **Check / restore**: `getAvailablePurchases()` runs at launch and when the app comes back to
    the foreground (at most once an hour). "Ripristina acquisto" (on the Sblocca screen and in
    Impostazioni) calls `restorePurchases()` and then runs the same check.
  - **Entitlement cache**: SecureStore key `purchase.unlock_full`, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`.
    The app stays unlocked offline.
    - **Owned**: unlocked at once, always.
    - **Not owned** (refund, revocation, or a store that answers empty for a moment: another Google
      account active in Play, Play Store data cleared, store not signed in): one answer never
      removes a paid unlock. The time of the first "not owned" answer is kept next to it
      (`purchase.unlock_full.firstMissAt`, same SecureStore class). The unlock is removed only by a
      second "not owned" answer **24 hours or more** after the first one. Any "owned" answer in
      between clears that time.
    - **The store can't be asked** (offline, error): nothing changes.
    - The rule is the same for the launch check, the foreground check and "Ripristina acquisto".
      A restore answered "not owned" says "Non c'è nessun acquisto da ripristinare", and a cached
      unlock stays until the rule removes it.
  - **Never locked out**: over the limit, only **adding** is blocked. Everything already saved can
    still be viewed, sent, backed up, restored and deleted.
- **Backup and new phone**: the entitlement is **not** in the `.sottomano` backup. The backup
  holds only the database, the files, and the Keychain secrets of Password documents. It is also
  not in iCloud or device-to-device transfers, because the key is this-device-only.
  - After restoring a backup or moving to a new phone, the unlock comes back from the store,
    automatically at launch or with "Ripristina acquisto".
  - iOS keeps Keychain items across an uninstall. A reinstall may therefore start unlocked, and the
    launch check corrects it against the store.
- **No store names** in user-visible text, on either platform. Apple rejects apps that name other
  stores.

## Test switches (development and preview builds, or Expo Go)

To open the hidden panel, go to Impostazioni › Informazioni and tap the version 5 times.

- **Anteprima limite**: shows the "limit reached" states, whatever the count.
- **Simula acquisto**: in every build with the test tools (Expo Go, development and preview
  builds), also where the real store exists. A sideloaded preview APK can't load or buy the
  product, so without it testers would be stuck at 7 elements.
  - While it is on, a simulated store **replaces** the real one: the limit is enforced, and
    "Sblocca" buys after about a second at a fake price of 0,99 €. "Ripristina acquisto" finds
    what was "bought".
  - The simulated purchase is kept apart (`debug.simulatedOwned` in the app's key-value store).
    The real cached entitlement is not touched, and a real purchase that arrives meanwhile is
    still saved.
  - Turning it off removes the simulated purchase, brings back the real store, and asks it again
    what is owned.
  - **Production builds** (`EXPO_PUBLIC_DEBUG_TOOLS=0`): the switch isn't there, the flags are
    never read, and a simulated purchase can't unlock anything (`effectiveEntitlement`, tested).

## Creating the product

The console menu names below are those of late 2026. The stores rename menus often, so look for
the closest match.

### App Store Connect (iOS)

1. In **Business**, sign the **Paid Apps Agreement** and complete the bank and tax details. Until
   it is active, `fetchProducts` returns nothing and the button shows no price.
   - The product is also returned (sandbox and TestFlight) only once its metadata is complete:
     price, at least one localization and the review screenshot ("Ready to Submit"). An active
     agreement alone is not enough.
2. In **Apps › Sottomano › Monetization › In-App Purchases**, add a new product:
   - Type: **Non-Consumable**.
   - Reference name: "Unlock".
   - Product ID: **`unlock_full`**. It can never be reused or changed.
3. Fill in the product details:
   - **Price**: choose the tier, e.g. 0,99 € (Apple converts it per country).
   - **Localizations**: a display name and description for at least Italian and English.
   - **Review information**: a screenshot of the Sblocca screen and a note, e.g. "One-time unlock
     of the 7-document limit. Restore in Settings › Ripristina acquisto".
   - **Availability**: all countries where the app is sold.
4. The capability **In-App Purchase** is on by default for the App ID. EAS keeps it when it signs
   the build.
5. Submit the product **together with the first app version** that contains the purchase, from
   the version page, under "In-App Purchases and Subscriptions". Apple reviews a first in-app
   purchase only together with a version.

### Play Console (Android)

1. Set up a **payments profile** (merchant account) in Play Console › Settings › Payments profile.
2. Upload an AAB that includes billing (`eas build --profile production --platform android`,
   then `eas submit`) to the **Internal testing** track. Play Console allows in-app products only
   once a build with the `com.android.vending.BILLING` permission has been uploaded. That
   permission comes from expo-iap's manifest.
3. In **Monetize with Play › Products › One-time products**, create a product:
   - Product ID: **`unlock_full`**. It can never be reused.
   - A name and description, translated at least into Italian and English.
   - **Price**: set the default, e.g. 0,99 €, and let Play convert it for other countries.
   - Tax category: digital content / app.
4. **Activate** the product. An inactive product is not returned by `fetchProducts`.

## Testing with test accounts

Expo Go cannot buy anything; use **Simula acquisto** there. A real test needs a build that has the
store:

| | iOS | Android |
|---|---|---|
| Build | **TestFlight** (simplest). A development build also works, but the `development` profile has `distribution: internal`, which on iOS is ad hoc: each iPhone must be registered first (`eas device:create`) | Internal testing track, installed **from Play Store** |
| Test account | App Store Connect › Users and Access › **Sandbox** › testers. On the iPhone, the place to sign in to the sandbox account has moved between iOS versions (Settings › App Store, or Settings › Developer): to verify on the test iPhone. TestFlight uses the sandbox by itself | Play Console › Settings › **License testing**: add the tester's Google account; also add it to the internal testing list and accept the opt-in link |
| Payments | free in sandbox; purchases are flagged as test | test cards: "always approves", "slow test card, approves after a few minutes" (pending), "always declines" |

A sideloaded APK (EAS internal distribution) may fail to load the product. In that case, test
through the internal testing track, with the same package and a version code that Play knows.

## Checks on a real device (both platforms unless noted)

1. **Price**: the Sblocca screen, the limit sheet and the purple card show the localized price.
   - Change the store's country or language, and the price string follows.
   - In airplane mode on a fresh install, the button reads "Sblocca" with "Riprova" next to it.
2. **Limit**: add 7 elements. The 8th "+" opens the limit sheet, and the Cestino frees a space.
   - Over the limit (e.g. after deleting the purchase in a test), open, send, back up and delete a
     document. All of it must still work.
3. **Purchase**: "Sblocca per …" leads to the store sheet; pay, and the screen shows "Sbloccato".
   - The limit is gone at once, everywhere (the "+" no longer has a lock).
   - The Sblocca screen becomes the unlocked state: "Versione completa", "Sbloccato" and what is
     included, with no free-version counter, no price and no purchase button; "Fine", Termini and
     Privacy stay. The same after a restore and when opened later from Impostazioni.
4. **Cancel**: close the store sheet. You are back on the screen with no error message.
5. **Pending**:
   - Android: pay with the slow test card. "Acquisto in attesa" appears, and a few minutes later
     the app unlocks by itself, also if it was closed meanwhile.
   - iOS: Ask to Buy, where the sandbox offers it.
6. **Acknowledge** (Android): Play Console › Order management shows the order as acknowledged.
   - After 3 days it must not be refunded automatically.
   - Kill the app right after paying, then reopen it. The order must still be acknowledged.
7. **Already owned**: on a second device with the same account, "Sblocca" restores instead of
   charging again.
8. **Restore**: uninstall, reinstall, then "Ripristina acquisto". The answer is "Acquisto
   ripristinato". With an account that never bought, the answer is "Non c'è nessun acquisto da
   ripristinare".
9. **Offline**: once unlocked, turn on airplane mode and relaunch. The app is still unlocked.
10. **Refund / revocation**:
    - Android: refund the test order in Play Console › Order management and choose to remove the
      entitlement. The first check after it (launch, or coming back after an hour) still leaves the
      app unlocked. A check **24 hours or more** later makes it free again, and every saved
      document is still there.
    - One empty answer must not lock: on an unlocked phone, switch the active account in the Play
      Store to one that never bought, then relaunch. The app stays unlocked. Switch back within a
      day and relaunch: the waiting time is cleared.
    - iOS: a sandbox refund isn't always possible; StoreKit Testing in Xcode can revoke. Check the
      same behaviour where you can.
11. **Backup**: make a `.sottomano` backup on an unlocked phone and restore it on another phone or
    after a reinstall. It arrives **locked**, and "Ripristina acquisto" unlocks it.
12. **Accessibility**: with VoiceOver / TalkBack, the state changes are read out ("Sbloccato",
    "Acquisto in attesa", the errors). Also check the screen with the largest text, in light and
    dark mode.
13. **Text**: no screen names a store, in any of the 24 languages.

## What only the stores can confirm

The following cannot be tested without a store build and products created in both consoles:

- the price string;
- the purchase sheets;
- pending purchases;
- acknowledgement;
- refunds;
- restore across devices.

The pure logic has tests (`npm run test:purchase`). The flow of the screens can be followed in Expo
Go with "Simula acquisto".
