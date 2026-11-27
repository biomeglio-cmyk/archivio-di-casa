# iOS: the app's data stays out of iCloud and computer backups

Decision: as on Android (`allowBackup: false` and the data extraction rules), nothing of Sottomano
goes into the iPhone's iCloud backup or a computer (Finder) backup. The only copy outside the phone
is the encrypted `.sottomano` backup the user makes in the app and puts where they choose.

## How

- `modules/backup-exclusion` is a local Expo module, iOS only. It is linked automatically in
  development, preview and production builds, and is not there in Expo Go, where every call does
  nothing.
- It sets `isExcludedFromBackup` (NSURLIsExcludedFromBackupKey) on **directories**, never on
  single files: a file replaced by a copy loses its flag, while the contents of a flagged folder
  are excluded whatever happens to them.
  - **Documents** holds the SQLite database in `Documents/SQLite` (with `-wal` and `-shm`),
    `documents/` (photos, PDFs, thumbnails, preview images), `people/`, `Backup/` (the kept
    backup) and `restore-old/` / `restore-work/` while a restore runs.
  - **Application Support** is flagged too, together with every directory directly inside these
    two roots.
- `src/storage/backup-exclusion.ts` (`keepOutOfBackups`) runs:
  - at launch (`initDatabase`);
  - when `documents/`, `people/` or `Backup/` is created;
  - when a restore starts;
  - after a restore, because `documents/` and `people/` are then folders moved in from the backup.
  
  It is idempotent.
- **Keychain** (Password entries): already `WHEN_UNLOCKED_THIS_DEVICE_ONLY`
  (src/security/password-vault.ts). "This device only" items are never restored onto another
  device from a backup. Nothing was changed, so existing entries keep working.
- **Not covered:** `NSUserDefaults` (`Library/Preferences`) can't be excluded. The app does not
  keep documents there; its settings live in SQLite (`expo-sqlite/kv-store`), inside Documents.
- **Android** is untouched.

## Verifying on a real build (not possible in Expo Go)

You need a development, preview or TestFlight build on an iPhone.

1. **The log.** In a development build, the Metro log at launch shows
   `[backup] folders excluded from iCloud backups: N`, with N ≥ 2 (Documents, its folders,
   Application Support). In Expo Go it says "not available here".
2. **The attribute.** In Xcode › Window › Devices and Simulators, pick the app and "Download
   Container…". Then in Terminal:
   `xattr -l "…/AppData/Documents"` and `xattr -l "…/AppData/Documents/documents"`.
   Both must list `com.apple.metadata:com_apple_backup_excludeItem`. A downloaded container may drop
   extended attributes on some macOS versions; if so, rely on the next check.
3. **iCloud.** Add a few documents with photos. On the iPhone, open Settings › [name] › iCloud ›
   Manage Account Storage › Backups › this iPhone › Show All Apps. Run "Back Up Now" first, then
   look again. Sottomano must show no data (only a few KB at most, for the app's preferences).
4. **Finder (computer).** Make a backup without encryption. In iMazing or a similar tool,
   Sottomano's app data must not contain `Documents/SQLite`, `documents/` or `people/`.
5. **After restoring an in-app backup.** Repeat check 2 or 3: the restored folders must carry the
   flag too.
6. **A new phone.** Restored from the iCloud backup, it must have Sottomano empty. The user brings
   everything back with "Ripristina backup", passwords included: they travel inside the encrypted
   `.sottomano` file, not in the Keychain backup.
